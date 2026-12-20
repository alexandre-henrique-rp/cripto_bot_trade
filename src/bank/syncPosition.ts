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
import { obterCustoBaseBinance } from "./costBasis.ts";

// Valor mínimo em USD para considerar que existe uma posição real na carteira
// (ignora "poeira" / frações residuais que a Binance não permite vender).
export const MIN_POSICAO_USD = 5;

// Faixa aceita para o preço manual informado em /assumir, em múltiplos do preço
// atual de mercado. Faixa estreita de propósito: um valor fora dela indica erro
// de digitação, e um preço errado faria o bot vender com prejuízo real.
export const PRECO_MANUAL_MIN_FATOR = 0.5;
export const PRECO_MANUAL_MAX_FATOR = 2;

// Intervalo mínimo entre verificações automáticas de saldo na Binance (60s),
// para não fazer chamadas REST a cada tick do WebSocket.
let ultimaVerificacaoMs = 0;
let ultimaAtualizacaoSaldosMs = 0;
const INTERVALO_SYNC_MS = 60 * 1000;

// Intervalo mínimo entre tentativas de recalcular o custo de uma posição cujo
// custo é desconhecido. Sem isso, o bot consultaria o histórico de trades da
// Binance a cada tick enquanto a posição não for resolvida.
const INTERVALO_TENTATIVA_CUSTO_MS = 5 * 60 * 1000;
const ultimaTentativaCustoMs = new Map<string, number>();

function podeTentarCalcularCusto(symbol: string, forcar: boolean): boolean {
  if (forcar) return true;
  const agora = Date.now();
  const ultima = ultimaTentativaCustoMs.get(symbol) ?? 0;
  if (agora - ultima < INTERVALO_TENTATIVA_CUSTO_MS) return false;
  ultimaTentativaCustoMs.set(symbol, agora);
  return true;
}

/**
 * Valida se o preço manual informado em /assumir está dentro de uma banda
 * plausível em relação ao preço atual de mercado (entre 50% e 200%),
 * evitando erro de digitação que force venda no prejuízo.
 */
export function validarPrecoManual(
  precoManual: number,
  precoAtual: number
): boolean {
  if (!Number.isFinite(precoManual) || precoManual <= 0) return false;
  if (!Number.isFinite(precoAtual) || precoAtual <= 0) return true;
  return (
    precoManual >= precoAtual * PRECO_MANUAL_MIN_FATOR &&
    precoManual <= precoAtual * PRECO_MANUAL_MAX_FATOR
  );
}

/**
 * Avalia se o saldo da moeda na carteira configura uma posição válida
 * para ser assumida pelo bot (separando posições reais de poeira < $5).
 */
export function avaliarPosicaoCarteira(
  saldoLivre: number,
  symbol: string,
  precoAtual: number
): {
  assumir: boolean;
  ehPoeira: boolean;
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
  const ehPoeira = quantidadePrecisao7 > 0 && !assumir;
  return {
    assumir,
    ehPoeira,
    quantidadeAjustada,
    quantidadePrecisao7,
    valorEstimadoUsd,
  };
}

export interface ResultadoSync {
  assumiu: boolean;
  jaEstavaPosicionada?: boolean;
  posicaoLiberada?: boolean;
  ehPoeira?: boolean;
  quantidade: number;
  precoCompra: number;
  /** true quando não foi possível determinar o custo de compra da posição */
  custoDesconhecido?: boolean;
  motivoCusto?: string;
  walletId: string;
  saldos?: SaldosConsolidados;
}

