import { prisma } from "../../src/database/prisma.ts";
import GET_CONFIG from "../../src/database/config.ts";
import GET_DB from "../../src/database/get.ts";
import { getMonitorState } from "../../src/database/monitorState.ts";
import { mediasEstaoProntas, obterMedias } from "../../src/analise/medias.ts";
import formatarMoeda from "../../src/lib/format_moeda.ts";

// Soma o lucro (campo 'lucro' das vendas) desde um ponto no tempo para o par ativo.
async function lucroDesde(
  desde: Date,
  symbol?: string
): Promise<{ total: number; qtd: number }> {
  const vendas = await prisma.sales.findMany({
    where: {
      ...(symbol ? { symbol } : {}),
      createdAt: { gte: desde },
    },
    select: { lucro: true },
  });
  const total = vendas.reduce((acc, v) => acc + parseFloat(v.lucro || "0"), 0);
  return { total, qtd: vendas.length };
}

/**
 * Status geral: bot rodando, posição atual, monitoramento, config resumida e lucro em 24h / 7 dias / 30 dias.
 */
export default async function status(): Promise<string> {
  try {
    const config = await GET_CONFIG();
    const symbol = config.symbol || process.env.SYMBOL || "SOLUSDT";
    const [estado, walletDb, medias] = await Promise.all([
      getMonitorState(),
      GET_DB(symbol),
      obterMedias(symbol, config.analysis_window_days || 1),
    ]);

    const agora = Date.now();
    const dia = 24 * 60 * 60 * 1000;
    const [l24, l7, l30] = await Promise.all([
      lucroDesde(new Date(agora - dia), symbol),
      lucroDesde(new Date(agora - 7 * dia), symbol),
      lucroDesde(new Date(agora - 30 * dia), symbol),
    ]);

    const temCripto =
      walletDb?.sellPrice === true &&
      !!walletDb?.price &&
      (!walletDb?.symbol ||
        walletDb.symbol.toUpperCase() === symbol.toUpperCase());

    const faseTxt =
      estado.phase === "MONITOR_BUY"
        ? `Monitorando fundo para COMPRAR${
            estado.extremePrice
              ? ` (fundo: ${formatarMoeda(estado.extremePrice)})`
              : ""
          }`
        : estado.phase === "MONITOR_SELL"
        ? `Monitorando topo para VENDER${
            estado.extremePrice
              ? ` (topo: ${formatarMoeda(estado.extremePrice)})`
              : ""
          }`
        : temCripto
        ? "Aguardando preço subir para zona de venda"
        : "Aguardando preço cair para zona de compra";

    const posicaoTxt = temCripto
      ? `Comprado a ${formatarMoeda(walletDb.price || 0)}`
      : "Sem cripto (livre para comprar)";

    const prontidaoMedias = mediasEstaoProntas(medias);
    const historicoTxt = prontidaoMedias.prontas
      ? `${medias!.amostras} amostras prontas`
      : prontidaoMedias.motivo;

    const ultimoPrecoTxt =
      estado.lastPrice && estado.lastPrice > 0
        ? `\n• Último preço visto: ${formatarMoeda(estado.lastPrice)}`
        : "";

    return (
      `🟢 STATUS DO BOT (${symbol})\n\n` +
      `• Operação: ${config.enabled ? "LIGADA 🟢" : "DESLIGADA ⏸️"}\n` +
      `• Posição: ${posicaoTxt}\n` +
      `• Monitoramento: ${faseTxt}${ultimoPrecoTxt}\n` +
      `• Histórico CMC: ${historicoTxt}\n\n` +
      `⚙️ CONFIGURAÇÃO\n` +
      `• Reversão: ${config.reversal_percent}%${
        config.auto_reversal ? " (ajuste automático)" : ""
      }\n` +
      `• Janela de análise: ${config.analysis_window_days} dia(s)\n` +
      `• Coleta CMC: a cada ${config.cmc_interval_min} min\n\n` +
      `📈 LUCRO ACUMULADO (${symbol})\n` +
      `• Últimas 24h: ${formatarMoeda(l24.total)} (${l24.qtd} vendas)\n` +
      `• Últimos 7 dias: ${formatarMoeda(l7.total)} (${l7.qtd} vendas)\n` +
      `• Últimos 30 dias: ${formatarMoeda(l30.total)} (${l30.qtd} vendas)`
    );
  } catch (error: any) {
    return `❌ Erro ao obter status: ${error?.message || String(error)}`;
  }
}
