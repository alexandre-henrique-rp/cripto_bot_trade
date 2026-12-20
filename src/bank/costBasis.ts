import { httpGet } from "../lib/http.ts";
import { getBinanceCredentials } from "../config/vault.ts";
import {
  assinarQueryBinance,
  executarComRetryTimestamp,
  obterTimestampBinance,
} from "./binanceAuth.ts";

/**
 * Trade devolvido por GET /v3/myTrades da Binance.
 */
export interface TradeBinance {
  id?: number;
  price: string;
  qty: string;
  quoteQty?: string;
  commission?: string;
  commissionAsset?: string;
  isBuyer: boolean;
  time: number;
}

/**
 * Lote de compra ainda em carteira depois da baixa FIFO das vendas.
 */
export interface LoteCompra {
  preco: number;
  qtd: number;
}

export interface ResultadoCustoBase {
  /** true quando todo o saldo informado tem custo de compra conhecido */
  coberto: boolean;
  /** custo médio ponderado por unidade; 0 quando `coberto` é false */
  custoMedio: number;
  /** quantidade do saldo efetivamente coberta pelos lotes */
  quantidadeCoberta: number;
  /** soma das quantidades dos lotes que sobraram após o FIFO */
  quantidadeLotes: number;
  motivo?: string;
}

// Tolerância relativa para considerar que o saldo bate com os lotes do histórico
// (absorve poeira e arredondamento de 7 casas).
const TOLERANCIA_RELATIVA = 0.001;

// Teto de paginação para não percorrer um histórico infinito em contas antigas.
// Se o teto for atingido, faltarão compras antigas e o resultado será "não coberto",
// que é o lado seguro: o bot não vende sem saber o custo.
const LIMITE_POR_PAGINA = 1000;
const MAX_PAGINAS = 5;

interface TradeNormalizado {
  id: number;
  preco: number;
  qtd: number;
  comissao: number;
  ativoComissao: string;
  isBuyer: boolean;
  time: number;
}

function normalizarTrades(trades: TradeBinance[]): TradeNormalizado[] {
  if (!Array.isArray(trades)) return [];

  return trades
    .filter((t) => t && typeof t.isBuyer === "boolean")
    .map((t) => ({
      id: Number(t.id ?? 0) || 0,
      preco: parseFloat(String(t.price ?? "0")) || 0,
      qtd: parseFloat(String(t.qty ?? "0")) || 0,
      comissao: parseFloat(String(t.commission ?? "0")) || 0,
      ativoComissao: String(t.commissionAsset ?? "")
        .trim()
        .toUpperCase(),
      isBuyer: t.isBuyer === true,
      time: Number(t.time) || 0,
    }))
    .filter((t) => t.preco > 0 && t.qtd > 0)
    .sort((a, b) => a.time - b.time || a.id - b.id);
}

/**
 * Monta os lotes de compra ainda em carteira aplicando FIFO sobre o histórico:
 * cada compra entra como um lote e cada venda consome os lotes mais antigos.
 *
 * Tratamento de comissão:
 * - comissão cobrada na moeda base (ex.: SOL) reduz a quantidade recebida;
 * - comissão cobrada na moeda de cotação (ex.: USDT) encarece o custo do lote.
 * Comissão em outro ativo (ex.: BNB) fica de fora: a margem de 0,3% da
 * estratégia já cobre taxas e incluí-la aqui contaria em dobro.
 *
 * Vendas que excedem os lotes conhecidos são ignoradas (unidades de origem
 * externa, como depósito ou transferência).
 */
export function construirLotesFIFO(
  trades: TradeBinance[],
  moedaBase: string,
  moedaCotacao: string = "USDT"
): LoteCompra[] {
  const base = (moedaBase || "").trim().toUpperCase();
  const cotacao = (moedaCotacao || "").trim().toUpperCase();
  const lotes: LoteCompra[] = [];

  for (const t of normalizarTrades(trades)) {
    if (t.isBuyer) {
      const qtdLiquida =
        t.ativoComissao === base ? Math.max(0, t.qtd - t.comissao) : t.qtd;
      if (qtdLiquida <= 0) continue;

      const custoTotal =
        t.preco * t.qtd + (t.ativoComissao === cotacao ? t.comissao : 0);
      lotes.push({ preco: custoTotal / qtdLiquida, qtd: qtdLiquida });
      continue;
    }

    let restante = t.qtd;
    while (restante > 0 && lotes.length > 0) {
      const lote = lotes[0];
      if (lote.qtd <= restante) {
        restante -= lote.qtd;
        lotes.shift();
      } else {
        lote.qtd -= restante;
        restante = 0;
      }
    }
  }

  return lotes;
}

/**
 * Calcula o custo médio ponderado das unidades que ainda estão em carteira.
 *
 * Regras de segurança:
 * - saldo maior que a soma dos lotes => parte veio de depósito/transferência,
 *   sem custo conhecido => `coberto: false`;
 * - saldo menor que a soma dos lotes => mantém os lotes mais caros até
 *   completar o saldo (estimativa conservadora: exige preço de venda maior);
 * - sem lotes => `coberto: false`.
 */
