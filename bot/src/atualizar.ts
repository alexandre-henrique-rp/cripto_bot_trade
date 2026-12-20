import getCurrentPrice from "../../src/bank/currentPrice.ts";
import GET_CONFIG from "../../src/database/config.ts";
import GET_DB from "../../src/database/get.ts";
import { getMonitorState } from "../../src/database/monitorState.ts";
import { mediasEstaoProntas, obterMedias } from "../../src/analise/medias.ts";
import {
  FATOR_MIN_LUCRO_VENDA,
  decidirReversao,
} from "../../src/analise/estrategia.ts";
import {
  MIN_POSICAO_USD,
  avaliarPosicaoCarteira,
  sincronizarPosicaoExistente,
} from "../../src/bank/syncPosition.ts";
import { consultarESalvarSaldos } from "../../src/bank/funding.ts";
import formatarMoeda from "../../src/lib/format_moeda.ts";
import { formatar7Casas } from "../../src/lib/symbol.ts";

export interface DadosAtualizacao {
  symbol: string;
  moeda: string;
  usdtSpot: number;
  usdtEarn?: number;
  usdtFundos: number;
  usdtTotal: number;
  criptoSpot: number;
  criptoEarn?: number;
  criptoFundos: number;
  criptoTotal: number;
  valorMoedaUsd: number;
  precoAtual: number;
  posicaoLiberada: boolean;
  temCripto: boolean;
  precoCompra: number;
  custoDesconhecido?: boolean;
  precoMinimoLucro?: number;
  fase: string;
  extremePrice?: number | null;
  decisaoAcao: string;
  decisaoMotivo: string;
  mediasDisponiveis: boolean;
  mediaMinima?: number;
  mediaVenda?: number;
  mediaGeral?: number;
  maxAlta?: number;
  reversalPercent: number;
  autoSubscribeAtivo?: boolean;
  criptoEhPoeira?: boolean;
}

function traduzirFaseMonitoramento(
  fase: string,
  temCripto: boolean,
  extremePrice?: number | null
): string {
  if (fase === "MONITOR_BUY") {
    const fundo =
      extremePrice && extremePrice > 0
        ? ` (menor fundo visto: ${formatarMoeda(extremePrice)})`
        : "";
    return `Monitorando fundo para COMPRAR${fundo}`;
  }
  if (fase === "MONITOR_SELL") {
    const topo =
      extremePrice && extremePrice > 0
        ? ` (maior topo visto: ${formatarMoeda(extremePrice)})`
        : "";
    return `Monitorando topo para VENDER${topo}`;
  }
  return temCripto
    ? "Aguardando preço subir para zona de venda"
    : "Aguardando preço cair para zona de compra";
}

/**
 * Formata o relatório de sincronização e recálculo da estratégia
 * para envio ao usuário no Telegram (texto puro, sem Markdown).
 */
