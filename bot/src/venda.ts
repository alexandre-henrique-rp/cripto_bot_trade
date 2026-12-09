import { prisma } from "../../src/database/prisma.ts";
import GET_CONFIG from "../../src/database/config.ts";
import formatarMoeda from "../../src/lib/format_moeda.ts";
import { formatar7Casas } from "../../src/lib/symbol.ts";
import { formatarDataHoraBR } from "../../src/sms/notificacoes.ts";

/**
 * Última venda: data/hora (Brasília), quantidade vendida, compra/venda e lucro em dólar/%.
 */
export default async function venda(): Promise<string> {
  try {
    const config = await GET_CONFIG();
    const symbolAtivo = config.symbol || process.env.SYMBOL || "SOLUSDT";

    let ultima = await prisma.sales.findFirst({
      where: { symbol: symbolAtivo },
      orderBy: { createdAt: "desc" },
    });

    if (!ultima) {
      ultima = await prisma.sales.findFirst({
        orderBy: { createdAt: "desc" },
      });
    }

    if (!ultima) return "ℹ️ Nenhuma venda registrada ainda.";

    const data = new Date(ultima.createdAt);
    const par = ultima.symbol || symbolAtivo;
    const moeda = par.replace(/USDT$/i, "") || "cripto";
    const qtd = parseFloat(ultima.quantidade || "0") || 0;
    const precoCompra = parseFloat(ultima.price_compra || "0") || 0;
    const precoVenda = parseFloat(ultima.price_venda || "0") || 0;
    const investido = parseFloat(ultima.valor_investido || "0") || 0;
    const recebido = parseFloat(ultima.valor_recebido || "0") || 0;
    const lucro = parseFloat(ultima.lucro || "0") || 0;
    const pctLucro = investido > 0 ? (lucro / investido) * 100 : 0;
    const sinal = lucro >= 0 ? "+" : "";
    const icone = lucro >= 0 ? "📈" : "📉";

    return (
      `🧾 ÚLTIMA VENDA (${par})\n\n` +
      `• Data e hora: ${formatarDataHoraBR(data)}\n` +
      `• Quantidade vendida: ${formatar7Casas(qtd)} ${moeda}\n` +
      `• Preço de compra: ${formatarMoeda(precoCompra)}\n` +
      `• Preço de venda: ${formatarMoeda(precoVenda)}\n` +
      `• Valor investido: ${formatarMoeda(investido)}\n` +
      `• Valor recebido: ${formatarMoeda(recebido)}\n` +
      `• ${icone} Lucro: ${sinal}${formatarMoeda(
        lucro
      )} (${sinal}${pctLucro.toFixed(2)}%)`
    );
  } catch (error: any) {
    return `❌ Erro ao buscar última venda: ${error?.message || String(error)}`;
  }
}
