import { httpGet, httpPost } from "../lib/http.ts";
import { getBinanceCredentials } from "../config/vault.ts";
import { formatar7Casas, truncar7Casas } from "../lib/symbol.ts";
import AlertTele from "../sms/telegram.ts";
import { notificarErroTelegram } from "../sms/notificacoes.ts";
import {
  assinarQueryBinance,
  executarComRetryTimestamp,
  extrairBaseSapi,
  isErroPermissaoBinance,
  obterTimestampBinance,
} from "./binanceAuth.ts";

export interface EarnFlexiblePosition {
  asset: string;
  productId: string;
  totalAmount: number;
  collateralAmount: number;
  redeemableAmount: number;
  canRedeem: boolean;
  autoSubscribe: boolean;
}

export interface ResumoEarnAtivo {
  free: number;
  locked: number;
  autoSubscribe: boolean;
  positions: EarnFlexiblePosition[];
}

export interface ResultadoResgateEarn {
  ok: boolean;
  quantidadeResgatada: number;
  redeemIds: Array<string | number>;
  erro?: string;
  erroPermissao?: boolean;
}

export interface ResgatarEarnDeps {
  postRedeem?: (
    productId: string,
    params: Record<string, string | number | boolean>
  ) => Promise<{ redeemId?: string | number; success?: boolean }>;
  notificarTelegram?: (msg: string) => Promise<any>;
  notificarErro?: (contexto: string, error: any) => Promise<void>;
}

/**
 * Normaliza as linhas retornadas por GET /sapi/v1/simple-earn/flexible/position.
 */
export function parsearPosicoesEarnFlexible(
  rows: any[]
): EarnFlexiblePosition[] {
  if (!Array.isArray(rows)) return [];
  const lista: EarnFlexiblePosition[] = [];

  for (const row of rows) {
    if (!row) continue;
    const asset = String(row.asset || "").trim().toUpperCase();
    const productId = String(row.productId || "").trim();
    const totalAmount = parseFloat(String(row.totalAmount ?? "0")) || 0;
    if (!asset || !productId || totalAmount <= 0) continue;

    const collateralAmount =
      parseFloat(String(row.collateralAmount ?? "0")) || 0;
    const canRedeem = row.canRedeem !== false;
    const redeemableAmount = canRedeem
      ? truncar7Casas(Math.max(0, totalAmount - collateralAmount))
      : 0;

    lista.push({
      asset,
      productId,
      totalAmount: truncar7Casas(totalAmount),
      collateralAmount: truncar7Casas(collateralAmount),
      redeemableAmount,
      canRedeem,
      autoSubscribe: Boolean(row.autoSubscribe),
    });
  }

  return lista;
}

/**
 * Consolida todas as posições flexíveis do Simple Earn para um ativo.
 */
export function extrairSaldoEarnAtivo(
  positions: EarnFlexiblePosition[],
  asset: string
): ResumoEarnAtivo {
  const alvo = (asset || "").trim().toUpperCase();
  if (!Array.isArray(positions) || !alvo) {
    return { free: 0, locked: 0, autoSubscribe: false, positions: [] };
  }

  const doAtivo = positions.filter(
    (p) => (p?.asset || "").trim().toUpperCase() === alvo
  );

  let somaFree = 0;
  let somaLocked = 0;
  let autoSubscribe = false;

  for (const pos of doAtivo) {
    somaFree += pos.redeemableAmount || 0;
    const travado = Math.max(
      0,
      (pos.totalAmount || 0) - (pos.redeemableAmount || 0)
    );
    somaLocked += travado;
    if (pos.autoSubscribe) autoSubscribe = true;
  }

  return {
    free: truncar7Casas(somaFree),
    locked: truncar7Casas(somaLocked),
    autoSubscribe,
    positions: doAtivo,
  };
}

/**
 * Consulta as posições flexíveis no Binance Simple Earn (SAPI).
 * Retorna [] de forma segura caso SAPI não esteja disponível ou ocorra falha de rede.
 */
export async function getSimpleEarnFlexiblePositions(
  asset?: string
): Promise<EarnFlexiblePosition[]> {
  const { apiKey, secretKey, apiUrl } = getBinanceCredentials();
  if (!apiKey || !secretKey) return [];

  const sapiBase = extrairBaseSapi(apiUrl);
  const pageSize = 100;
  const maxPages = 10;
  const todas: EarnFlexiblePosition[] = [];

  try {
    for (let page = 1; page <= maxPages; page++) {
      const response = await executarComRetryTimestamp(async () => {
        const params: Record<string, string | number> = {
          current: page,
          size: pageSize,
          timestamp: obterTimestampBinance(),
          recvWindow: 60000,
        };
        if (asset && asset.trim()) {
          params.asset = asset.trim().toUpperCase();
        }
        const signedQs = assinarQueryBinance(params, secretKey);
        return httpGet(
          `${sapiBase}/sapi/v1/simple-earn/flexible/position?${signedQs}`,
          {
            headers: { "X-MBX-APIKEY": apiKey },
            timeout: 15000,
          }
        );
      }, apiUrl);

      const rows = Array.isArray(response.data?.rows)
        ? response.data.rows
        : [];
      todas.push(...parsearPosicoesEarnFlexible(rows));

      const total = Number(response.data?.total ?? rows.length);
      if (rows.length < pageSize || page * pageSize >= total) {
        break;
      }
    }

    return todas;
  } catch (error: any) {
    console.warn(
      "⚠️ [SimpleEarn] Não foi possível consultar posições flexíveis:",
      error?.response?.data || error?.message || error
    );
    return [];
  }
}