export function formatarMensagemAtualizar(dados: DadosAtualizacao): string {
  const usdtEarn = dados.usdtEarn ?? 0;
  const criptoEarn = dados.criptoEarn ?? 0;

  let avisoVenda = "";
  if (dados.posicaoLiberada) {
    avisoVenda =
      `⚠️ Detectada venda manual na Binance!\n` +
      `O saldo anterior de ${dados.moeda} foi liquidado na corretora. A posição anterior foi liberada e o bot está pronto para uma nova COMPRA.\n\n`;
  }

  const notas: string[] = [];
  if (usdtEarn > 0 || criptoEarn > 0 || dados.usdtFundos > 0 || dados.criptoFundos > 0) {
    notas.push(
      `ℹ️ Há saldo fora do Spot (Simple Earn/Fundos). O resgate para Spot acontece automaticamente antes da compra/venda.`
    );
  }
  if (dados.autoSubscribeAtivo) {
    notas.push(
      `⚡ Inscrição Automática do Simple Earn está ATIVA na Binance — o bot resgata automaticamente antes de operar.`
    );
  }
  if (dados.criptoEhPoeira) {
    notas.push(
      `🧹 O saldo residual de ${formatar7Casas(dados.criptoTotal)} ${dados.moeda} (≈ ${formatarMoeda(
        dados.valorMoedaUsd
      )}) está abaixo do mínimo de ${formatarMoeda(
        MIN_POSICAO_USD
      )} da Binance e é ignorado como poeira, mantendo o bot livre para COMPRAR.`
    );
  }
  const notaExtra = notas.length ? `${notas.join("\n")}\n\n` : "";

  const precoMinLucro =
    dados.precoMinimoLucro ??
    (dados.precoCompra > 0 ? dados.precoCompra * FATOR_MIN_LUCRO_VENDA : 0);

  let statusPosicao: string;
  if (!dados.temCripto) {
    statusPosicao = `⚪ Sem cripto (livre para COMPRAR na baixa)`;
  } else if (dados.custoDesconhecido) {
    statusPosicao =
      `🟡 Comprado, mas com custo de compra DESCONHECIDO\n` +
      `• O bot NÃO vende esta posição até você informar o preço pago.\n` +
      `• Use /assumir <preco_compra> (entre 50% e 200% do preço atual).`;
  } else {
    statusPosicao =
      `🟢 Comprado (monitorando momento de VENDA)\n` +
      `• Preço pago na compra: ${formatarMoeda(dados.precoCompra)}\n` +
      `• Mínimo sem prejuízo (com taxas): ${formatarMoeda(precoMinLucro)}`;
  }

  const faseLegivel = traduzirFaseMonitoramento(
    dados.fase,
    dados.temCripto,
    dados.extremePrice
  );

  let blocoMedias = `• Médias da janela: aguardando histórico suficiente do CoinMarketCap\n`;
  if (dados.mediasDisponiveis && dados.mediaMinima && dados.mediaVenda) {
    blocoMedias =
      `• Zona de compra (média mínima): ${formatarMoeda(dados.mediaMinima)}\n` +
      `• Média geral: ${formatarMoeda(dados.mediaGeral || 0)}\n` +
      `• Zona de venda (média de venda): ${formatarMoeda(dados.mediaVenda)}\n` +
      (dados.maxAlta
        ? `• Pico máximo da janela: ${formatarMoeda(dados.maxAlta)}\n`
        : "");
  }

  let acaoTexto = "⏸️ AGUARDAR";
  if (dados.decisaoAcao === "COMPRAR") acaoTexto = "🟢 COMPRAR AGORA";
  else if (dados.decisaoAcao === "VENDER") acaoTexto = "🔴 VENDER AGORA";

  return (
    `🔄 SINCRONIZAÇÃO COM A BINANCE (${dados.symbol})\n\n` +
    avisoVenda +
    `💰 SALDOS (Spot + Earn + Fundos)\n` +
    `• USDT: Spot ${formatar7Casas(dados.usdtSpot)} | Earn ${formatar7Casas(
      usdtEarn
    )} | Fundos ${formatar7Casas(dados.usdtFundos)} (Total: ${formatarMoeda(
      dados.usdtTotal
    )})\n` +
    `• ${dados.moeda}: Spot ${formatar7Casas(
      dados.criptoSpot
    )} | Earn ${formatar7Casas(criptoEarn)} | Fundos ${formatar7Casas(
      dados.criptoFundos
    )} (Total: ${formatar7Casas(dados.criptoTotal)} ≈ ${formatarMoeda(
      dados.valorMoedaUsd
    )})\n\n` +
    notaExtra +
    `📌 SITUAÇÃO ATUAL\n` +
    `• Posição: ${statusPosicao}\n` +
    `• Monitoramento: ${faseLegivel}\n\n` +
    `📊 REFERÊNCIAS DO MERCADO\n` +
    `• Preço atual: ${formatarMoeda(dados.precoAtual)}\n` +
    blocoMedias +
    `• Reversão configurada: ${dados.reversalPercent}%\n\n` +
    `🚦 PRÓXIMO PASSO\n` +
    `• Decisão: ${acaoTexto}\n` +
    `• Motivo: ${dados.decisaoMotivo}`
  );
}

