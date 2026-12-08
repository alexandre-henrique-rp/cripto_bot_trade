import crypto from "node:crypto";
import { httpPost } from "../lib/http.ts";
import { getBinanceCredentials } from "../config/vault.ts";
import getSpotWallet from "./wallet_spot.ts";
import { salvarSaldosPar } from "../database/balance.ts";
import {
  DEFAULT_SYMBOL,
  formatar7Casas,
  truncar7Casas,
} from "../lib/symbol.ts";
import AlertTele from "../sms/telegram.ts";
import { notificarErroTelegram } from "../sms/notificacoes.ts";

export interface FundingBalanceItem {
  asset: string;
  free: string;
  locked?: string;
  freeze?: string;
  withdrawing?: string;
  btcValuation?: string;
}

export interface ResultadoTransferencia {
  ok: boolean;
  quantidadeTransferida: number;
  tranId?: string | number;
  erro?: string;
  erroPermissao?: boolean;
}

export interface SaldoParAtivo {
  spotFree: number;
  spotLocked: number;
  fundingFree: number;
  totalFree: number;
}

export interface SaldosConsolidados {
  symbol: string;
  moeda: string;
  usdt: SaldoParAtivo;
  cripto: SaldoParAtivo;
  spotBalances: any[];
  fundingBalances: FundingBalanceItem[];
}

export interface ResultadoGarantiaSpot {
  disponivelNoSpot: number;
  resgatouDeFundos: boolean;
  quantidadeResgatada: number;
  fundingRestante: number;
  erroResgate?: string;
}

export interface ConsultarSaldosDeps {
  fetchSpot?: () => Promise<any>;
  fetchFunding?: (asset?: string) => Promise<FundingBalanceItem[]>;
  salvarNoBanco?: typeof salvarSaldosPar;
}

export interface GarantirSaldoDeps {
  consultar?: (symbol: string) => Promise<SaldosConsolidados>;
  transferir?: (
    asset: string,
    quantidade: number
  ) => Promise<ResultadoTransferencia>;
  aguardarMs?: (ms: number) => Promise<void>;
}

/**
 * Converte uma URL de API (ex: https://api.binance.com/api) para a base SAPI
 * (ex: https://api.binance.com).
 */
export function extrairBaseSapi(apiUrl?: string): string {
  const fallback = "https://api.binance.com";
  if (!apiUrl || !apiUrl.trim()) return fallback;
  try {
    return new URL(apiUrl.trim()).origin || fallback;
  } catch {
    return fallback;
  }
}

/**
 * Monta query string em ordem determinística e assina com HMAC-SHA256.
 */
export function assinarQueryBinance(
  params: Record<string, string | number>,
  secretKey: string
): string {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) {
      search.append(k, String(v));
    }
  }
  const qs = search.toString();
  const signature = crypto
    .createHmac("sha256", secretKey)
    .update(qs)
    .digest("hex");
  return `${qs}&signature=${signature}`;
}

/**
 * Extrai { free, locked } de uma lista de balances (Spot ou Fundos)
 * truncando os valores para 7 casas decimais.
 */
export function extrairSaldoAtivo(
  balances: Array<{ asset?: string; free?: string | number; locked?: string | number }>,
  asset: string
): { free: number; locked: number } {
  const alvo = (asset || "").trim().toUpperCase();
  if (!Array.isArray(balances) || !alvo) {
    return { free: 0, locked: 0 };
  }
  const item = balances.find(
    (b) => (b?.asset || "").trim().toUpperCase() === alvo
  );
  if (!item) return { free: 0, locked: 0 };

  const free = truncar7Casas(parseFloat(String(item.free ?? "0")) || 0);
  const locked = truncar7Casas(parseFloat(String(item.locked ?? "0")) || 0);
  return { free, locked };
}

/**
 * Consulta a carteira de Fundos (Funding Wallet) da Binance via SAPI.
 * Retorna lista vazia de forma segura caso SAPI não esteja disponível.
 */