/**
 * Resgata posições flexíveis de um ativo no Simple Earn para a carteira Spot.
 */
export async function resgatarSimpleEarnParaSpot(
  asset: string,
  positions: EarnFlexiblePosition[],
  deps: ResgatarEarnDeps = {}
): Promise<ResultadoResgateEarn> {
  const ativo = (asset || "").trim().toUpperCase();
  const elegiveis = (positions || []).filter(
    (p) =>
      (p.asset || "").trim().toUpperCase() === ativo &&
      p.canRedeem &&
      p.redeemableAmount > 0
  );

  if (!ativo || elegiveis.length === 0) {
    return {
      ok: false,
      quantidadeResgatada: 0,
      redeemIds: [],
      erro: `Nenhuma posição resgatável de ${ativo || "ativo"} encontrada no Simple Earn.`,
    };
  }

  let postRedeem = deps.postRedeem;
  if (!postRedeem) {
    const { apiKey, secretKey, apiUrl } = getBinanceCredentials();
    if (!apiKey || !secretKey) {
      return {
        ok: false,
        quantidadeResgatada: 0,
        redeemIds: [],
        erro: "Credenciais da Binance não configuradas.",
      };
    }
    const sapiBase = extrairBaseSapi(apiUrl);
    postRedeem = async (_productId, baseParams) => {
      const res = await executarComRetryTimestamp(async () => {
        const signedQs = assinarQueryBinance(
          {
            ...baseParams,
            timestamp: obterTimestampBinance(),
            recvWindow: 60000,
          },
          secretKey
        );
        return httpPost(
          `${sapiBase}/sapi/v1/simple-earn/flexible/redeem?${signedQs}`,
          {
            headers: { "X-MBX-APIKEY": apiKey },
            timeout: 15000,
          }
        );
      }, apiUrl);
      return res.data || {};
    };
  }

  const notificarTelegram = deps.notificarTelegram ?? AlertTele;
  const notificarErro = deps.notificarErro ?? notificarErroTelegram;

  let totalResgatado = 0;
  const redeemIds: Array<string | number> = [];
  let ultimoErro = "";
  let teveErroPermissao = false;

  for (const pos of elegiveis) {
    const params: Record<string, string | number | boolean> = {
      productId: pos.productId,
      destAccount: "SPOT",
    };

    if (pos.collateralAmount <= 0) {
      // redeemAll=true evita erro -1013 quando há rendimento em tempo real na 8ª casa decimal.
      params.redeemAll = "true";
    } else {
      const amountStr =
        formatar7Casas(pos.redeemableAmount).replace(/\.?0+$/, "") || "0";
      params.redeemAll = "false";
      params.amount = amountStr;
    }

    try {
      const data = await postRedeem(pos.productId, params);
      if (data?.success === false) {
        ultimoErro = `Binance retornou success=false ao resgatar ${pos.productId}.`;
        continue;
      }
      totalResgatado = truncar7Casas(totalResgatado + pos.redeemableAmount);
      if (data?.redeemId !== undefined) {
        redeemIds.push(data.redeemId);
      }
    } catch (error: any) {
      if (isErroPermissaoBinance(error)) {
        teveErroPermissao = true;
      }
      const detalhe =
        error?.response?.data?.msg || error?.message || String(error);
      ultimoErro = teveErroPermissao
        ? `Permissão insuficiente na API Key da Binance para resgatar ${ativo} do Simple Earn para Spot. Ative "Enable Spot & Margin Trading" no Gerenciamento de API da Binance. (${detalhe})`
        : `Falha ao resgatar ${formatar7Casas(pos.redeemableAmount)} ${ativo} do Simple Earn (${pos.productId}): ${detalhe}`;
    }
  }

  if (totalResgatado > 0) {
    await notificarTelegram(
      `🔄 Resgate automático (Earn ➔ Spot): ${formatar7Casas(totalResgatado)} ${ativo} resgatado para Spot.`
    );
    return {
      ok: true,
      quantidadeResgatada: totalResgatado,
      redeemIds,
      ...(ultimoErro ? { erro: ultimoErro } : {}),
    };
  }

  const msgErro =
    ultimoErro ||
    `Não foi possível resgatar ${ativo} do Simple Earn para a carteira Spot.`;
  console.error("❌ [SimpleEarn] Erro no resgate Earn -> Spot:", msgErro);
  await notificarErro("Resgate Earn -> Spot", new Error(msgErro));

  return {
    ok: false,
    quantidadeResgatada: 0,
    redeemIds,
    erro: msgErro,
    erroPermissao: teveErroPermissao,
  };
}
