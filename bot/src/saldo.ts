import GET_CONFIG from "../../src/database/config.ts";
import getCurrentPrice from "../../src/bank/currentPrice.ts";
import { consultarESalvarSaldos } from "../../src/bank/funding.ts";
import {
  MIN_POSICAO_USD,
  avaliarPosicaoCarteira,
} from "../../src/bank/syncPosition.ts";
import formatarMoeda from "../../src/lib/format_moeda.ts";
import { formatar7Casas } from "../../src/lib/symbol.ts";

/**
 * Monta a mensagem de saldo: USDT (dólar) e a cripto configurada (Spot + Simple Earn + Fundos),
 * salvando o estado atualizado no banco SQLite.
 */
export default async function saldo(): Promise<string> {
  try {
    const config = await GET_CONFIG();
    const symbol = config.symbol || process.env.SYMBOL || "SOLUSDT";
    const [saldos, precoAtual] = await Promise.all([
      consultarESalvarSaldos(symbol),
      getCurrentPrice(symbol, 1).catch(() => 0),
    ]);

    const usdtEarn = saldos.usdt.earnFree ?? 0;
    const criptoEarn = saldos.cripto.earnFree ?? 0;

    let statusCripto = "";
    if (saldos.cripto.totalFree > 0 && precoAtual > 0) {
      const aval = avaliarPosicaoCarteira(
        saldos.cripto.totalFree,
        symbol,
        precoAtual
      );
      statusCripto = ` (≈ ${formatarMoeda(aval.valorEstimadoUsd)})`;
      if (aval.ehPoeira) {
        statusCripto += `\n• Status: 🧹 Poeira (< ${formatarMoeda(
          MIN_POSICAO_USD
        )}) — ignorada para não travar compras`;
      } else {
        statusCripto += `\n• Status: 🟢 Posição válida para venda`;
      }
    }

    const autoSubscribeAtivo = Boolean(
      saldos.usdt.autoSubscribe || saldos.cripto.autoSubscribe
    );
    const notas: string[] = [];
    if (usdtEarn > 0 || criptoEarn > 0 || saldos.usdt.fundingFree > 0 || saldos.cripto.fundingFree > 0) {
      notas.push(
        "ℹ️ Saldos em Simple Earn ou Fundos são resgatados automaticamente para Spot antes das ordens."
      );
    }
    if (autoSubscribeAtivo) {
      notas.push(
        "⚡ Inscrição Automática do Simple Earn está ATIVA na sua conta Binance."
      );
    }

    return (
      `💰 SALDO DA CONTA (${saldos.symbol})\n\n` +
      `💵 Dólar (USDT)\n` +
      `• Spot: ${formatar7Casas(saldos.usdt.spotFree)} (${formatarMoeda(
        saldos.usdt.spotFree
      )})\n` +
      `• Earn (Flexível): ${formatar7Casas(usdtEarn)} (${formatarMoeda(
        usdtEarn
      )})\n` +
      `• Fundos: ${formatar7Casas(saldos.usdt.fundingFree)}\n` +
      `• Total disponível para compra: ${formatar7Casas(
        saldos.usdt.totalFree
      )} (${formatarMoeda(saldos.usdt.totalFree)})\n\n` +
      `🪙 ${saldos.moeda}\n` +
      `• Spot: ${formatar7Casas(saldos.cripto.spotFree)}\n` +
      `• Earn (Flexível): ${formatar7Casas(criptoEarn)}\n` +
      `• Fundos: ${formatar7Casas(saldos.cripto.fundingFree)}\n` +
      `• Total: ${formatar7Casas(saldos.cripto.totalFree)}${statusCripto}` +
      (notas.length ? `\n\n${notas.join("\n")}` : "")
    );
  } catch (error: any) {
    return `❌ Erro ao consultar saldo: ${error?.message || String(error)}`;
  }
}
