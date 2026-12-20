import { executarOrdemMercado } from "./bank/order.ts";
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
import GET_CONFIG from "./database/config.ts";
import { mediasEstaoProntas, obterMedias } from "./analise/medias.ts";
import { decidirReversao, type DecisaoReversao } from "./analise/estrategia.ts";
import {
  getMonitorState,
  setMonitorState,
  type MonitorState,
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

// Log de monitoramento: imprime imediatamente se mudar fase/ação, ou 1x/minuto no mesmo estado.
let ultimaChaveStatus = "";
let ultimoLogStatusMs = 0;
function logStatusTick(
  symbol: string,
  currentPrice: number,
  decisao: DecisaoReversao
) {
  const chave = `${symbol}:${decisao.novoEstado.phase}:${decisao.acao}`;
  const agora = Date.now();
  if (
    decisao.acao !== "NENHUMA" ||
    chave !== ultimaChaveStatus ||
    agora - ultimoLogStatusMs >= 60 * 1000
  ) {
    ultimaChaveStatus = chave;
    ultimoLogStatusMs = agora;
    console.log(
      `📊 ${symbol} atual=$${currentPrice.toFixed(2)} | fase=${
        decisao.novoEstado.phase
      } | ${decisao.motivo}`
    );
  }
}

// Mutex em memória para impedir que dois ticks simultâneos do WebSocket
// disparem ordens de compra/venda duplicadas antes do banco atualizar.
let processandoTick = false;

// Cooldown entre tentativas de ordem após falha (15s) para evitar spam na API.
const COOLDOWN_RETRY_ORDEM_MS = 15 * 1000;
let ultimaTentativaFalhaMs = 0;

export interface ResultadoExecucaoCompra {
  executada: boolean;
}

export interface ResultadoExecucaoVenda {
  executada: boolean;
  liberouPosicao: boolean;
}

export interface ProcessarDecisaoDeps {
  executarCompraFn?: () => Promise<ResultadoExecucaoCompra>;
  executarVendaFn?: () => Promise<ResultadoExecucaoVenda>;
  salvarEstadoFn?: typeof setMonitorState;
  agoraMs?: () => number;
  ultimoErroMs?: number;
  cooldownMs?: number;
}

/**
 * Aplica a decisão da estratégia e só avança o monitorState para IDLE
 * quando a ordem (compra/venda) realmente concluir — preservando o topo/fundo
 * em memória/banco caso ocorra uma falha transitória.
 */
export async function processarDecisaoEExecutar(
  decisao: DecisaoReversao,
  estadoBanco: MonitorState,
  currentPrice: number,
  deps: ProcessarDecisaoDeps = {}
): Promise<{
  estadoSalvo: {
    phase: MonitorState["phase"];
    extremePrice: number | null;
    lastPrice: number;
  };
  novoUltimoErroMs: number;
  pulouPorCooldown: boolean;
}> {
  const salvarEstado = deps.salvarEstadoFn ?? setMonitorState;
  const agora = (deps.agoraMs ?? Date.now)();
  const cooldownMs = deps.cooldownMs ?? COOLDOWN_RETRY_ORDEM_MS;
  let ultimoErroMs = deps.ultimoErroMs ?? ultimaTentativaFalhaMs;

  if (decisao.acao === "NENHUMA") {
    const estadoSalvo = {
      phase: decisao.novoEstado.phase,
      extremePrice: decisao.novoEstado.extremePrice,
      lastPrice: currentPrice,
    };
    await salvarEstado(estadoBanco.id, estadoSalvo);
    return { estadoSalvo, novoUltimoErroMs: ultimoErroMs, pulouPorCooldown: false };
  }

  // Evita bombardear a Binance a cada tick caso uma tentativa recente tenha falhado.
  if (ultimoErroMs > 0 && agora - ultimoErroMs < cooldownMs) {
    const estadoPreservado = {
      phase: estadoBanco.phase,
      extremePrice: estadoBanco.extremePrice,
      lastPrice: currentPrice,
    };
    await salvarEstado(estadoBanco.id, estadoPreservado);
    return {
      estadoSalvo: estadoPreservado,
      novoUltimoErroMs: ultimoErroMs,
      pulouPorCooldown: true,
    };
  }

  if (decisao.acao === "COMPRAR") {
    const res = deps.executarCompraFn
      ? await deps.executarCompraFn()
      : { executada: false };

    if (res.executada) {
      const estadoFinal = {
        phase: decisao.novoEstado.phase,
        extremePrice: decisao.novoEstado.extremePrice,
        lastPrice: currentPrice,
      };
      await salvarEstado(estadoBanco.id, estadoFinal);
      return { estadoSalvo: estadoFinal, novoUltimoErroMs: 0, pulouPorCooldown: false };
    }

    const estadoPreservado = {
      phase: estadoBanco.phase,
      extremePrice: estadoBanco.extremePrice,
      lastPrice: currentPrice,
    };
    await salvarEstado(estadoBanco.id, estadoPreservado);
    return {
      estadoSalvo: estadoPreservado,
      novoUltimoErroMs: agora,
      pulouPorCooldown: false,
    };
  }

  // VENDER
  const res = deps.executarVendaFn
    ? await deps.executarVendaFn()
    : { executada: false, liberouPosicao: false };

  if (res.executada || res.liberouPosicao) {
    const estadoFinal = {
      phase: decisao.novoEstado.phase,
      extremePrice: decisao.novoEstado.extremePrice,
      lastPrice: currentPrice,
    };
    await salvarEstado(estadoBanco.id, estadoFinal);
    return { estadoSalvo: estadoFinal, novoUltimoErroMs: 0, pulouPorCooldown: false };
  }

  const estadoPreservado = {
    phase: estadoBanco.phase,
    extremePrice: estadoBanco.extremePrice,
    lastPrice: currentPrice,
  };
  await salvarEstado(estadoBanco.id, estadoPreservado);
  return {
    estadoSalvo: estadoPreservado,
    novoUltimoErroMs: agora,
    pulouPorCooldown: false,
  };
}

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

    // 1) Carrega as médias da janela de análise (24h -> até 5 dias) e garante histórico mínimo.
    const medias = await obterMedias(symbol, config.analysis_window_days || 1);
    const prontidaoMedias = mediasEstaoProntas(medias);
    if (!prontidaoMedias.prontas || !medias) {
      logEspera(`⏳ [CoinMarketCap] ${prontidaoMedias.motivo}`);
      return;
    }

    // 2) Descobre se já temos a cripto comprada (estado da carteira) e mantém
    //    sincronização bidirecional (Spot + Earn + Fundos) a cada 60s.
    const walletDb = await GET_DB(symbol);
    const mesmaMoeda =
      !walletDb?.symbol ||
      walletDb.symbol.toUpperCase() === symbol.toUpperCase();
    // Posição em aberto conta mesmo com custo desconhecido (price = 0): nesse caso a
    // estratégia bloqueia a venda até /assumir, mas o bot não pode comprar de novo por cima.
    let temCripto = walletDb?.sellPrice === true && mesmaMoeda;
    let priceCompra = walletDb?.price ?? 0;
    let walletId = walletDb?.id || "";

    const sync = await sincronizarPosicaoExistente(symbol, currentPrice);
    if (sync?.assumiu) {
      temCripto = true;
      priceCompra = sync.precoCompra;
      walletId = sync.walletId;
    } else if (sync?.posicaoLiberada) {
      temCripto = false;
      priceCompra = 0;
      walletId = "";
    }

    // 3) Ajuste automático do reversal (se ligado). Só recalcula/avisa;
    //    o valor efetivo já vem no config na próxima leitura.
    if (config.auto_reversal) {
      await avaliarAutoReversal(config, medias);
    }

    // 4) Decide a ação via máquina de estados (com proteção contra venda no prejuízo).
    const estadoBanco = await getMonitorState();
    const decisao = decidirReversao(
      temCripto,
      currentPrice,
      medias,
      reversal,
      { phase: estadoBanco.phase, extremePrice: estadoBanco.extremePrice },
      priceCompra
    );

    logStatusTick(symbol, currentPrice, decisao);

    // 5 e 6) Executa a ação (se houver) e persiste o estado apenas após confirmar sucesso.
    const resultado = await processarDecisaoEExecutar(
      decisao,
      estadoBanco,
      currentPrice,
      {
        ultimoErroMs: ultimaTentativaFalhaMs,
        executarCompraFn: () => executarCompra(symbol, currentPrice),
        executarVendaFn: () =>
          executarVenda(symbol, currentPrice, priceCompra, walletId),
      }
    );
    ultimaTentativaFalhaMs = resultado.novoUltimoErroMs;
  } catch (error: any) {
    await notificarErroControlado(error);
  } finally {
    processandoTick = false;
  }
}

