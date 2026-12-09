import { httpPost } from "../lib/http.ts";
import { getBinanceCredentials } from "../config/vault.ts";
import { notificarErroTelegram } from "../sms/notificacoes.ts";
import {
  assinarQueryBinance,
  executarComRetryTimestamp,
  obterTimestampBinance,
} from "./binanceAuth.ts";

export interface ResultadoOrdem {
  ok: boolean;
  orderId?: string | number;
  executedQty: number;
  cummulativeQuoteQty: number;
  avgPrice: number;
  raw?: any;
  erro?: string;
}

export interface ExecutarOrdemParams {
  symbol?: string;
  side: "BUY" | "SELL";
  quantity?: string | number;
  quoteOrderQty?: string | number;
}

export interface ExecutarOrdemDeps {
  postOrder?: (signedQs: string) => Promise<any>;
  notificarErro?: (contexto: string, error: any) => Promise<void>;
  apiUrl?: string;
  secretKey?: string;
}

/**
 * Extrai quantidade executada, valor em USDT movimentado e preço médio real
 * a partir da resposta da Binance (/v3/order).
 */
export function extrairResumoOrdem(data: any): ResultadoOrdem {
  const executedQty = parseFloat(String(data?.executedQty ?? "0")) || 0;
  const cummulativeQuoteQty =
    parseFloat(String(data?.cummulativeQuoteQty ?? "0")) || 0;

  let avgPrice = 0;
  if (executedQty > 0 && cummulativeQuoteQty > 0) {
    avgPrice = cummulativeQuoteQty / executedQty;
  } else if (Array.isArray(data?.fills) && data.fills.length > 0) {
    const firstPrice = parseFloat(String(data.fills[0]?.price ?? "0")) || 0;
    if (firstPrice > 0) avgPrice = firstPrice;
  }

  return {
    ok: true,
    orderId: data?.orderId,
    executedQty,
    cummulativeQuoteQty,
    avgPrice,
    raw: data,
  };
}

/**
 * Executa uma ordem MARKET na Binance Spot (suportando `quoteOrderQty` em BUY
 * para gastar exatamente o saldo em USDT disponível sem risco de -2010 por slippage).
 */
export async function executarOrdemMercado(
  params: ExecutarOrdemParams,
  deps: ExecutarOrdemDeps = {}
): Promise<ResultadoOrdem> {
  const creds = getBinanceCredentials();
  const apiKey = creds.apiKey;
  const secretKey = deps.secretKey ?? creds.secretKey;
  const apiUrl = deps.apiUrl ?? creds.apiUrl;
  const symbol = (params.symbol || process.env.SYMBOL || "SOLUSDT")
    .trim()
    .toUpperCase();
  const notificarErro = deps.notificarErro ?? notificarErroTelegram;

  const baseParams: Record<string, string | number> = {
    symbol,
    side: params.side,
    type: "MARKET",
    recvWindow: 60000,
  };

  if (params.side === "BUY" && params.quoteOrderQty !== undefined) {
    baseParams.quoteOrderQty = String(params.quoteOrderQty);
  } else if (params.quantity !== undefined) {
    baseParams.quantity = String(params.quantity);
  } else {
    return {
      ok: false,
      executedQty: 0,
      cummulativeQuoteQty: 0,
      avgPrice: 0,
      erro: "Quantidade ou quoteOrderQty não informada para a ordem.",
    };
  }

  const enviar =
    deps.postOrder ??
    (async (signedQs: string) => {
      const response = await httpPost(`${apiUrl}/v3/order?${signedQs}`, {
        headers: {
          "X-MBX-APIKEY": apiKey,
        },
      });
      return response.data;
    });

  try {
    const data = await executarComRetryTimestamp(async () => {
      const signedQs = assinarQueryBinance(
        {
          ...baseParams,
          timestamp: obterTimestampBinance(),
        },
        secretKey
      );
      return enviar(signedQs);
    }, apiUrl);

    console.log(data);
    return extrairResumoOrdem(data);
  } catch (error: any) {
    const msg =
      error?.response?.data?.msg ||
      (error instanceof Error ? error.message : String(error));
    console.error("Erro ao executar ordem na corretora:", msg);
    await notificarErro(`Ordem ${params.side} (${symbol})`, error);
    return {
      ok: false,
      executedQty: 0,
      cummulativeQuoteQty: 0,
      avgPrice: 0,
      erro: msg,
    };
  }
}

/**
 * Cria uma nova ordem de compra ou venda.
 *
 * @param {string} quantity - A quantidade de criptomoeda.
 * @param {string} side - O tipo de ordem, "BUY" ou "SELL".
 * @returns {Promise<any>} - A promise que resolve para os dados da API.
 * @throws {Error} - Se a requisição à API falhar.
 *
 */
export default async function newOrden(
  quantity: string,
  side: string,
  symbol?: string
): Promise<any> {
  const res = await executarOrdemMercado({
    symbol,
    side: side.toUpperCase() === "SELL" ? "SELL" : "BUY",
    quantity,
  });
  return res.ok;
}
