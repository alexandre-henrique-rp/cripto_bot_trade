import crypto from "crypto";
import { httpGet } from "../lib/http.ts";
import { getBinanceCredentials } from "../config/vault.ts";
import POST_DB from "../database/post.ts";
import UPDATE_DB from "../database/update.ts";
import GET_DB from "../database/get.ts";
import AlertTele from "../sms/telegram.ts";
import formatarMoeda from "../lib/format_moeda.ts";
import {
  ajustarQuantidadePorSimbolo,
  formatar7Casas,
  truncar7Casas,
} from "../lib/symbol.ts";
import { getMonitorState, setMonitorState } from "../database/monitorState.ts";
import {
  consultarESalvarSaldos,
  type SaldosConsolidados,
} from "./funding.ts";

// Valor mínimo em USD para considerar que existe uma posição real na carteira
// (ignora "poeira" / frações residuais que a Binance não permite vender).
export const MIN_POSICAO_USD = 5;

// Intervalo mínimo entre verificações automáticas de saldo na Binance (60s),
// para não fazer chamadas REST a cada tick do WebSocket.
let ultimaVerificacaoMs = 0;
let ultimaAtualizacaoSaldosMs = 0;
const INTERVALO_SYNC_MS = 60 * 1000;

export interface TradeBinance {
  price: string;
  qty: string;
  isBuyer: boolean;
  time: number;
}

/**
 * Extrai o preço da última compra (isBuyer = true) a partir do histórico de trades
 * da Binance. Se não houver, retorna o preço de fallback (cotação atual).
 */
export function extrairPrecoUltimaCompra(
  trades: TradeBinance[],
  fallbackPrice: number
): number {
  if (!Array.isArray(trades) || trades.length === 0) return fallbackPrice;
  const compras = trades.filter((t) => t && t.isBuyer === true);
  if (compras.length === 0) return fallbackPrice;

  // Ordena pelo timestamp (mais recente por último)
  compras.sort((a, b) => (a.time || 0) - (b.time || 0));
  const ultima = compras[compras.length - 1];
  const preco = parseFloat(ultima.price);
  return Number.isFinite(preco) && preco > 0 ? preco : fallbackPrice;
}

/**
 * Valida se o preço manual informado em /assumir está dentro de uma banda
 * razoável em relação ao preço atual de mercado (entre 20% e 500%),
 * evitando manipulação contábil acidental ou maliciosa.
 */
export function validarPrecoManual(
  precoManual: number,
  precoAtual: number
): boolean {
  if (!Number.isFinite(precoManual) || precoManual <= 0) return false;
  if (!Number.isFinite(precoAtual) || precoAtual <= 0) return true;
  return precoManual >= precoAtual * 0.2 && precoManual <= precoAtual * 5;
}

/**
 * Avalia se o saldo da moeda na carteira configura uma posição válida
 * para ser assumida pelo bot.
 */
export function avaliarPosicaoCarteira(
  saldoLivre: number,
  symbol: string,
  precoAtual: number
): {
  assumir: boolean;
  quantidadeAjustada: number;
  quantidadePrecisao7: number;
  valorEstimadoUsd: number;
} {
  const quantidadePrecisao7 = truncar7Casas(saldoLivre);
  const quantidadeAjustada = ajustarQuantidadePorSimbolo(saldoLivre, symbol);
  const valorEstimadoUsd = Number((quantidadePrecisao7 * precoAtual).toFixed(2));
  const assumir =
    quantidadePrecisao7 > 0 &&
    quantidadeAjustada > 0 &&
    valorEstimadoUsd >= MIN_POSICAO_USD;
  return {
    assumir,
    quantidadeAjustada,
    quantidadePrecisao7,
    valorEstimadoUsd,
  };
}

/**
 * Consulta o último preço de compra do par na Binance (/v3/myTrades).
 * Em caso de falha ou sem histórico, retorna fallbackPrice.
 */
async function buscarUltimoPrecoCompraBinance(
  symbol: string,
  fallbackPrice: number
): Promise<number> {
  const { apiKey, secretKey, apiUrl } = getBinanceCredentials();
  const baseUrl = apiUrl || "https://api.binance.com/api";

  if (!apiKey || !secretKey) return fallbackPrice;

  try {
    const timestamp = Date.now();
    const queryString = `symbol=${symbol}&limit=20&timestamp=${timestamp}`;
    const signature = crypto
      .createHmac("sha256", secretKey)
      .update(queryString)
      .digest("hex");

    const response = await httpGet(`${baseUrl}/v3/myTrades`, {
      headers: { "X-MBX-APIKEY": apiKey },
      params: { symbol, limit: 20, timestamp, signature },
      timeout: 10000,
    });

    return extrairPrecoUltimaCompra(response.data, fallbackPrice);
  } catch {
    return fallbackPrice;
  }
}

export interface ResultadoSync {
  assumiu: boolean;
  posicaoLiberada?: boolean;
  quantidade: number;
  precoCompra: number;
  walletId: string;
  saldos?: SaldosConsolidados;
}

