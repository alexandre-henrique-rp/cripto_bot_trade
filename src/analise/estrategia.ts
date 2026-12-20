import type { Phase } from "../database/monitorState.ts";
import type { Medias } from "./medias.ts";

// Margem mínima de 0,3% acima do preço pago para cobrir taxas da Binance (0,1% compra + 0,1% venda)
// e garantir que o bot não realize venda no prejuízo.
export const FATOR_MIN_LUCRO_VENDA = 1.003;

export interface EstadoReversao {
  phase: Phase;
  extremePrice: number | null;
}

export interface DecisaoReversao {
  acao: "COMPRAR" | "VENDER" | "NENHUMA";
  novoEstado: EstadoReversao;
  motivo: string;
}

/**
 * Núcleo da estratégia de reversão (função pura, testável).
 *
 * Recebe: se possuímos a cripto (temCripto), o preço atual do WebSocket,
 * as médias calculadas, o percentual de reversão, o estado atual da
 * máquina e (opcionalmente) o preço médio pago na compra.
 * Retorna a ação e o próximo estado.
 *
 * COMPRA (não temos cripto):
 *   - IDLE -> MONITOR_BUY quando o preço <= mediaMinima (entrou na zona de compra).
 *   - Em MONITOR_BUY, guarda o menor preço visto (fundo). Compra quando o preço
 *     sobe reversalPercent% ACIMA do fundo (respeitando teto seguro abaixo da média geral)
 *     => confirmação de que já está subindo (evita comprar em queda contínua / "faca caindo").
 *
 * VENDA (temos cripto):
 *   - Exige `precoCompra` válido (> 0). Sem custo conhecido, NUNCA vende: sem saber
 *     o preço pago, qualquer venda pode ser prejuízo real. Use /assumir <preco_compra>.
 *   - Protege contra venda no prejuízo: exige precoAtual >= precoCompra * 1.003.
 *   - IDLE -> MONITOR_SELL quando o preço >= mediaVenda (entrou na zona de venda),
 *     ou vende imediatamente se atingir a máxima histórica (maxAlta > mediaGeral).
 *   - Em MONITOR_SELL, guarda o maior preço visto (topo). Vende quando o preço
 *     cai reversalPercent% ABAIXO do topo (respeitando piso seguro acima da média geral),
 *     OU quando toca a maxAlta.
 */