export async function getFundingWallet(
  asset?: string
): Promise<FundingBalanceItem[]> {
  const { apiKey, secretKey, apiUrl } = getBinanceCredentials();
  if (!apiKey || !secretKey) return [];

  const sapiBase = extrairBaseSapi(apiUrl);
  const params: Record<string, string | number> = {
    timestamp: Date.now(),
    recvWindow: 60000,
  };
  if (asset && asset.trim()) {
    params.asset = asset.trim().toUpperCase();
  }

  const signedQs = assinarQueryBinance(params, secretKey);

  try {
    const response = await httpPost(
      `${sapiBase}/sapi/v1/asset/get-funding-asset?${signedQs}`,
      {
        headers: { "X-MBX-APIKEY": apiKey },
        timeout: 15000,
      }
    );

    if (!Array.isArray(response.data)) return [];
    return response.data.filter(
      (b: any) =>
        parseFloat(String(b?.free ?? "0")) > 0 ||
        parseFloat(String(b?.locked ?? "0")) > 0 ||
        parseFloat(String(b?.freeze ?? "0")) > 0
    );
  } catch (error: any) {
    console.warn(
      "⚠️ [Funding] Não foi possível consultar carteira de Fundos:",
      error?.response?.data || error?.message || error
    );
    return [];
  }
}

function isErroPermissaoBinance(error: any): boolean {
  const status = error?.response?.status;
  const code = error?.response?.data?.code;
  const msg = String(
    error?.response?.data?.msg || error?.message || ""
  ).toLowerCase();

  return (
    status === 401 ||
    status === 403 ||
    code === -1002 ||
    code === -2015 ||
    msg.includes("permissions") ||
    msg.includes("invalid api-key")
  );
}

/**
 * Transfere saldo da carteira de Fundos para a carteira Spot (FUNDING_MAIN)
 * usando precisão de até 7 casas decimais.
 */
export async function transferirFundosParaSpot(
  asset: string,
  quantidade: number
): Promise<ResultadoTransferencia> {
  const ativo = (asset || "").trim().toUpperCase();
  const qtd = truncar7Casas(quantidade);

  if (!ativo || qtd <= 0) {
    return {
      ok: false,
      quantidadeTransferida: 0,
      erro: "Quantidade insuficiente para transferência.",
    };
  }

  const { apiKey, secretKey, apiUrl } = getBinanceCredentials();
  if (!apiKey || !secretKey) {
    return {
      ok: false,
      quantidadeTransferida: 0,
      erro: "Credenciais da Binance não configuradas.",
    };
  }

  const sapiBase = extrairBaseSapi(apiUrl);
  const amountStr = formatar7Casas(qtd).replace(/\.?0+$/, "") || "0";
  const signedQs = assinarQueryBinance(
    {
      type: "FUNDING_MAIN",
      asset: ativo,
      amount: amountStr,
      timestamp: Date.now(),
      recvWindow: 60000,
    },
    secretKey
  );

  try {
    const response = await httpPost(
      `${sapiBase}/sapi/v1/asset/transfer?${signedQs}`,
      {
        headers: { "X-MBX-APIKEY": apiKey },
        timeout: 15000,
      }
    );

    await AlertTele(
      `🔄 Resgate automático (Fundos ➔ Spot): ${formatar7Casas(qtd)} ${ativo} transferido para Spot.`
    );

    return {
      ok: true,
      quantidadeTransferida: qtd,
      tranId: response.data?.tranId,
    };
  } catch (error: any) {
    const erroPermissao = isErroPermissaoBinance(error);
    const detalheApi =
      error?.response?.data?.msg || error?.message || String(error);
    const msg = erroPermissao
      ? `Permissão insuficiente na API Key da Binance para resgatar ${ativo} de Fundos para Spot. Ative "Enable Universal Transfer" no Gerenciamento de API da Binance. (${detalheApi})`
      : `Falha ao resgatar ${formatar7Casas(qtd)} ${ativo} de Fundos para Spot: ${detalheApi}`;

    console.error("❌ [Funding] Erro no resgate Fundos -> Spot:", msg);
    await notificarErroTelegram("Resgate Fundos -> Spot", new Error(msg));

    return {
      ok: false,
      quantidadeTransferida: 0,
      erro: msg,
      erroPermissao,
    };
  }
}

/**
 * Consulta saldos nas carteiras Spot e Fundos da Binance em paralelo,
 * trunca com 7 casas decimais e persiste USDT + cripto ativa no banco SQLite.
 */
