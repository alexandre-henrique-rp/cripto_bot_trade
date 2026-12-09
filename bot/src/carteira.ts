import { httpGet } from "../../src/lib/http.ts";
import { getBinanceCredentials } from "../../src/config/vault.ts";
import getSpotWallet from "../../src/bank/wallet_spot.ts";
import {
  extrairSaldoAtivo,
  getFundingWallet,
} from "../../src/bank/funding.ts";
import {
  extrairSaldoEarnAtivo,
  getSimpleEarnFlexiblePositions,
} from "../../src/bank/earn.ts";
import GET_CONFIG from "../../src/database/config.ts";
import { salvarSaldosPar } from "../../src/database/balance.ts";
import formatarMoeda from "../../src/lib/format_moeda.ts";
import { formatar7Casas } from "../../src/lib/symbol.ts";

export interface BalanceBinance {
  asset: string;
  free: string;
  locked?: string;
}

export interface ItemCarteira {
  asset: string;
  free: number;
  locked: number;
  total: number;
  valorUsd: number | null;
}

const STABLECOINS_USD = new Set(["USDT", "USDC", "FDUSD", "BUSD", "TUSD", "USDP"]);

/**
 * Converte a lista de saldos da Binance e um mapa de preços (ex: { SOLUSDT: 180 })
 * em itens enriquecidos com o valor estimado em dólar, ordenados do maior para o menor.
 */
export function calcularItensCarteira(
  balances: BalanceBinance[],
  precosMap: Record<string, number>
): { itens: ItemCarteira[]; totalUsd: number } {
  let totalUsd = 0;

  const itens: ItemCarteira[] = balances
    .map((b) => {
      const asset = (b.asset || "").toUpperCase();
      const free = parseFloat(b.free || "0") || 0;
      const locked = parseFloat(b.locked || "0") || 0;
      const total = free + locked;

      let valorUsd: number | null = null;
      if (STABLECOINS_USD.has(asset)) {
        valorUsd = total;
      } else if (typeof precosMap[`${asset}USDT`] === "number") {
        valorUsd = total * precosMap[`${asset}USDT`];
      }

      if (valorUsd !== null) {
        totalUsd += valorUsd;
      }

      return { asset, free, locked, total, valorUsd };
    })
    .filter((item) => item.total > 0)
    .sort((a, b) => (b.valorUsd ?? -1) - (a.valorUsd ?? -1));

  return { itens, totalUsd };
}

/**
 * Formata uma linha de ativo para exibição com precisão de 7 casas decimais.
 */
function formatarLinhaAtivo(item: ItemCarteira): string {
  const qtdTxt = formatar7Casas(item.total);
  const lockedTxt =
    item.locked > 0
      ? ` (disp: ${formatar7Casas(item.free)} | ordem: ${formatar7Casas(
          item.locked
        )})`
      : "";
  const usdTxt =
    item.valorUsd !== null ? ` ≈ ${formatarMoeda(item.valorUsd)}` : "";
  return `• ${item.asset}: ${qtdTxt}${lockedTxt}${usdTxt}`;
}

/**
 * Formata a mensagem de texto puro para exibição no Telegram.
 */
export function formatarMensagemCarteira(
  itens: ItemCarteira[],
  totalUsd: number,
  itensFundos: ItemCarteira[] = [],
  totalFundosUsd: number = 0,
  itensEarn: ItemCarteira[] = [],
  totalEarnUsd: number = 0,
  autoSubscribeAtivo: boolean = false
): string {
  if (!itens.length && !itensFundos.length && !itensEarn.length) {
    return "💼 Carteira Binance Spot\n\nNenhum ativo com saldo positivo encontrado.";
  }

  const blocoSpot = itens.length
    ? `💼 Carteira Binance Spot\n\n${itens.map(formatarLinhaAtivo).join("\n")}\n\n💵 Total Spot estimado: ${formatarMoeda(
        totalUsd
      )}`
    : `💼 Carteira Binance Spot\n\nNenhum ativo com saldo positivo no Spot.`;

  const notaAutoSubscribe = autoSubscribeAtivo
    ? `\n⚡ Inscrição Automática do Earn ativa na Binance (resgate automático antes das ordens).`
    : `\nℹ️ Saldos no Simple Earn são resgatados automaticamente para Spot antes das operações.`;

  const blocoEarn = itensEarn.length
    ? `\n\n🌱 Binance Simple Earn (Flexível)\n\n${itensEarn
        .map(formatarLinhaAtivo)
        .join("\n")}\n\n💵 Total Earn estimado: ${formatarMoeda(
        totalEarnUsd
      )}${notaAutoSubscribe}`
    : "";

  const blocoFundos = itensFundos.length
    ? `\n\n🏦 Carteira de Fundos (Funding)\n\n${itensFundos
        .map(formatarLinhaAtivo)
        .join("\n")}\n\n💵 Total Fundos estimado: ${formatarMoeda(
        totalFundosUsd
      )}\nℹ️ Saldos em Fundos são resgatados automaticamente para Spot antes das operações.`
    : "";

  const totalGeral = totalUsd + totalEarnUsd + totalFundosUsd;
  const temOutraCarteira = itensFundos.length > 0 || itensEarn.length > 0;
  const rodapeTotal = temOutraCarteira
    ? `\n\n💰 Total geral (Spot + Earn + Fundos): ${formatarMoeda(totalGeral)}`
    : "";

  return `${blocoSpot}${blocoEarn}${blocoFundos}${rodapeTotal}`;
}

