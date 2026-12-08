import newOrden from "./bank/order.ts";
import POST_DB from "./database/post.ts";
import UPDATE_DB from "./database/update.ts";
import GET_DB from "./database/get.ts";
import POST_VENDA from "./database/postSalles.ts";
import formatarMoeda from "./lib/format_moeda.ts";
import AlertTele from "./sms/telegram.ts";
import {
  formatarNotificacaoCompra,
  formatarNotificacaoVenda,
  notificarErroTelegram,
} from "./sms/notificacoes.ts";
import {
  saveErrorNotification,
  getLastErrorNotification,
} from "./database/errorNotification.ts";
import GET_CONFIG from "./database/config.ts";
import { obterMedias } from "./analise/medias.ts";
import { decidirReversao } from "./analise/estrategia.ts";
import {
  getMonitorState,
  setMonitorState,
} from "./database/monitorState.ts";
import { avaliarAutoReversal } from "./analise/auto_reversal.ts";
import { verificarProntidao } from "./config/credentials.ts";
import {
  ajustarQuantidade,
  ajustarQuantidadePorSimbolo,
  formatar7Casas,
  truncar7Casas,
} from "./lib/symbol.ts";
import {
  MIN_POSICAO_USD,
  atualizarSaldosPeriodicamente,
  sincronizarPosicaoExistente,
} from "./bank/syncPosition.ts";
import {
  consultarESalvarSaldos,
  garantirSaldoNoSpot,
} from "./bank/funding.ts";

// Log de "em espera" no máximo 1x/minuto, para não poluir.
let ultimoLogEspera = 0;
function logEspera(msg: string) {
  const agora = Date.now();
  if (agora - ultimoLogEspera > 60 * 1000) {
    ultimoLogEspera = agora;
    console.log(msg);
  }
}

// Mutex em memória para impedir que dois ticks simultâneos do WebSocket
// disparem ordens de compra/venda duplicadas antes do banco atualizar.
let processandoTick = false;

/**
 * Controlador chamado a cada tick do WebSocket da Binance.
 * Usa as médias do histórico (CoinMarketCap) + a máquina de estados de
 * reversão para decidir compra/venda.
 */
export default async function Controlador(currentPrice: number) {
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) return;
  if (processandoTick) return;
  processandoTick = true;

  try {
    const config = await GET_CONFIG();
    const symbol = config.symbol || process.env.SYMBOL || "SOLUSDT";
    const reversal = config.reversal_percent || 5;

    // 0) GATE: só opera se as credenciais estiverem completas E o bot ligado.
    //    Sem isso, apenas espera (não quebra, não negocia).
    const prontidao = verificarProntidao(config);
    if (!prontidao.pronto) {
      logEspera(
        `⏸️ Aguardando credenciais. Faltando: ${prontidao.faltando.join(
          "; "
        )}. Use /verificar no Telegram.`
      );
      return;
    }
    if (!config.enabled) {
      logEspera(
        "⏸️ Bot pronto, mas DESLIGADO. Use /iniciar no Telegram para começar a operar."
      );
      return;
    }

    // 1) Carrega as médias da janela de análise (24h -> até 5 dias).
    const medias = await obterMedias(symbol, config.analysis_window_days || 1);
    if (!medias) {
      // Ainda sem histórico suficiente do CoinMarketCap para operar (aguardando 1ª coleta).
      logEspera("⏳ Coletando dados do CoinMarketCap... aguardando histórico de preços (sem médias ainda).");
      return;
    }

    // 2) Descobre se já temos a cripto comprada (estado da carteira).
    const walletDb = await GET_DB(symbol);
    const mesmaMoeda =
      !walletDb?.symbol ||
      walletDb.symbol.toUpperCase() === symbol.toUpperCase();
    let temCripto =
      walletDb?.sellPrice === true && !!walletDb?.price && mesmaMoeda;
    let priceCompra = walletDb?.price || 0;
    let walletId = walletDb?.id || "";

    // Se o banco local diz que não há compra aberta, verifica (a cada 60s)
    // se já existe saldo da moeda na Binance (Spot + Fundos) para assumir e vender.
    if (!temCripto) {
      const sync = await sincronizarPosicaoExistente(symbol, currentPrice);
      if (sync?.assumiu) {
        temCripto = true;
        priceCompra = sync.precoCompra;
        walletId = sync.walletId;
      }
    } else {
      // Mantém os saldos (Spot + Fundos) atualizados periodicamente no banco.
      await atualizarSaldosPeriodicamente(symbol);
    }

    // 3) Ajuste automático do reversal (se ligado). Só recalcula/avisa;
    //    o valor efetivo já vem no config na próxima leitura.
    if (config.auto_reversal) {
      await avaliarAutoReversal(config, medias);
    }

    // 4) Decide a ação via máquina de estados.
    const estadoBanco = await getMonitorState();
    const decisao = decidirReversao(
      temCripto,
      currentPrice,
      medias,
      reversal,
      { phase: estadoBanco.phase, extremePrice: estadoBanco.extremePrice }
    );

    console.log(
      `📊 ${symbol} atual=${currentPrice} | fase=${decisao.novoEstado.phase} | ${decisao.motivo}`
    );

    // 5) Persiste o novo estado de monitoramento.
    await setMonitorState(estadoBanco.id, {
      phase: decisao.novoEstado.phase,
      extremePrice: decisao.novoEstado.extremePrice,
      lastPrice: currentPrice,
    });

    // 6) Executa a ação, se houver.
    if (decisao.acao === "COMPRAR") {
      await executarCompra(symbol, currentPrice);
    } else if (decisao.acao === "VENDER") {
      await executarVenda(symbol, currentPrice, priceCompra, walletId);
    }
  } catch (error: any) {
    await notificarErroControlado(error);
  } finally {
    processandoTick = false;
  }
}

