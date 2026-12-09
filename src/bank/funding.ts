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
import {
  assinarQueryBinance,
  executarComRetryTimestamp,
  extrairBaseSapi,
  isErroPermissaoBinance,
  obterTimestampBinance,
} from "./binanceAuth.ts";
import {
  extrairSaldoEarnAtivo,
  getSimpleEarnFlexiblePositions,
  resgatarSimpleEarnParaSpot,
  type EarnFlexiblePosition,
  type ResultadoResgateEarn,
} from "./earn.ts";

export { extrairBaseSapi, assinarQueryBinance };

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
  earnFree: number;
  earnLocked?: number;
  autoSubscribe?: boolean;
  totalFree: number;
}

export interface SaldosConsolidados {
  symbol: string;
  moeda: string;
  usdt: SaldoParAtivo;
  cripto: SaldoParAtivo;
  spotBalances: any[];
  fundingBalances: FundingBalanceItem[];
  earnPositions: EarnFlexiblePosition[];
}

export interface ResultadoGarantiaSpot {
  disponivelNoSpot: number;
  resgatouDeFundos: boolean;
  resgatouDeEarn: boolean;
  quantidadeResgatada: number;
  quantidadeResgatadaFundos: number;
  quantidadeResgatadaEarn: number;
  fundingRestante: number;
  earnRestante: number;
  erroResgate?: string;
}

export interface ConsultarSaldosDeps {
  fetchSpot?: () => Promise<any>;
  fetchFunding?: (asset?: string) => Promise<FundingBalanceItem[]>;
  fetchEarn?: () => Promise<EarnFlexiblePosition[]>;
  salvarNoBanco?: typeof salvarSaldosPar;
}

export interface GarantirSaldoDeps {
  consultar?: (symbol: string) => Promise<SaldosConsolidados>;
  transferir?: (
    asset: string,
    quantidade: number
  ) => Promise<ResultadoTransferencia>;
  resgatarEarn?: (
    asset: string,
    positions: EarnFlexiblePosition[]
  ) => Promise<ResultadoResgateEarn>;
  aguardarMs?: (ms: number) => Promise<void>;
  consolidarTudo?: boolean;
  maxTentativasLiquidacao?: number;
  intervalosLiquidacaoMs?: number[];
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