export async function executarCompra(
  symbol: string,
  currentPrice: number
): Promise<ResultadoExecucaoCompra> {
  // 1) Verifica Spot e, se necessário, resgata USDT do Simple Earn e/ou Fundos (atualizando o banco).
  const resSaldo = await garantirSaldoNoSpot("USDT", MIN_POSICAO_USD, symbol, {
    consolidarTudo: true,
  });
  const usdt = resSaldo.disponivelNoSpot;
  const usdtParaGastar = ajustarQuantidade(usdt, 2);

  if (usdtParaGastar < MIN_POSICAO_USD) {
    logEspera(
      `🟡 Saldo USDT insuficiente para comprar (Spot: ${formatar7Casas(
        usdt
      )} | Earn: ${formatar7Casas(resSaldo.earnRestante)} | Fundos: ${formatar7Casas(
        resSaldo.fundingRestante
      )}).`
    );
    return { executada: false };
  }

  // Usa quoteOrderQty (valor em USDT truncado a 2 casas) para evitar erro -2010 por slippage.
  const ordem = await executarOrdemMercado({
    symbol,
    side: "BUY",
    quoteOrderQty: usdtParaGastar.toFixed(2),
  });
  if (!ordem.ok) {
    return { executada: false };
  }

  // 2) Atualiza os saldos pós-compra no banco SQLite
  const saldosPos = await consultarESalvarSaldos(symbol);
  const qtdComprada =
    ordem.executedQty > 0
      ? ordem.executedQty
      : saldosPos.cripto.spotFree > 0
      ? saldosPos.cripto.spotFree
      : ajustarQuantidadePorSimbolo(usdtParaGastar / currentPrice, symbol);
  const precoReal = ordem.avgPrice > 0 ? ordem.avgPrice : currentPrice;
  const valorGastoReal =
    ordem.cummulativeQuoteQty > 0 ? ordem.cummulativeQuoteQty : usdtParaGastar;
  const qtdFormatada = formatar7Casas(qtdComprada);

  const dataCompra = new Date();
  await POST_DB({
    symbol,
    price: precoReal,
    quantity: qtdFormatada,
    sellPrice: true,
    usd: Number(valorGastoReal.toFixed(2)),
  });

  await AlertTele(
    formatarNotificacaoCompra({
      symbol,
      quantidade: qtdFormatada,
      valorUsd: valorGastoReal,
      precoUnitario: precoReal,
      data: dataCompra,
    })
  );

  return { executada: true };
}