/**
 * /atualizar ou /sincronizar — consulta a Binance na hora (Spot + Simple Earn + Fundos),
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

    // 2) Consulta Spot + Earn + Fundos, salva no banco SQLite e sincroniza posição
    const syncRes = await sincronizarPosicaoExistente(symbol, precoAtual, true);
    const posicaoLiberada = Boolean(syncRes?.posicaoLiberada);
    const saldos = syncRes?.saldos ?? (await consultarESalvarSaldos(symbol));

    const avalCripto = avaliarPosicaoCarteira(
      saldos.cripto.totalFree,
      symbol,
      precoAtual
    );
    const valorMoedaUsd = avalCripto.valorEstimadoUsd;

    // 3) Lê o estado da carteira no banco atualizado
    const walletDb = await GET_DB(symbol);
    const mesmaMoeda =
      !walletDb?.symbol ||
      walletDb.symbol.toUpperCase() === symbol.toUpperCase();
    const temCripto = walletDb?.sellPrice === true && mesmaMoeda;
    const precoCompra = walletDb?.price ?? 0;
    const custoDesconhecido = temCripto && !(precoCompra > 0);

    // 4) Carrega as médias do CoinMarketCap e valida prontidão
    const medias = await obterMedias(symbol, config.analysis_window_days || 1);
    const prontidaoMedias = mediasEstaoProntas(medias);
    const estadoBanco = await getMonitorState();

    // 5) Recalcula a estratégia com o estado real
    let decisaoAcao = "NENHUMA";
    let decisaoMotivo =
      prontidaoMedias.motivo || "Aguardando médias para recálculo.";
    let faseAtual: string = estadoBanco.phase;
    let extremeAtual: number | null = estadoBanco.extremePrice;

    if (prontidaoMedias.prontas && medias) {
      const resultado = decidirReversao(
        temCripto,
        precoAtual,
        medias,
        reversal,
        estadoBanco,
        precoCompra
      );
      decisaoAcao = resultado.acao;
      decisaoMotivo = resultado.motivo;
      faseAtual = resultado.novoEstado.phase;
      extremeAtual = resultado.novoEstado.extremePrice;
    }

    const dados: DadosAtualizacao = {
      symbol,
      moeda,
      usdtSpot: saldos.usdt.spotFree,
      usdtEarn: saldos.usdt.earnFree ?? 0,
      usdtFundos: saldos.usdt.fundingFree,
      usdtTotal: saldos.usdt.totalFree,
      criptoSpot: saldos.cripto.spotFree,
      criptoEarn: saldos.cripto.earnFree ?? 0,
      criptoFundos: saldos.cripto.fundingFree,
      criptoTotal: saldos.cripto.totalFree,
      valorMoedaUsd,
      precoAtual,
      posicaoLiberada,
      temCripto,
      precoCompra,
      custoDesconhecido,
      precoMinimoLucro:
        precoCompra > 0 ? precoCompra * FATOR_MIN_LUCRO_VENDA : 0,
      fase: faseAtual,
      extremePrice: extremeAtual,
      decisaoAcao,
      decisaoMotivo,
      mediasDisponiveis: Boolean(prontidaoMedias.prontas && medias),
      mediaMinima: medias?.mediaMinima,
      mediaVenda: medias?.mediaVenda,
      mediaGeral: medias?.mediaGeral,
      maxAlta: medias?.maxAlta,
      reversalPercent: reversal,
      autoSubscribeAtivo: Boolean(
        saldos.usdt.autoSubscribe || saldos.cripto.autoSubscribe
      ),
      criptoEhPoeira: avalCripto.ehPoeira,
    };

    return formatarMensagemAtualizar(dados);
  } catch (error: any) {
    return `❌ Erro ao sincronizar com a Binance: ${
      error?.message || String(error)
    }`;
  }
}