  try {
    const response = await executarComRetryTimestamp(async () => {
      const params: Record<string, string | number> = {
        timestamp: obterTimestampBinance(),
        recvWindow: 60000,
      };
      if (asset && asset.trim()) {
        params.asset = asset.trim().toUpperCase();
      }
      const signedQs = assinarQueryBinance(params, secretKey);
      return httpPost(
        `${sapiBase}/sapi/v1/asset/get-funding-asset?${signedQs}`,
        {
          headers: { "X-MBX-APIKEY": apiKey },
          timeout: 15000,
        }
      );
    }, apiUrl);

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

  try {
    const response = await executarComRetryTimestamp(async () => {
      const signedQs = assinarQueryBinance(
        {
          type: "FUNDING_MAIN",
          asset: ativo,
          amount: amountStr,
          timestamp: obterTimestampBinance(),
          recvWindow: 60000,
        },
        secretKey
      );
      return httpPost(`${sapiBase}/sapi/v1/asset/transfer?${signedQs}`, {
        headers: { "X-MBX-APIKEY": apiKey },
        timeout: 15000,
      });
    }, apiUrl);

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
 * Consulta saldos nas carteiras Spot, Simple Earn e Fundos da Binance em paralelo,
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
  const fetchEarn = deps.fetchEarn ?? (() => getSimpleEarnFlexiblePositions());
  const salvarNoBanco = deps.salvarNoBanco ?? salvarSaldosPar;

  const [spotWallet, fundingBalances, earnPositions] = await Promise.all([
    fetchSpot(),
    fetchFunding(),
    fetchEarn(),
  ]);

  const spotBalances: any[] = Array.isArray(spotWallet?.balances)
    ? spotWallet.balances
    : [];
  const fundingLista: FundingBalanceItem[] = Array.isArray(fundingBalances)
    ? fundingBalances
    : [];
  const earnLista: EarnFlexiblePosition[] = Array.isArray(earnPositions)
    ? earnPositions
    : [];

  const usdtSpot = extrairSaldoAtivo(spotBalances, "USDT");
  const usdtFunding = extrairSaldoAtivo(fundingLista, "USDT");
  const usdtEarn = extrairSaldoEarnAtivo(earnLista, "USDT");

  const criptoSpot = extrairSaldoAtivo(spotBalances, moeda);
  const criptoFunding = extrairSaldoAtivo(fundingLista, moeda);
  const criptoEarn = extrairSaldoEarnAtivo(earnLista, moeda);

  const usdt: SaldoParAtivo = {
    spotFree: usdtSpot.free,
    spotLocked: usdtSpot.locked,
    fundingFree: usdtFunding.free,
    earnFree: usdtEarn.free,
    earnLocked: usdtEarn.locked,
    autoSubscribe: usdtEarn.autoSubscribe,
    totalFree: truncar7Casas(usdtSpot.free + usdtFunding.free + usdtEarn.free),
  };

  const cripto: SaldoParAtivo = {
    spotFree: criptoSpot.free,
    spotLocked: criptoSpot.locked,
    fundingFree: criptoFunding.free,
    earnFree: criptoEarn.free,
    earnLocked: criptoEarn.locked,
    autoSubscribe: criptoEarn.autoSubscribe,
    totalFree: truncar7Casas(
      criptoSpot.free + criptoFunding.free + criptoEarn.free
    ),
  };

  await salvarNoBanco(
    par,
    {
      spotFree: usdt.spotFree,
      spotLocked: usdt.spotLocked,
      fundingFree: usdt.fundingFree,
      earnFree: usdt.earnFree,
    },
    {
      spotFree: cripto.spotFree,
      spotLocked: cripto.spotLocked,
      fundingFree: cripto.fundingFree,
      earnFree: cripto.earnFree,
    }
  );

  return {
    symbol: par,
    moeda,
    usdt,
    cripto,
    spotBalances,
    fundingBalances: fundingLista,
    earnPositions: earnLista,
  };
}

function esperarMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Garante saldo disponível na carteira Spot antes de executar compra/venda:
 * 1. Consulta Spot + Simple Earn + Fundos e atualiza o banco.
 * 2. Se Spot já atender ao valor mínimo (e consolidarTudo não for solicitado), retorna imediatamente.
 * 3. Caso contrário, se o total combinado (Spot + Earn + Fundos) viabilizar a operação,
 *    resgata automaticamente do Simple Earn e/ou Fundos para Spot, faz polling curto de liquidação
 *    e atualiza o banco.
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
  const resgatarEarn = deps.resgatarEarn ?? resgatarSimpleEarnParaSpot;
  const aguardarMs = deps.aguardarMs ?? esperarMs;
  const consolidarTudo = deps.consolidarTudo ?? false;
  const intervalos = deps.intervalosLiquidacaoMs ?? [500, 800, 1200, 1500];
  const maxTentativas = deps.maxTentativasLiquidacao ?? intervalos.length;

  const saldos = await consultar(par);
  const alvo = ativo === "USDT" ? saldos.usdt : saldos.cripto;
  const spotFree = alvo.spotFree;
  const fundingFree = alvo.fundingFree;
  const earnFree = alvo.earnFree ?? 0;

  const spotSuficiente = spotFree > 0 && spotFree >= valorMinimoNecessario;

  // 1) Se Spot já atende ao mínimo e não foi pedida consolidação completa (ou não há saldo fora do Spot), segue direto.
  if (
    spotSuficiente &&
    (!consolidarTudo || (fundingFree <= 0 && earnFree <= 0))
  ) {
    return {
      disponivelNoSpot: spotFree,
      resgatouDeFundos: false,
      resgatouDeEarn: false,
      quantidadeResgatada: 0,
      quantidadeResgatadaFundos: 0,
      quantidadeResgatadaEarn: 0,
      fundingRestante: fundingFree,
      earnRestante: earnFree,
    };
  }

  // 2) Se não há saldo suficiente mesmo somando Spot + Earn + Fundos, não tenta resgatar poeira.
  const totalCombinado = truncar7Casas(spotFree + fundingFree + earnFree);
  if (valorMinimoNecessario > 0 && totalCombinado < valorMinimoNecessario) {
    return {
      disponivelNoSpot: spotFree,
      resgatouDeFundos: false,
      resgatouDeEarn: false,
      quantidadeResgatada: 0,
      quantidadeResgatadaFundos: 0,
      quantidadeResgatadaEarn: 0,
      fundingRestante: fundingFree,
      earnRestante: earnFree,
    };
  }

  // 3) Resgata de Simple Earn e/ou Fundos quando houver saldo elegível.
  let resgatouDeEarn = false;
  let quantidadeResgatadaEarn = 0;
  let resgatouDeFundos = false;
  let quantidadeResgatadaFundos = 0;
  const erros: string[] = [];

  if (earnFree > 0) {
    const posicoesAtivo = (saldos.earnPositions || []).filter(
      (p) => (p.asset || "").trim().toUpperCase() === ativo
    );
    const resEarn = await resgatarEarn(ativo, posicoesAtivo);
    if (resEarn.ok && resEarn.quantidadeResgatada > 0) {
      resgatouDeEarn = true;
      quantidadeResgatadaEarn = resEarn.quantidadeResgatada;
    } else if (resEarn.erro) {
      erros.push(resEarn.erro);
    }
  }

  if (fundingFree > 0) {
    const resFund = await transferir(ativo, fundingFree);
    if (resFund.ok && resFund.quantidadeTransferida > 0) {
      resgatouDeFundos = true;
      quantidadeResgatadaFundos = resFund.quantidadeTransferida;
    } else if (resFund.erro) {
      erros.push(resFund.erro);
    }
  }

  const quantidadeResgatada = truncar7Casas(
    quantidadeResgatadaEarn + quantidadeResgatadaFundos
  );

  // 4) Se algum resgate foi disparado, faz polling curto até o saldo aparecer no Spot.
  if (resgatouDeEarn || resgatouDeFundos) {
    let saldosAtualizados = saldos;
    let alvoAtualizado = alvo;

    for (let i = 0; i < Math.max(1, maxTentativas); i++) {
      const espera = intervalos[i] ?? intervalos[intervalos.length - 1] ?? 500;
      await aguardarMs(espera);
      saldosAtualizados = await consultar(par);
      alvoAtualizado =
        ativo === "USDT" ? saldosAtualizados.usdt : saldosAtualizados.cripto;

      const novoSpot = alvoAtualizado.spotFree;
      const novoFunding = alvoAtualizado.fundingFree;
      const novoEarn = alvoAtualizado.earnFree ?? 0;

      const liquidouTudo =
        novoSpot >= truncar7Casas(spotFree + quantidadeResgatada * 0.99);
      const atingiuMinimoELimpou =
        spotFree < valorMinimoNecessario &&
        novoSpot >= valorMinimoNecessario &&
        novoFunding === 0 &&
        novoEarn === 0;

      if (liquidouTudo || atingiuMinimoELimpou) {
        break;
      }
    }

    const erroFinal =
      alvoAtualizado.spotFree < valorMinimoNecessario && erros.length > 0
        ? erros.join(" | ")
        : undefined;

    return {
      disponivelNoSpot: alvoAtualizado.spotFree,
      resgatouDeFundos,
      resgatouDeEarn,
      quantidadeResgatada,
      quantidadeResgatadaFundos,
      quantidadeResgatadaEarn,
      fundingRestante: alvoAtualizado.fundingFree,
      earnRestante: alvoAtualizado.earnFree ?? 0,
      ...(erroFinal ? { erroResgate: erroFinal } : {}),
    };
  }

  // 5) Se Spot já era suficiente e um resgate complementar falhou, não trava a operação.
  if (spotSuficiente) {
    if (erros.length > 0) {
      console.warn(
        `⚠️ [Consolidacao] Spot já possui ${formatar7Casas(spotFree)} ${ativo}; resgate complementar ignorado: ${erros.join(" | ")}`
      );
    }
    return {
      disponivelNoSpot: spotFree,
      resgatouDeFundos: false,
      resgatouDeEarn: false,
      quantidadeResgatada: 0,
      quantidadeResgatadaFundos: 0,
      quantidadeResgatadaEarn: 0,
      fundingRestante: fundingFree,
      earnRestante: earnFree,
    };
  }

  // 6) Falhou o resgate necessário para atingir o mínimo.
  return {
    disponivelNoSpot: spotFree,
    resgatouDeFundos: false,
    resgatouDeEarn: false,
    quantidadeResgatada: 0,
    quantidadeResgatadaFundos: 0,
    quantidadeResgatadaEarn: 0,
    fundingRestante: fundingFree,
    earnRestante: earnFree,
    ...(erros.length > 0 ? { erroResgate: erros.join(" | ") } : {}),
  };
}