export async function executarVenda(
  symbol: string,
  currentPrice: number,
  priceCompra: number,
  walletId: string
): Promise<ResultadoExecucaoVenda> {
  // Nunca vende sem saber o custo: a venda poderia ser prejuízo real e ainda
  // seria reportada como lucro. A estratégia já bloqueia antes; esta é a guarda final.
  if (!Number.isFinite(priceCompra) || priceCompra <= 0) {
    console.warn(
      "⛔ Venda bloqueada: custo de compra desconhecido. Use /assumir <preco_compra> no Telegram."
    );
    return { executada: false, liberouPosicao: false };
  }

  const moeda = symbol.replace(/USDT$/i, "");
  const minCripto = truncar7Casas(MIN_POSICAO_USD / currentPrice);

  // 1) Verifica Spot e, se necessário, resgata a cripto do Simple Earn e/ou Fundos (atualizando o banco).
  const resSaldo = await garantirSaldoNoSpot(moeda, minCripto, symbol, {
    consolidarTudo: true,
  });
  const quantidadeVenda = ajustarQuantidadePorSimbolo(
    resSaldo.disponivelNoSpot,
    symbol
  );
  const valorVendaEstimadoUsd = quantidadeVenda * currentPrice;

  if (quantidadeVenda <= 0 || valorVendaEstimadoUsd < MIN_POSICAO_USD) {
    const restanteForaSpot = truncar7Casas(
      resSaldo.fundingRestante + resSaldo.earnRestante
    );
    const totalComForaSpotUsd =
      (resSaldo.disponivelNoSpot + restanteForaSpot) * currentPrice;

    if (resSaldo.erroResgate || totalComForaSpotUsd >= MIN_POSICAO_USD) {
      console.log(
        `🟡 Saldo de ${moeda} permanece fora do Spot (Earn: ${formatar7Casas(
          resSaldo.earnRestante
        )} | Fundos: ${formatar7Casas(
          resSaldo.fundingRestante
        )}) aguardando resgate para Spot.`
      );
      return { executada: false, liberouPosicao: false };
    }

    console.log(
      `🟡 Apenas poeira de ${moeda} (${formatar7Casas(
        resSaldo.disponivelNoSpot + restanteForaSpot
      )} ≈ ${formatarMoeda(totalComForaSpotUsd)}, abaixo de ${formatarMoeda(
        MIN_POSICAO_USD
      )}). Liberando estado de compra.`
    );
    if (walletId) {
      await UPDATE_DB({ id: walletId, sellPrice: false });
    }
    return { executada: false, liberouPosicao: true };
  }

  const ordem = await executarOrdemMercado({
    symbol,
    side: "SELL",
    quantity: `${quantidadeVenda}`,
  });
  if (!ordem.ok) {
    return { executada: false, liberouPosicao: false };
  }

  // 2) Atualiza os saldos pós-venda no banco SQLite
  await consultarESalvarSaldos(symbol);

  const dataVenda = new Date();
  const qtdVendidaReal =
    ordem.executedQty > 0 ? ordem.executedQty : quantidadeVenda;
  const precoVendaReal = ordem.avgPrice > 0 ? ordem.avgPrice : currentPrice;
  const valorRecebido =
    ordem.cummulativeQuoteQty > 0
      ? ordem.cummulativeQuoteQty
      : qtdVendidaReal * precoVendaReal;
  const valorInvestido = qtdVendidaReal * priceCompra;
  const lucroUsd = valorRecebido - valorInvestido;
  const qtdVendaFormatada = formatar7Casas(qtdVendidaReal);

  if (walletId) {
    await UPDATE_DB({ id: walletId, sellPrice: false });
  }
  await POST_VENDA({
    symbol,
    lucro: String(lucroUsd),
    valor_recebido: String(valorRecebido),
    valor_investido: String(valorInvestido),
    quantidade: qtdVendaFormatada,
    price_compra: String(priceCompra),
    price_venda: String(precoVendaReal),
  });

  await AlertTele(
    formatarNotificacaoVenda({
      symbol,
      quantidade: qtdVendaFormatada,
      precoCompra: priceCompra,
      precoVenda: precoVendaReal,
      valorInvestido,
      valorRecebido,
      lucroUsd,
      data: dataVenda,
    })
  );

  return { executada: true, liberouPosicao: true };
}

// Envia o log do erro com data/hora e contexto para o Telegram.
async function notificarErroControlado(error: any) {
  await notificarErroTelegram("Controlador de Trade", error);
}