export function calcularCustoBaseFIFO(
  trades: TradeBinance[],
  saldoAlvo: number,
  symbol: string
): ResultadoCustoBase {
  const moedaBase = (symbol || "").replace(/USDT$/i, "").toUpperCase();
  const lotes = construirLotesFIFO(trades, moedaBase, "USDT");
  const quantidadeLotes = lotes.reduce((acc, l) => acc + l.qtd, 0);

  if (!Number.isFinite(saldoAlvo) || saldoAlvo <= 0) {
    return {
      coberto: false,
      custoMedio: 0,
      quantidadeCoberta: 0,
      quantidadeLotes,
      motivo: "Saldo informado inválido para calcular o custo de compra.",
    };
  }

  if (quantidadeLotes <= 0) {
    return {
      coberto: false,
      custoMedio: 0,
      quantidadeCoberta: 0,
      quantidadeLotes: 0,
      motivo:
        "Nenhuma compra encontrada no histórico da Binance para este par.",
    };
  }

  if (saldoAlvo > quantidadeLotes * (1 + TOLERANCIA_RELATIVA)) {
    return {
      coberto: false,
      custoMedio: 0,
      quantidadeCoberta: quantidadeLotes,
      quantidadeLotes,
      motivo: `Saldo (${saldoAlvo}) maior que o total comprado no histórico (${quantidadeLotes}); parte veio de depósito ou transferência.`,
    };
  }

  const porPrecoDesc = [...lotes].sort((a, b) => b.preco - a.preco);
  const mantidos: LoteCompra[] = [];
  let acumulado = 0;

  for (const lote of porPrecoDesc) {
    if (acumulado >= saldoAlvo) break;
    const qtd = Math.min(lote.qtd, saldoAlvo - acumulado);
    if (qtd <= 0) continue;
    mantidos.push({ preco: lote.preco, qtd });
    acumulado += qtd;
  }

  const custoTotal = mantidos.reduce((acc, l) => acc + l.preco * l.qtd, 0);
  const qtdTotal = mantidos.reduce((acc, l) => acc + l.qtd, 0);

  if (qtdTotal <= 0) {
    return {
      coberto: false,
      custoMedio: 0,
      quantidadeCoberta: 0,
      quantidadeLotes,
      motivo: "Não foi possível cobrir o saldo com os lotes do histórico.",
    };
  }

  return {
    coberto: true,
    custoMedio: custoTotal / qtdTotal,
    quantidadeCoberta: qtdTotal,
    quantidadeLotes,
  };
}

export interface BuscarTradesDeps {
  getTrades?: (signedQs: string) => Promise<TradeBinance[]>;
  apiUrl?: string;
  apiKey?: string;
  secretKey?: string;
  maxPaginas?: number;
}

/**
 * Busca todo o histórico de trades do par em GET /v3/myTrades, paginando por
 * `fromId`. Retorna lista vazia em caso de falha ou credenciais ausentes —
 * quem chama trata isso como custo desconhecido.
 */
export async function buscarTradesBinance(
  symbol: string,
  deps: BuscarTradesDeps = {}
): Promise<TradeBinance[]> {
  const creds = getBinanceCredentials();
  const apiKey = deps.apiKey ?? creds.apiKey;
  const secretKey = deps.secretKey ?? creds.secretKey;
  const apiUrl = deps.apiUrl ?? creds.apiUrl ?? "https://api.binance.com/api";

  if (!apiKey || !secretKey) return [];

  const getTrades =
    deps.getTrades ??
    (async (signedQs: string) => {
      const response = await httpGet(`${apiUrl}/v3/myTrades?${signedQs}`, {
        headers: { "X-MBX-APIKEY": apiKey },
        timeout: 15000,
      });
      return Array.isArray(response.data) ? response.data : [];
    });

  const maxPaginas = deps.maxPaginas ?? MAX_PAGINAS;
  const todas: TradeBinance[] = [];
  let fromId: number | undefined;

  for (let pagina = 0; pagina < maxPaginas; pagina++) {
    const lote = await executarComRetryTimestamp(async () => {
      const signedQs = assinarQueryBinance(
        {
          symbol: (symbol || "").trim().toUpperCase(),
          limit: LIMITE_POR_PAGINA,
          timestamp: obterTimestampBinance(),
          recvWindow: 60000,
          ...(fromId !== undefined ? { fromId } : {}),
        },
        secretKey
      );
      return getTrades(signedQs);
    }, apiUrl);

    if (!Array.isArray(lote) || lote.length === 0) break;
    todas.push(...lote);
    if (lote.length < LIMITE_POR_PAGINA) break;

    const ultimoId = Number(lote[lote.length - 1]?.id);
    if (!Number.isFinite(ultimoId) || ultimoId <= 0) break;
    fromId = ultimoId + 1;
  }

  return todas;
}

/**
 * Custo base completo: busca o histórico na Binance e aplica o FIFO.
 * Nunca lança: em falha de rede devolve `coberto: false`, que bloqueia a venda.
 */
export async function obterCustoBaseBinance(
  symbol: string,
  saldoAlvo: number,
  deps: BuscarTradesDeps = {}
): Promise<ResultadoCustoBase> {
  try {
    const trades = await buscarTradesBinance(symbol, deps);
    return calcularCustoBaseFIFO(trades, saldoAlvo, symbol);
  } catch (error: any) {
    return {
      coberto: false,
      custoMedio: 0,
      quantidadeCoberta: 0,
      quantidadeLotes: 0,
      motivo: `Falha ao consultar o histórico de trades da Binance: ${
        error?.message || String(error)
      }`,
    };
  }
}