async function executarCompra(symbol: string, currentPrice: number) {
  // 1) Verifica Spot e, se necessário, resgata USDT da carteira de Fundos (atualizando o banco).
  const resSaldo = await garantirSaldoNoSpot("USDT", MIN_POSICAO_USD, symbol);
  const usdt = resSaldo.disponivelNoSpot;

  if (usdt < MIN_POSICAO_USD) {
    console.log(
      `🟡 Saldo USDT insuficiente para comprar (Spot: ${formatar7Casas(
        usdt
      )} | Fundos: ${formatar7Casas(resSaldo.fundingRestante)}).`
    );
    return;
  }

  // Envia a quantidade respeitando o LOT_SIZE da corretora (Binance)
  const quantidadeAjustada = ajustarQuantidadePorSimbolo(
    usdt / currentPrice,
    symbol
  );
  if (quantidadeAjustada <= 0) {
    console.log("🟡 Quantidade calculada abaixo do lote mínimo da corretora.");
    return;
  }
  const ok = await newOrden(`${quantidadeAjustada}`, "BUY", symbol);
  if (!ok) throw new Error("Falha ao executar ordem de compra");

  // 2) Atualiza os saldos pós-compra no banco SQLite
  const saldosPos = await consultarESalvarSaldos(symbol);
  const qtdComprada =
    saldosPos.cripto.spotFree > 0 ? saldosPos.cripto.spotFree : quantidadeAjustada;
  const qtdFormatada = formatar7Casas(qtdComprada);

  const dataCompra = new Date();
  await POST_DB({
    symbol,
    price: currentPrice,
    quantity: qtdFormatada,
    sellPrice: true,
    usd: usdt,
  });

  await AlertTele(
    formatarNotificacaoCompra({
      symbol,
      quantidade: qtdFormatada,
      valorUsd: usdt,
      precoUnitario: currentPrice,
      data: dataCompra,
    })
  );
}

async function executarVenda(
  symbol: string,
  currentPrice: number,
  priceCompra: number,
  walletId: string
) {
  const moeda = symbol.replace(/USDT$/i, "");
  const minCripto = truncar7Casas(MIN_POSICAO_USD / currentPrice);

  // 1) Verifica Spot e, se necessário, resgata a cripto da carteira de Fundos (atualizando o banco).
  const resSaldo = await garantirSaldoNoSpot(moeda, minCripto, symbol);
  const quantidadeVenda = ajustarQuantidadePorSimbolo(
    resSaldo.disponivelNoSpot,
    symbol
  );

  if (quantidadeVenda <= 0) {
    if (resSaldo.erroResgate || resSaldo.fundingRestante >= minCripto) {
      console.log(
        `🟡 Saldo de ${moeda} permanece em Fundos (${formatar7Casas(
          resSaldo.fundingRestante
        )}) aguardando resgate para Spot.`
      );
      return;
    }
    console.log("🟡 Sem saldo suficiente da cripto para vender. Liberando estado de compra.");
    if (walletId) {
      await UPDATE_DB({ id: walletId, sellPrice: false });
    }
    return;
  }

  const ok = await newOrden(`${quantidadeVenda}`, "SELL", symbol);
  if (!ok) throw new Error("Falha ao executar ordem de venda");

  // 2) Atualiza os saldos pós-venda no banco SQLite
  await consultarESalvarSaldos(symbol);

  const dataVenda = new Date();
  const valorInvestido = quantidadeVenda * priceCompra;
  const valorRecebido = quantidadeVenda * currentPrice;
  const lucroUsd = valorRecebido - valorInvestido;
  const qtdVendaFormatada = formatar7Casas(quantidadeVenda);

  await UPDATE_DB({ id: walletId, sellPrice: false });
  await POST_VENDA({
    symbol,
    lucro: String(lucroUsd),
    valor_recebido: String(valorRecebido),
    valor_investido: String(valorInvestido),
    quantidade: qtdVendaFormatada,
    price_compra: String(priceCompra),
    price_venda: String(currentPrice),
  });

  await AlertTele(
    formatarNotificacaoVenda({
      symbol,
      quantidade: qtdVendaFormatada,
      precoCompra: priceCompra,
      precoVenda: currentPrice,
      valorInvestido,
      valorRecebido,
      lucroUsd,
      data: dataVenda,
    })
  );
}

// Envia o log do erro com data/hora e contexto para o Telegram.
async function notificarErroControlado(error: any) {
  await notificarErroTelegram("Controlador de Trade", error);
}
