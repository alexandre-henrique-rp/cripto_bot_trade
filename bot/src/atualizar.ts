import getCurrentPrice from "../../src/bank/currentPrice.ts";
import GET_CONFIG from "../../src/database/config.ts";
import GET_DB from "../../src/database/get.ts";
import { getMonitorState } from "../../src/database/monitorState.ts";
import { obterMedias } from "../../src/analise/medias.ts";
import { decidirReversao } from "../../src/analise/estrategia.ts";
import { sincronizarPosicaoExistente } from "../../src/bank/syncPosition.ts";
import { consultarESalvarSaldos } from "../../src/bank/funding.ts";
import formatarMoeda from "../../src/lib/format_moeda.ts";
import { formatar7Casas } from "../../src/lib/symbol.ts";

export interface DadosAtualizacao {
  symbol: string;
  moeda: string;
  usdtSpot: number;
  usdtFundos: number;
  usdtTotal: number;
  criptoSpot: number;
  criptoFundos: number;
  criptoTotal: number;
  valorMoedaUsd: number;
  precoAtual: number;
  posicaoLiberada: boolean;
  temCripto: boolean;
  precoCompra: number;
  fase: string;
  decisaoAcao: string;
  decisaoMotivo: string;
  mediasDisponiveis: boolean;
  mediaMinima?: number;
  mediaVenda?: number;
  mediaGeral?: number;
  maxAlta?: number;
  reversalPercent: number;
}

/**
 * Formata o relatório de sincronização e recálculo da estratégia
 * para envio ao usuário no Telegram.
 */
export function formatarMensagemAtualizar(dados: DadosAtualizacao): string {
  let avisoVenda = "";
  if (dados.posicaoLiberada) {
    avisoVenda =
      `⚠️ *Detectada venda manual na Binance!*\n` +
      `O saldo anterior de ${dados.moeda} foi liquidado na corretora. O bot liberou a posição anterior no banco e está pronto para uma nova COMPRA.\n\n`;
  }

  const temFundos = dados.usdtFundos > 0 || dados.criptoFundos > 0;
  const notaFundos = temFundos
    ? `ℹ️ Há saldo na carteira de Fundos. O bot fará o resgate automático para Spot no momento da compra/venda.\n\n`
    : "";

  const statusPosicao = dados.temCripto
    ? `🟢 Posicionado (Monitorando VENDA)\n• Preço base de compra: ${formatarMoeda(
        dados.precoCompra
      )}`
    : `⚪ Sem cripto (Aguardando oportunidade de COMPRA)`;

  let blocoMedias = `• Médias da janela: Aguardando dados do CoinMarketCap\n`;
  if (dados.mediasDisponiveis && dados.mediaMinima && dados.mediaVenda) {
    blocoMedias =
      `• Média Mínima (zona de compra): ${formatarMoeda(dados.mediaMinima)}\n` +
      `• Média de Venda (zona de venda): ${formatarMoeda(dados.mediaVenda)}\n` +
      `• Média Geral: ${formatarMoeda(dados.mediaGeral || 0)}\n` +
      (dados.maxAlta
        ? `• Máxima da janela: ${formatarMoeda(dados.maxAlta)}\n`
        : "");
  }

  let acaoEmoji = "⏳";
  if (dados.decisaoAcao === "COMPRAR") acaoEmoji = "🟢 COMPRAR";
  else if (dados.decisaoAcao === "VENDER") acaoEmoji = "🔴 VENDER";
  else acaoEmoji = "⏸️ AGUARDAR";

  return (
    `🔄 *Sincronização e Recálculo com a Binance*\n\n` +
    avisoVenda +
    `💰 *Saldos na Binance (Spot + Fundos):*\n` +
    `• USDT: Spot ${formatar7Casas(dados.usdtSpot)} | Fundos ${formatar7Casas(
      dados.usdtFundos
    )} (Total: ${formatarMoeda(dados.usdtTotal)})\n` +
    `• ${dados.moeda}: Spot ${formatar7Casas(
      dados.criptoSpot
    )} | Fundos ${formatar7Casas(dados.criptoFundos)} (Total: ${formatar7Casas(
      dados.criptoTotal
    )} ≈ ${formatarMoeda(dados.valorMoedaUsd)})\n\n` +
    notaFundos +
    `📌 *Posição do Bot:*\n` +
    `• Estado: ${statusPosicao}\n\n` +
    `📊 *Mercado e Análise:*\n` +
    `• Preço atual do ${dados.symbol}: ${formatarMoeda(dados.precoAtual)}\n` +
    blocoMedias +
    `• Reversão configurada: ${dados.reversalPercent}%\n\n` +
    `🚦 *Próximo passo na estratégia:*\n` +
    `• Sugestão imediata: ${acaoEmoji}\n` +
    `• Situação: ${dados.decisaoMotivo}`
  );
}

