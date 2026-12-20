import GET_CONFIG, { UPDATE_CONFIG } from "../../src/database/config.ts";
import {
  verificarProntidao,
  textoProntidao,
} from "../../src/config/credentials.ts";
import getCurrentPrice from "../../src/bank/currentPrice.ts";
import {
  sincronizarPosicaoExistente,
  validarPrecoManual,
  PRECO_MANUAL_MIN_FATOR,
  PRECO_MANUAL_MAX_FATOR,
} from "../../src/bank/syncPosition.ts";
import formatarMoeda from "../../src/lib/format_moeda.ts";

/**
 * Janela de validade da confirmação de preço manual em /assumir.
 */
export const JANELA_CONFIRMACAO_MS = 60 * 1000;

interface ConfirmacaoPendente {
  preco: number;
  expiraEm: number;
}

let confirmacaoPendente: ConfirmacaoPendente | null = null;

/**
 * /verificar — mostra o estado das credenciais e se a operação está ligada.
 */
export async function verificar(): Promise<string> {
  const config = await GET_CONFIG();
  return `🔎 VERIFICAÇÃO DO BOT\n\n${textoProntidao(config)}`;
}

/**
 * /iniciar — liga a operação, mas só se as credenciais estiverem completas.
 */
export async function iniciar(): Promise<string> {
  const config = await GET_CONFIG();
  const p = verificarProntidao(config);
  if (!p.pronto) {
    return (
      `⚠️ Não é possível iniciar: faltam credenciais.\n\n` +
      p.faltando.map((f) => `• ${f}`).join("\n") +
      `\n\nConfigure o que falta e rode /iniciar novamente.`
    );
  }
  await UPDATE_CONFIG({ enabled: true });
  return "🟢 Bot LIGADO. A partir de agora ele pode comprar e vender conforme a estratégia.";
}

/**
 * /parar — desliga a operação (para de comprar/vender). A coleta de preços
 * e os comandos continuam funcionando.
 */
export async function parar(): Promise<string> {
  await UPDATE_CONFIG({ enabled: false });
  return "⏸️ Bot DESLIGADO. Ele para de comprar/vender, mas continua coletando preços. Use /iniciar para religar.";
}

/**
 * /assumir [preco] — força a sincronização imediata do saldo da moeda (ex: SOL)
 * que já está na Binance Spot para o bot monitorar a VENDA.
 *
 * Sem preço: o bot calcula o custo médio real pelo histórico de trades da Binance.
 * Com preço: exige confirmação em dois passos (ver `solicitarAssumir`).
 */
export async function assumirPosicao(precoManual?: number): Promise<string> {
  try {
    const config = await GET_CONFIG();
    const symbol = config.symbol || process.env.SYMBOL || "SOLUSDT";
    const precoAtual = await getCurrentPrice(symbol, 1);
    const res = await sincronizarPosicaoExistente(
      symbol,
      precoAtual,
      true,
      precoManual
    );

    if (!res || (!res.assumiu && !res.jaEstavaPosicionada)) {
      const moeda = symbol.replace("USDT", "");
      if (res?.ehPoeira && res.quantidade > 0) {
        return `ℹ️ Apenas poeira de ${moeda} encontrada (${res.quantidade} ${moeda} nas carteiras Spot, Earn e Fundos — abaixo do mínimo de US$ 5 para operar).`;
      }
      return `ℹ️ Nenhum saldo suficiente de ${moeda} encontrado nas carteiras Spot, Simple Earn ou Fundos da Binance (mínimo US$ 5).`;
    }

    const avisoJaAberta = res.jaEstavaPosicionada
      ? `\nℹ️ Posição já estava aberta no banco (preço preservado).`
      : "";

    if (res.custoDesconhecido) {
      return (
        `⚠️ Posição assumida, mas com custo de compra DESCONHECIDO.\n` +
        `• Par: ${symbol}\n` +
        `• Quantidade: ${res.quantidade}\n` +
        `• Motivo: ${res.motivoCusto || "não foi possível determinar"}\n\n` +
        `O bot NÃO vai vender esta posição até você informar o preço pago.\n` +
        `Use /assumir <preco_compra> (entre ${
          PRECO_MANUAL_MIN_FATOR * 100
        }% e ${PRECO_MANUAL_MAX_FATOR * 100}% do preço atual).`
      );
    }

    return (
      `✅ Posição assumida com sucesso!\n` +
      `• Par: ${symbol}\n` +
      `• Quantidade: ${res.quantidade}\n` +
      `• Preço base de compra: ${formatarMoeda(res.precoCompra)}\n` +
      `• Status: monitorando momento de VENDA.${avisoJaAberta}`
    );
  } catch (error: any) {
    return `❌ Erro ao assumir posição da Binance: ${
      error?.message || String(error)
    }`;
  }
}

/**
 * /assumir <preco> — valida o preço informado contra o mercado atual e registra
 * uma confirmação pendente. Nada é gravado no banco até /assumir_confirmar.
 */
export async function solicitarAssumir(precoManual: number): Promise<string> {
  try {
    const config = await GET_CONFIG();
    const symbol = config.symbol || process.env.SYMBOL || "SOLUSDT";
    const precoAtual = await getCurrentPrice(symbol, 1);

    if (!validarPrecoManual(precoManual, precoAtual)) {
      return (
        `❌ Preço ${formatarMoeda(
          precoManual
        )} fora da faixa aceita (entre ${
          PRECO_MANUAL_MIN_FATOR * 100
        }% e ${PRECO_MANUAL_MAX_FATOR * 100}% do preço atual ${formatarMoeda(
          precoAtual
        )}).\n` +
        `Use /assumir sem preço para o bot calcular o custo pelo histórico de trades da Binance.`
      );
    }

    confirmacaoPendente = {
      preco: precoManual,
      expiraEm: Date.now() + JANELA_CONFIRMACAO_MS,
    };

    return (
      `⚠️ CONFIRMAR PREÇO DE COMPRA\n\n` +
      `• Par: ${symbol}\n` +
      `• Preço informado: ${formatarMoeda(precoManual)}\n` +
      `• Preço atual de mercado: ${formatarMoeda(precoAtual)}\n\n` +
      `O bot só vende acima desse preço + 0,3% de taxas. Se o valor estiver errado, a venda pode sair no prejuízo.\n\n` +
      `Para confirmar, envie em até ${
        JANELA_CONFIRMACAO_MS / 1000
      } segundos:\n` +
      `/assumir_confirmar ${precoManual}`
    );
  } catch (error: any) {
    return `❌ Erro ao validar o preço informado: ${
      error?.message || String(error)
    }`;
  }
}

/**
 * /assumir_confirmar <preco> — consome a confirmação pendente e grava o preço.
 */
export async function confirmarAssumir(precoManual: number): Promise<string> {
  const pendente = confirmacaoPendente;
  confirmacaoPendente = null;

  const expirou = !pendente || Date.now() > pendente.expiraEm;
  const precoDiferente =
    !pendente || Math.abs(pendente.preco - precoManual) > 1e-9;

  if (expirou || precoDiferente) {
    return (
      `❌ Nenhuma confirmação pendente para ${formatarMoeda(
        precoManual
      )} (ou ela expirou).\n` +
      `Envie /assumir <preco_compra> novamente para gerar uma nova confirmação.`
    );
  }

  return assumirPosicao(precoManual);
}