export async function consultarESalvarSaldos(
  symbol: string = DEFAULT_SYMBOL,
  deps: ConsultarSaldosDeps = {}
): Promise<SaldosConsolidados> {
  const par = (symbol || DEFAULT_SYMBOL).trim().toUpperCase();
  const moeda = par.replace(/USDT$/i, "");

  const fetchSpot = deps.fetchSpot ?? getSpotWallet;
  const fetchFunding = deps.fetchFunding ?? (() => getFundingWallet());
  const salvarNoBanco = deps.salvarNoBanco ?? salvarSaldosPar;

  const [spotWallet, fundingBalances] = await Promise.all([
    fetchSpot(),
    fetchFunding(),
  ]);

  const spotBalances: any[] = Array.isArray(spotWallet?.balances)
    ? spotWallet.balances
    : [];
  const fundingLista: FundingBalanceItem[] = Array.isArray(fundingBalances)
    ? fundingBalances
    : [];

  const usdtSpot = extrairSaldoAtivo(spotBalances, "USDT");
  const usdtFunding = extrairSaldoAtivo(fundingLista, "USDT");
  const criptoSpot = extrairSaldoAtivo(spotBalances, moeda);
  const criptoFunding = extrairSaldoAtivo(fundingLista, moeda);

  const usdt: SaldoParAtivo = {
    spotFree: usdtSpot.free,
    spotLocked: usdtSpot.locked,
    fundingFree: usdtFunding.free,
    totalFree: truncar7Casas(usdtSpot.free + usdtFunding.free),
  };

  const cripto: SaldoParAtivo = {
    spotFree: criptoSpot.free,
    spotLocked: criptoSpot.locked,
    fundingFree: criptoFunding.free,
    totalFree: truncar7Casas(criptoSpot.free + criptoFunding.free),
  };

  await salvarNoBanco(
    par,
    {
      spotFree: usdt.spotFree,
      spotLocked: usdt.spotLocked,
      fundingFree: usdt.fundingFree,
    },
    {
      spotFree: cripto.spotFree,
      spotLocked: cripto.spotLocked,
      fundingFree: cripto.fundingFree,
    }
  );

  return {
    symbol: par,
    moeda,
    usdt,
    cripto,
    spotBalances,
    fundingBalances: fundingLista,
  };
}

function esperarMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Garante saldo disponível na carteira Spot antes de executar compra/venda:
 * 1. Consulta Spot + Fundos e atualiza o banco.
 * 2. Se Spot já atender ao valor mínimo, retorna imediatamente.
 * 3. Caso contrário, verifica Fundos; se houver saldo lá que viabilize a operação,
 *    resgata via FUNDING_MAIN, aguarda liquidação (~500ms), reconsulta e atualiza o banco.
 */
export async function garantirSaldoNoSpot(
  asset: string,
  valorMinimoNecessario: number,
  symbol: string = DEFAULT_SYMBOL,
  deps: GarantirSaldoDeps = {}
): Promise<ResultadoGarantiaSpot> {
  const ativo = (asset || "").trim().toUpperCase();
  const par =
    symbol || (ativo === "USDT" ? DEFAULT_SYMBOL : `${ativo}USDT`);
  const consultar = deps.consultar ?? consultarESalvarSaldos;
  const transferir = deps.transferir ?? transferirFundosParaSpot;
  const aguardarMs = deps.aguardarMs ?? esperarMs;

  const saldos = await consultar(par);
  const alvo = ativo === "USDT" ? saldos.usdt : saldos.cripto;
  const spotFree = alvo.spotFree;
  const fundingFree = alvo.fundingFree;

  // 1) Se já há saldo suficiente no Spot, segue direto sem transferir.
  if (spotFree > 0 && spotFree >= valorMinimoNecessario) {
    return {
      disponivelNoSpot: spotFree,
      resgatouDeFundos: false,
      quantidadeResgatada: 0,
      fundingRestante: fundingFree,
    };
  }

  // 2) Se não está no Spot em valor suficiente, tenta resgatar de Fundos.
  const totalCombinado = truncar7Casas(spotFree + fundingFree);
  if (
    fundingFree > 0 &&
    (totalCombinado >= valorMinimoNecessario || valorMinimoNecessario === 0)
  ) {
    const res = await transferir(ativo, fundingFree);
    if (res.ok) {
      await aguardarMs(500);
      const saldosAtualizados = await consultar(par);
      const alvoAtualizado =
        ativo === "USDT" ? saldosAtualizados.usdt : saldosAtualizados.cripto;

      return {
        disponivelNoSpot: alvoAtualizado.spotFree,
        resgatouDeFundos: true,
        quantidadeResgatada: res.quantidadeTransferida,
        fundingRestante: alvoAtualizado.fundingFree,
      };
    }

    return {
      disponivelNoSpot: spotFree,
      resgatouDeFundos: false,
      quantidadeResgatada: 0,
      fundingRestante: fundingFree,
      erroResgate: res.erro,
    };
  }

  // 3) Sem saldo suficiente nem em Spot nem em Fundos.
  return {
    disponivelNoSpot: spotFree,
    resgatouDeFundos: false,
    quantidadeResgatada: 0,
    fundingRestante: fundingFree,
  };
}
