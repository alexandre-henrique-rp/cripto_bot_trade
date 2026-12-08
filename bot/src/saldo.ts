import GET_CONFIG from "../../src/database/config.ts";
import { consultarESalvarSaldos } from "../../src/bank/funding.ts";
import formatarMoeda from "../../src/lib/format_moeda.ts";
import { formatar7Casas } from "../../src/lib/symbol.ts";

/**
 * Monta a mensagem de saldo: USDT (dólar) e a cripto configurada (Spot + Fundos),
 * salvando o estado atualizado no banco SQLite.
 */
export default async function saldo(): Promise<string> {
  try {
    const config = await GET_CONFIG();
    const symbol = config.symbol || process.env.SYMBOL || "SOLUSDT";
    const saldos = await consultarESalvarSaldos(symbol);

    return (
      `💰 Saldo da conta (${saldos.symbol})\n\n` +
      `• USDT (Spot): ${formatar7Casas(saldos.usdt.spotFree)} (${formatarMoeda(
        saldos.usdt.spotFree
      )})\n` +
      `• USDT (Fundos): ${formatar7Casas(saldos.usdt.fundingFree)}\n` +
      `• USDT Total: ${formatar7Casas(saldos.usdt.totalFree)} (${formatarMoeda(
        saldos.usdt.totalFree
      )})\n\n` +
      `• ${saldos.moeda} (Spot): ${formatar7Casas(saldos.cripto.spotFree)}\n` +
      `• ${saldos.moeda} (Fundos): ${formatar7Casas(saldos.cripto.fundingFree)}\n` +
      `• ${saldos.moeda} Total: ${formatar7Casas(saldos.cripto.totalFree)}`
    );
  } catch (error: any) {
    return `❌ Erro ao consultar saldo: ${error?.message || String(error)}`;
  }
}
