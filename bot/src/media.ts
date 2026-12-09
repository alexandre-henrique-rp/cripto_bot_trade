import GET_CONFIG from "../../src/database/config.ts";
import { mediasEstaoProntas, obterMedias } from "../../src/analise/medias.ts";
import formatarMoeda from "../../src/lib/format_moeda.ts";

/**
 * Monta a mensagem com as referências de preço da janela de análise (1 a 5 dias).
 */
export default async function media(): Promise<string> {
  try {
    const config = await GET_CONFIG();
    const symbol = config.symbol || process.env.SYMBOL || "SOLUSDT";
    const janela = config.analysis_window_days || 1;

    const m = await obterMedias(symbol, janela);
    if (!m) {
      return `⏳ Ainda coletando dados do CoinMarketCap para ${symbol}. Aguarde alguns ciclos de coleta.`;
    }

    const prontidao = mediasEstaoProntas(m);
    const avisoHistorico = !prontidao.prontas
      ? `\n\n⚠️ ${prontidao.motivo}`
      : "";

    let posicaoAtual = "entre a zona de compra e a de venda";
    if (m.precoAtual <= m.mediaMinima) {
      posicaoAtual = "na ZONA DE COMPRA (abaixo/igual à média mínima)";
    } else if (m.precoAtual >= m.mediaVenda) {
      posicaoAtual = "na ZONA DE VENDA (acima/igual à média de venda)";
    }

    return (
      `📊 MÉDIAS DE ${symbol} (janela: ${m.janelaDias} dia(s), ${m.amostras} amostras)\n\n` +
      `• 🔺 Pico máximo da janela: ${formatarMoeda(m.maxAlta)}\n` +
      `• 🟢 Zona de venda (média de venda): ${formatarMoeda(m.mediaVenda)}\n` +
      `• ⚪ Média geral: ${formatarMoeda(m.mediaGeral)}\n` +
      `• 🔵 Zona de compra (média mínima): ${formatarMoeda(m.mediaMinima)}\n` +
      `• 🔻 Fundo mínimo da janela: ${formatarMoeda(m.minMax)}\n\n` +
      `• Preço da última coleta: ${formatarMoeda(m.precoAtual)}\n` +
      `• Situação: preço ${posicaoAtual}` +
      avisoHistorico
    );
  } catch (error: any) {
    return `❌ Erro ao calcular médias: ${error?.message || String(error)}`;
  }
}