export function decidirReversao(
  temCripto: boolean,
  precoAtual: number,
  medias: Medias,
  reversalPercent: number,
  estado: EstadoReversao,
  precoCompra?: number
): DecisaoReversao {
  const fator = reversalPercent / 100;

  if (
    medias.maxAlta <= medias.minMax ||
    medias.mediaGeral <= medias.mediaMinima
  ) {
    return {
      acao: "NENHUMA",
      novoEstado: { phase: "IDLE", extremePrice: null },
      motivo: `Histórico ainda sem variação suficiente para operar (preço atual: $${precoAtual.toFixed(
        2
      )}).`,
    };
  }

  // ---------------- Fluxo de COMPRA ----------------
  if (!temCripto) {
    // Se estávamos monitorando venda mas não temos cripto, reseta fase e extremo anterior.
    const veioDeVenda = estado.phase === "MONITOR_SELL";
    const phase: Phase = veioDeVenda ? "IDLE" : estado.phase;
    const extreme = veioDeVenda ? null : estado.extremePrice;

    if (phase === "IDLE") {
      if (precoAtual <= medias.mediaMinima) {
        return {
          acao: "NENHUMA",
          novoEstado: { phase: "MONITOR_BUY", extremePrice: precoAtual },
          motivo: `Entrou na zona de compra ($${precoAtual.toFixed(
            2
          )} <= média mínima $${medias.mediaMinima.toFixed(
            2
          )}). Monitorando fundo para confirmar reversão.`,
        };
      }
      return {
        acao: "NENHUMA",
        novoEstado: { phase: "IDLE", extremePrice: null },
        motivo: `Aguardando preço cair até $${medias.mediaMinima.toFixed(
          2
        )} para iniciar monitoramento de compra (atual: $${precoAtual.toFixed(
          2
        )}).`,
      };
    }

    // MONITOR_BUY
    // TRAVA DE SEGURANÇA 1: Se o preço atual subiu além da média geral,
    // a oportunidade de comprar na baixa passou! Aborta o monitoramento para não comprar no topo.
    if (precoAtual > medias.mediaGeral) {
      return {
        acao: "NENHUMA",
        novoEstado: { phase: "IDLE", extremePrice: null },
        motivo: `Preço atual ($${precoAtual.toFixed(
          2
        )}) subiu além da média geral ($${medias.mediaGeral.toFixed(
          2
        )}). Oportunidade de baixa expirou. Aguardando novo recuo até $${medias.mediaMinima.toFixed(
          2
        )}.`,
      };
    }

    const fundo = Math.min(extreme ?? precoAtual, precoAtual);
    // TRAVA DE SEGURANÇA 2: O gatilho de compra nunca pode ultrapassar a média geral,
    // mas deixa uma margem útil (80% da distância até a média geral) para o tick conseguir disparar antes de abortar.
    const tetoSeguroCompra =
      fundo < medias.mediaGeral
        ? fundo + (medias.mediaGeral - fundo) * 0.8
        : medias.mediaGeral;
    const gatilhoSubida = Math.min(fundo * (1 + fator), tetoSeguroCompra);

    if (precoAtual >= gatilhoSubida) {
      return {
        acao: "COMPRAR",
        novoEstado: { phase: "IDLE", extremePrice: null },
        motivo: `Reversão de alta na baixa confirmada: subiu do fundo $${fundo.toFixed(
          2
        )} até $${precoAtual.toFixed(2)} (gatilho $${gatilhoSubida.toFixed(
          2
        )}, abaixo da média geral $${medias.mediaGeral.toFixed(2)}).`,
      };
    }

    return {
      acao: "NENHUMA",
      novoEstado: { phase: "MONITOR_BUY", extremePrice: fundo },
      motivo: `Monitorando fundo em $${fundo.toFixed(
        2
      )}. Compra se subir até $${gatilhoSubida.toFixed(
        2
      )} (teto máx: média geral $${medias.mediaGeral.toFixed(2)}).`,
    };
  }

  // ---------------- Fluxo de VENDA ----------------
  // Se estávamos monitorando compra mas já temos cripto, reseta fase e extremo anterior.
  const veioDeCompra = estado.phase === "MONITOR_BUY";
  const phase: Phase = veioDeCompra ? "IDLE" : estado.phase;
  const extreme = veioDeCompra ? null : estado.extremePrice;

  // Custo de compra desconhecido: sem saber o preço pago, qualquer venda pode ser
  // prejuízo real. Bloqueia até o usuário informar via /assumir <preco_compra>.
  const custoCompra =
    typeof precoCompra === "number" &&
    Number.isFinite(precoCompra) &&
    precoCompra > 0
      ? precoCompra
      : null;

  if (custoCompra === null) {
    return {
      acao: "NENHUMA",
      novoEstado: { phase: "IDLE", extremePrice: null },
      motivo:
        "Custo de compra desconhecido para esta posição. Use /assumir <preco_compra> no Telegram para informar o preço pago antes de vender.",
    };
  }

  // Proteção contra venda no prejuízo: nunca vende abaixo do preço pago + taxas (0,3%).
  const precoMinimoVenda = custoCompra * FATOR_MIN_LUCRO_VENDA;
  if (precoAtual < precoMinimoVenda) {
    return {
      acao: "NENHUMA",
      novoEstado: { phase: "IDLE", extremePrice: null },
      motivo: `Segurando posição: preço atual ($${precoAtual.toFixed(
        2
      )}) ainda está abaixo do mínimo sem prejuízo ($${precoMinimoVenda.toFixed(
        2
      )}, compra $${custoCompra.toFixed(2)} + taxas).`,
    };
  }

  if (phase === "IDLE") {
    if (precoAtual >= medias.maxAlta && medias.maxAlta > medias.mediaGeral) {
      return {
        acao: "VENDER",
        novoEstado: { phase: "IDLE", extremePrice: null },
        motivo: `Atingiu a máxima da janela ($${medias.maxAlta.toFixed(
          2
        )}). Vendendo no topo.`,
      };
    }

    if (precoAtual >= medias.mediaVenda) {
      return {
        acao: "NENHUMA",
        novoEstado: { phase: "MONITOR_SELL", extremePrice: precoAtual },
        motivo: `Entrou na zona de venda ($${precoAtual.toFixed(
          2
        )} >= média de venda $${medias.mediaVenda.toFixed(
          2
        )}). Monitorando topo para realizar lucro.`,
      };
    }
    return {
      acao: "NENHUMA",
      novoEstado: { phase: "IDLE", extremePrice: null },
      motivo: `Aguardando preço subir até $${medias.mediaVenda.toFixed(
        2
      )} para iniciar monitoramento de venda (atual: $${precoAtual.toFixed(
        2
      )}).`,
    };
  }

  // MONITOR_SELL
  // TRAVA DE SEGURANÇA 3: Se o preço despencar abaixo da média geral sem acionar topo,
  // cancela o monitoramento de topo para não vender com prejuízo/abaixo da média geral.
  if (precoAtual < medias.mediaGeral) {
    return {
      acao: "NENHUMA",
      novoEstado: { phase: "IDLE", extremePrice: null },
      motivo: `Preço atual ($${precoAtual.toFixed(
        2
      )}) caiu abaixo da média geral ($${medias.mediaGeral.toFixed(
        2
      )}) sem realizar no topo. Aguardando nova alta até $${medias.mediaVenda.toFixed(
        2
      )}.`,
    };
  }

  const topo = Math.max(extreme ?? precoAtual, precoAtual);
  // O gatilho de venda garante realização na alta (acima da média geral, com margem útil de 20% acima da média geral).
  const pisoSeguroVenda =
    topo > medias.mediaGeral
      ? medias.mediaGeral + (topo - medias.mediaGeral) * 0.2
      : medias.mediaGeral;
  const gatilhoQueda = Math.max(topo * (1 - fator), pisoSeguroVenda);

  if (precoAtual <= gatilhoQueda) {
    return {
      acao: "VENDER",
      novoEstado: { phase: "IDLE", extremePrice: null },
      motivo: `Reversão de queda no topo confirmada: recuou do topo $${topo.toFixed(
        2
      )} para $${precoAtual.toFixed(2)} (gatilho $${gatilhoQueda.toFixed(2)}).`,
    };
  }

  if (precoAtual >= medias.maxAlta) {
    return {
      acao: "VENDER",
      novoEstado: { phase: "IDLE", extremePrice: null },
      motivo: `Atingiu a máxima da janela ($${medias.maxAlta.toFixed(
        2
      )}). Vendendo no topo.`,
    };
  }

  return {
    acao: "NENHUMA",
    novoEstado: { phase: "MONITOR_SELL", extremePrice: topo },
    motivo: `Monitorando topo em $${topo.toFixed(
      2
    )}. Vende se recuar até $${gatilhoQueda.toFixed(
      2
    )} ou atingir a máxima $${medias.maxAlta.toFixed(2)}.`,
  };
}