/**
 * Busca os preços atuais de todos os pares na Binance para estimar o saldo em USD.
 * Se falhar, retorna mapa vazio para não impedir a listagem das quantidades.
 */
async function buscarMapaPrecosBinance(): Promise<Record<string, number>> {
  const { apiUrl } = getBinanceCredentials();
  const baseUrl = apiUrl || "https://api.binance.com/api";
  try {
    const response = await httpGet(`${baseUrl}/v3/ticker/price`, {
      timeout: 10000,
    });
    const mapa: Record<string, number> = {};
    if (Array.isArray(response.data)) {
      for (const row of response.data) {
        if (row?.symbol && row?.price) {
          const p = parseFloat(row.price);
          if (!Number.isNaN(p)) mapa[row.symbol] = p;
        }
      }
    }
    return mapa;
  } catch {
    return {};
  }
}

/**
 * Comando /carteira — consulta todos os ativos com saldo nas contas Spot,
 * Simple Earn (Flexível) e Fundos da Binance e atualiza no banco os saldos do par ativo.
 */
export default async function carteira(): Promise<string> {
  try {
    const [wallet, earnPositions, fundingBalances, precosMap, config] =
      await Promise.all([
        getSpotWallet(),
        getSimpleEarnFlexiblePositions(),
        getFundingWallet(),
        buscarMapaPrecosBinance(),
        GET_CONFIG(),
      ]);
    const balances: BalanceBinance[] = wallet?.balances || [];
    const symbol = config.symbol || process.env.SYMBOL || "SOLUSDT";
    const moeda = symbol.replace(/USDT$/i, "");

    const usdtSpot = extrairSaldoAtivo(balances, "USDT");
    const usdtFunding = extrairSaldoAtivo(fundingBalances, "USDT");
    const usdtEarn = extrairSaldoEarnAtivo(earnPositions, "USDT");

    const criptoSpot = extrairSaldoAtivo(balances, moeda);
    const criptoFunding = extrairSaldoAtivo(fundingBalances, moeda);
    const criptoEarn = extrairSaldoEarnAtivo(earnPositions, moeda);

    await salvarSaldosPar(
      symbol,
      {
        spotFree: usdtSpot.free,
        spotLocked: usdtSpot.locked,
        fundingFree: usdtFunding.free,
        earnFree: usdtEarn.free,
      },
      {
        spotFree: criptoSpot.free,
        spotLocked: criptoSpot.locked,
        fundingFree: criptoFunding.free,
        earnFree: criptoEarn.free,
      }
    );

    const earnBalances: BalanceBinance[] = earnPositions.map((p) => ({
      asset: p.asset,
      free: String(p.redeemableAmount),
      locked: String(Math.max(0, p.totalAmount - p.redeemableAmount)),
    }));
    const autoSubscribeAtivo = earnPositions.some((p) => p.autoSubscribe);

    const { itens, totalUsd } = calcularItensCarteira(balances, precosMap);
    const { itens: itensFundos, totalUsd: totalFundosUsd } =
      calcularItensCarteira(fundingBalances, precosMap);
    const { itens: itensEarn, totalUsd: totalEarnUsd } =
      calcularItensCarteira(earnBalances, precosMap);

    return formatarMensagemCarteira(
      itens,
      totalUsd,
      itensFundos,
      totalFundosUsd,
      itensEarn,
      totalEarnUsd,
      autoSubscribeAtivo
    );
  } catch (error: any) {
    return `❌ Erro ao consultar carteira na Binance: ${
      error?.message || String(error)
    }`;
  }
}