/**
 * /atualizar ou /sincronizar — consulta a Binance na hora (Spot + Fundos),
 * atualiza os saldos no banco SQLite, sincroniza a posição (fecha se vendeu ou
 * assume se comprou), busca as médias e recalcula imediatamente a estratégia.
 */
export default async function atualizar(): Promise<string> {
  try {
    const config = await GET_CONFIG();
    const symbol = config.symbol || process.env.SYMBOL || "SOLUSDT";
    const moeda = symbol.replace(/USDT$/i, "");
    const reversal = config.reversal_percent || 5;

    // 1) Consulta a cotação atual do par na Binance
    const precoAtual = await getCurrentPrice(symbol, 1);

    // 2) Consulta Spot + Fundos, salva no banco SQLite e sincroniza posição
    const syncRes = await sincronizarPosicaoExistente(symbol, precoAtual, true);
    const posicaoLiberada = Boolean(syncRes?.posicaoLiberada);
    const saldos = syncRes?.saldos ?? (await consultarESalvarSaldos(symbol));

    const valorMoedaUsd = Number(
      (saldos.cripto.totalFree * precoAtual).toFixed(2)
    );

    // 3) Lê o estado da carteira no banco atualizado
    const walletDb = await GET_DB(symbol);
    const mesmaMoeda =
      !walletDb?.symbol ||
      walletDb.symbol.toUpperCase() === symbol.toUpperCase();
    const temCripto =
      walletDb?.sellPrice === true && !!walletDb?.price && mesmaMoeda;
    const precoCompra = walletDb?.price || 0;

    // 4) Carrega as médias do CoinMarketCap
    const medias = await obterMedias(symbol, config.analysis_window_days || 1);

    // 5) Recalcula a estratégia com o estado atual
    let decisaoAcao = "NENHUMA";
    let decisaoMotivo = "Aguardando médias para recálculo.";
    if (medias) {
      const estadoBanco = await getMonitorState();
      const resultado = decidirReversao(
        temCripto,
        precoAtual,
        medias,
        reversal,
        estadoBanco
      );
      decisaoAcao = resultado.acao;
      decisaoMotivo = resultado.motivo;
    }

    const dados: DadosAtualizacao = {
      symbol,
      moeda,
      usdtSpot: saldos.usdt.spotFree,
      usdtFundos: saldos.usdt.fundingFree,
      usdtTotal: saldos.usdt.totalFree,
      criptoSpot: saldos.cripto.spotFree,
      criptoFundos: saldos.cripto.fundingFree,
      criptoTotal: saldos.cripto.totalFree,
      valorMoedaUsd,
      precoAtual,
      posicaoLiberada,
      temCripto,
      precoCompra,
      fase: temCripto ? "MONITOR_SELL" : "MONITOR_BUY",
      decisaoAcao,
      decisaoMotivo,
      mediasDisponiveis: Boolean(medias),
      mediaMinima: medias?.mediaMinima,
      mediaVenda: medias?.mediaVenda,
      mediaGeral: medias?.mediaGeral,
      maxAlta: medias?.maxAlta,
      reversalPercent: reversal,
    };

    return formatarMensagemAtualizar(dados);
  } catch (error: any) {
    return `❌ Erro ao sincronizar com a Binance: ${
      error?.message || String(error)
    }`;
  }
}