/**
 * Atualiza os saldos Spot e Fundos no banco periodicamente (throttle de 60s),
 * garantindo que qualquer depósito, transferência ou venda manual reflita no banco.
 */
export async function atualizarSaldosPeriodicamente(
  symbol: string,
  forcar: boolean = false
): Promise<SaldosConsolidados | null> {
  const agora = Date.now();
  if (!forcar && agora - ultimaAtualizacaoSaldosMs < INTERVALO_SYNC_MS) {
    return null;
  }
  ultimaAtualizacaoSaldosMs = agora;
  return consultarESalvarSaldos(symbol);
}

/**
 * Verifica na Binance (Spot + Fundos) se já existe saldo da cripto quando o banco local diz
 * que não há compra em aberto. Se encontrar saldo relevante, importa para a
 * tabela Wallet para que o bot passe a monitorar a VENDA daquele saldo.
 * Se não houver saldo mas o banco tinha compra aberta (venda manual na Binance),
 * libera o banco e reseta para monitorar nova COMPRA.
 */
export async function sincronizarPosicaoExistente(
  symbol: string,
  currentPrice: number,
  forcarVerificacao: boolean = false,
  precoManual?: number
): Promise<ResultadoSync | null> {
  const agora = Date.now();
  if (!forcarVerificacao && agora - ultimaVerificacaoMs < INTERVALO_SYNC_MS) {
    return null;
  }
  ultimaVerificacaoMs = agora;
  ultimaAtualizacaoSaldosMs = agora;

  const saldos = await consultarESalvarSaldos(symbol);
  const saldoTotal = saldos.cripto.totalFree;

  const avaliacao = avaliarPosicaoCarteira(saldoTotal, symbol, currentPrice);
  if (!avaliacao.assumir) {
    // Se o banco local achava que tinha cripto comprada, mas o saldo na Binance é < MIN_POSICAO_USD,
    // significa que a moeda foi vendida manualmente na Binance!
    const walletAtual = await GET_DB(symbol);
    let posicaoLiberada = false;
    if (walletAtual?.id && walletAtual.sellPrice === true) {
      await UPDATE_DB({ id: walletAtual.id, sellPrice: false });
      const monitor = await getMonitorState();
      await setMonitorState(monitor.id, {
        phase: "IDLE",
        extremePrice: null,
        lastPrice: currentPrice,
      });
      posicaoLiberada = true;
    }

    return {
      assumiu: false,
      posicaoLiberada,
      quantidade: avaliacao.quantidadePrecisao7,
      precoCompra: 0,
      walletId: "",
      saldos,
    };
  }

  if (precoManual !== undefined) {
    if (!validarPrecoManual(precoManual, currentPrice)) {
      throw new Error(
        `Preço manual (${formatarMoeda(
          precoManual
        )}) fora da faixa plausível em relação ao mercado atual (${formatarMoeda(
          currentPrice
        )}).`
      );
    }
  }

  const precoCompra =
    precoManual && precoManual > 0
      ? precoManual
      : await buscarUltimoPrecoCompraBinance(symbol, currentPrice);

  const usdInvestido = Number(
    (avaliacao.quantidadePrecisao7 * precoCompra).toFixed(2)
  );
  const qtdFormatada = formatar7Casas(avaliacao.quantidadePrecisao7);

  // Verifica se já existe registro aberto para atualizar ou cria um novo.
  const walletAtual = await GET_DB(symbol);
  let walletId = walletAtual?.id || "";

  if (
    walletAtual?.id &&
    walletAtual.sellPrice === true &&
    walletAtual.symbol?.toUpperCase() === symbol.toUpperCase()
  ) {
    await UPDATE_DB({
      id: walletAtual.id,
      symbol,
      price: precoCompra,
      quantity: qtdFormatada,
      usd: usdInvestido,
      sellPrice: true,
    });
  } else {
    const salvo = await POST_DB({
      symbol,
      price: precoCompra,
      quantity: qtdFormatada,
      usd: usdInvestido,
      sellPrice: true,
    });
    walletId = salvo?.id || "";
  }

  const origemDetalhe =
    saldos.cripto.fundingFree > 0
      ? ` (Spot: ${formatar7Casas(saldos.cripto.spotFree)} | Fundos: ${formatar7Casas(
          saldos.cripto.fundingFree
        )})`
      : "";

  await AlertTele(
    `🔄 Posição existente assumida da Binance!\n` +
      `Moeda: ${symbol}\n` +
      `Quantidade: ${qtdFormatada}${origemDetalhe}\n` +
      `Preço base de compra: ${formatarMoeda(precoCompra)}\n` +
      `Valor estimado: ${formatarMoeda(usdInvestido)}\n` +
      `O bot agora está monitorando o momento de VENDA para esse saldo.`
  );

  return {
    assumiu: true,
    quantidade: avaliacao.quantidadePrecisao7,
    precoCompra,
    walletId,
    saldos,
  };
}