/**
 * Atualiza os saldos Spot, Earn e Fundos no banco periodicamente (throttle de 60s),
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
 * Verifica na Binance (Spot + Simple Earn + Fundos) se já existe saldo da cripto quando o
 * banco local diz que não há compra em aberto, ou se a posição local já foi liquidada.
 * - Se encontrar saldo >= $5 e não havia posição aberta, assume para monitorar VENDA.
 * - Se já havia posição aberta com custo conhecido, preserva o preço original.
 * - Se o custo de compra não puder ser determinado (posição veio de depósito,
 *   transferência ou histórico truncado), assume a posição com `price = 0` e
 *   marca `custoDesconhecido`: a estratégia bloqueia a venda até /assumir <preco>.
 * - Se o saldo caiu para < $5 (zerado ou apenas poeira), libera o banco e reseta para IDLE.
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
  const walletAtual = await GET_DB(symbol);
  const mesmaMoeda =
    !walletAtual?.symbol ||
    walletAtual.symbol.toUpperCase() === symbol.toUpperCase();

  if (!avaliacao.assumir) {
    // Se o banco local achava que tinha cripto comprada, mas o saldo na Binance é < MIN_POSICAO_USD,
    // significa que a moeda foi vendida manualmente na Binance ou restou apenas poeira!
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

      if (!forcarVerificacao) {
        const moeda = symbol.replace(/USDT$/i, "");
        await AlertTele(
          `ℹ️ Posição de ${moeda} liberada automaticamente.\n` +
            `Saldo atual (Spot + Earn + Fundos): ${formatar7Casas(
              avaliacao.quantidadePrecisao7
            )} ${moeda} (≈ ${formatarMoeda(avaliacao.valorEstimadoUsd)}, abaixo do mínimo de ${formatarMoeda(
              MIN_POSICAO_USD
            )}).\n` +
            `O bot voltou a monitorar oportunidade de COMPRA.`
        );
      }
    }

    return {
      assumiu: false,
      posicaoLiberada,
      ehPoeira: avaliacao.ehPoeira,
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
        )}) fora da faixa aceita de ${PRECO_MANUAL_MIN_FATOR * 100}% a ${
          PRECO_MANUAL_MAX_FATOR * 100
        }% do preço de mercado atual (${formatarMoeda(currentPrice)}).`
      );
    }
  }

  const posicaoAberta = Boolean(
    walletAtual?.id && walletAtual.sellPrice === true && mesmaMoeda
  );
  const custoConhecido = Boolean(walletAtual?.price && walletAtual.price > 0);

  // Se já existe posição aberta para a mesma moeda, com custo conhecido e sem
  // preço manual, preserva o preço de compra original sem gerar alerta duplicado.
  if (posicaoAberta && precoManual === undefined && custoConhecido) {
    const qtdFormatadaAtual = formatar7Casas(avaliacao.quantidadePrecisao7);
    if (walletAtual.quantity !== qtdFormatadaAtual) {
      const precoBase = walletAtual.price || currentPrice;
      await UPDATE_DB({
        id: walletAtual.id,
        quantity: qtdFormatadaAtual,
        usd: Number((avaliacao.quantidadePrecisao7 * precoBase).toFixed(2)),
      });
    }

    return {
      assumiu: false,
      jaEstavaPosicionada: true,
      ehPoeira: false,
      quantidade: avaliacao.quantidadePrecisao7,
      precoCompra: walletAtual.price || currentPrice,
      custoDesconhecido: false,
      walletId: walletAtual.id,
      saldos,
    };
  }

  let precoCompra = 0;
  let custoDesconhecido = false;
  let motivoCusto: string | undefined;

  if (precoManual !== undefined) {
    precoCompra = precoManual;
  } else if (podeTentarCalcularCusto(symbol, forcarVerificacao)) {
    const custo = await obterCustoBaseBinance(
      symbol,
      avaliacao.quantidadePrecisao7
    );
    if (custo.coberto) {
      precoCompra = custo.custoMedio;
    } else {
      custoDesconhecido = true;
      motivoCusto = custo.motivo;
    }
  } else {
    custoDesconhecido = true;
    motivoCusto =
      "Última tentativa de calcular o custo de compra falhou. Nova tentativa em até 5 minutos, ou use /assumir <preco_compra>.";
  }

  const usdInvestido = Number(
    (avaliacao.quantidadePrecisao7 * precoCompra).toFixed(2)
  );
  const qtdFormatada = formatar7Casas(avaliacao.quantidadePrecisao7);

  // Só grava e avisa quando algo mudou de fato: posição nova, preço manual
  // aplicado ou custo resolvido. Sem isso, uma posição com custo desconhecido
  // dispararia alerta no Telegram a cada sincronização.
  const custoAnterior = walletAtual?.price ?? 0;
  const houveMudanca =
    !posicaoAberta ||
    precoManual !== undefined ||
    Math.abs(custoAnterior - precoCompra) > 1e-9;

  let walletId = walletAtual?.id || "";

  if (posicaoAberta) {
    if (houveMudanca) {
      await UPDATE_DB({
        id: walletAtual.id,
        symbol,
        price: precoCompra,
        quantity: qtdFormatada,
        usd: usdInvestido,
        sellPrice: true,
      });
    }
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

  if (!houveMudanca) {
    return {
      assumiu: true,
      ehPoeira: false,
      quantidade: avaliacao.quantidadePrecisao7,
      precoCompra,
      custoDesconhecido,
      motivoCusto,
      walletId,
      saldos,
    };
  }

  const partesOrigem: string[] = [];
  if (saldos.cripto.spotFree > 0) {
    partesOrigem.push(`Spot: ${formatar7Casas(saldos.cripto.spotFree)}`);
  }
  if ((saldos.cripto.earnFree ?? 0) > 0) {
    partesOrigem.push(`Earn: ${formatar7Casas(saldos.cripto.earnFree ?? 0)}`);
  }
  if (saldos.cripto.fundingFree > 0) {
    partesOrigem.push(`Fundos: ${formatar7Casas(saldos.cripto.fundingFree)}`);
  }
  const origemDetalhe =
    partesOrigem.length > 0 ? ` (${partesOrigem.join(" | ")})` : "";

  const moeda = symbol.replace(/USDT$/i, "");
  const cabecalho = posicaoAberta
    ? `🔄 Custo de compra da posição de ${moeda} atualizado!`
    : `🔄 Posição existente assumida da Binance!`;

  const blocoCusto = custoDesconhecido
    ? `⚠️ Custo de compra DESCONHECIDO.\n` +
      `Motivo: ${motivoCusto || "não foi possível determinar"}.\n` +
      `O bot NÃO vai vender esta posição até você informar o preço pago.\n` +
      `Use /assumir <preco_compra> no Telegram (entre ${
        PRECO_MANUAL_MIN_FATOR * 100
      }% e ${PRECO_MANUAL_MAX_FATOR * 100}% do preço atual).`
    : `Preço base de compra: ${formatarMoeda(precoCompra)}\n` +
      `Valor investido: ${formatarMoeda(usdInvestido)}\n` +
      `O bot agora está monitorando o momento de VENDA para esse saldo.`;

  await AlertTele(
    `${cabecalho}\n` +
      `Moeda: ${symbol}\n` +
      `Quantidade: ${qtdFormatada}${origemDetalhe}\n` +
      blocoCusto
  );

  return {
    assumiu: true,
    ehPoeira: false,
    quantidade: avaliacao.quantidadePrecisao7,
    precoCompra,
    custoDesconhecido,
    motivoCusto,
    walletId,
    saldos,
  };
}
