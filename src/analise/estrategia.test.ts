import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { decidirReversao, type EstadoReversao } from "./estrategia.ts";
import type { Medias } from "./medias.ts";

describe("Estratégia de Reversão e Travas de Segurança (Comprar na Baixa, Vender na Alta)", () => {
  const mediasExemplo: Medias = {
    amostras: 100,
    janelaDias: 1,
    precoAtual: 82.5,
    mediaGeral: 82.5,
    mediaMinima: 82.0, // Zona de desconto
    mediaVenda: 83.0,  // Zona de valorização
    maxAlta: 83.5,
    minMax: 81.5,
  };

  it("deve abortar MONITOR_BUY e retornar para IDLE se o preço subir acima da média geral", () => {
    const estadoAnterior: EstadoReversao = {
      phase: "MONITOR_BUY",
      extremePrice: 81.8,
    };

    // Preço atual subiu para 83.20 (acima da média geral 82.50)
    const decisao = decidirReversao(
      false, // sem cripto
      83.2,
      mediasExemplo,
      5, // 5% de reversão
      estadoAnterior
    );

    assert.equal(decisao.acao, "NENHUMA");
    assert.equal(decisao.novoEstado.phase, "IDLE");
    assert.equal(decisao.novoEstado.extremePrice, null);
    assert.ok(
      decisao.motivo.includes("subiu além da média geral"),
      "Deve explicar que abortou porque o preço subiu além da média geral"
    );
  });

  it("deve travar o gatilho de compra na média geral para nunca comprar acima do preço médio", () => {
    const estadoAnterior: EstadoReversao = {
      phase: "MONITOR_BUY",
      extremePrice: 81.9,
    };

    // Fundo = 81.90. Com 5%, 81.90 * 1.05 = 85.99 (acima da média geral 82.50).
    // O teto deve travar em 82.50.
    const decisao = decidirReversao(
      false,
      82.1,
      mediasExemplo,
      5,
      estadoAnterior
    );

    assert.equal(decisao.acao, "NENHUMA");
    assert.equal(decisao.novoEstado.phase, "MONITOR_BUY");
    assert.ok(
      decisao.motivo.includes("82.50"),
      "Gatilho deve respeitar o teto da média geral"
    );
  });

  it("deve executar COMPRA quando a reversão ocorrer dentro da zona de desconto", () => {
    const estadoAnterior: EstadoReversao = {
      phase: "MONITOR_BUY",
      extremePrice: 81.6,
    };

    // Fundo = 81.60. Com 0.5% de reversão: 81.60 * 1.005 = 82.008 (ainda <= mediaMinima/mediaGeral).
    // Preço atual subiu para 82.01 confirmando a alta na baixa.
    const decisao = decidirReversao(
      false,
      82.02,
      mediasExemplo,
      0.5,
      estadoAnterior
    );

    assert.equal(decisao.acao, "COMPRAR");
    assert.equal(decisao.novoEstado.phase, "IDLE");
    assert.ok(decisao.motivo.includes("Reversão de alta"));
  });

  it("deve entrar em MONITOR_BUY quando o preço cair para a zona de desconto (<= mediaMinima)", () => {
    const estadoAnterior: EstadoReversao = {
      phase: "IDLE",
      extremePrice: null,
    };

    const decisao = decidirReversao(
      false,
      81.9, // abaixo de mediaMinima (82.0)
      mediasExemplo,
      2,
      estadoAnterior
    );

    assert.equal(decisao.acao, "NENHUMA");
    assert.equal(decisao.novoEstado.phase, "MONITOR_BUY");
    assert.equal(decisao.novoEstado.extremePrice, 81.9);
  });

  it("deve abortar MONITOR_SELL para IDLE se o preço cair abaixo da média geral", () => {
    const estadoAnterior: EstadoReversao = {
      phase: "MONITOR_SELL",
      extremePrice: 83.2,
    };

    // Preço despencou para 82.3 (abaixo da média geral 82.50)
    const decisao = decidirReversao(
      true, // tem cripto
      82.3,
      mediasExemplo,
      3,
      estadoAnterior,
      80.0 // preço pago
    );

    assert.equal(decisao.acao, "NENHUMA");
    assert.equal(decisao.novoEstado.phase, "IDLE");
    assert.ok(decisao.motivo.includes("caiu abaixo da média geral"));
  });

  it("deve executar VENDA imediata ao atingir a máxima histórica da janela", () => {
    const estadoAnterior: EstadoReversao = {
      phase: "MONITOR_SELL",
      extremePrice: 83.4,
    };

    const decisao = decidirReversao(
      true,
      83.55, // >= maxAlta (83.5)
      mediasExemplo,
      3,
      estadoAnterior,
      80.0
    );

    assert.equal(decisao.acao, "VENDER");
    assert.ok(decisao.motivo.includes("Atingiu a máxima"));
  });

  it("deve conseguir disparar COMPRA mesmo com reversalPercent alto (5%) em banda estreita sem travar na média geral", () => {
    const estadoAnterior: EstadoReversao = {
      phase: "MONITOR_BUY",
      extremePrice: 82.0,
    };

    // Fundo = 82.0, mediaGeral = 82.5. tetoSeguroCompra = 82.0 + (82.5 - 82.0) * 0.8 = 82.40.
    // Com reversal = 5% (86.10), o gatilho fica em 82.40 (abaixo de 82.50), disparando em 82.42!
    const decisao = decidirReversao(
      false,
      82.42,
      mediasExemplo,
      5,
      estadoAnterior
    );

    assert.equal(decisao.acao, "COMPRAR");
    assert.equal(decisao.novoEstado.phase, "IDLE");
  });

  it("deve conseguir disparar VENDA mesmo com reversalPercent alto (5%) em banda estreita sem abortar na média geral", () => {
    const estadoAnterior: EstadoReversao = {
      phase: "MONITOR_SELL",
      extremePrice: 83.0,
    };

    // Topo = 83.0, mediaGeral = 82.5. pisoSeguroVenda = 82.5 + (83.0 - 82.5) * 0.2 = 82.60.
    // Com reversal = 5% (78.85), o gatilho fica em 82.60 (acima de 82.50), disparando em 82.58!
    const decisao = decidirReversao(
      true,
      82.58,
      mediasExemplo,
      5,
      estadoAnterior,
      80.0
    );

    assert.equal(decisao.acao, "VENDER");
    assert.equal(decisao.novoEstado.phase, "IDLE");
  });

  it("deve limpar o extremePrice anterior ao transicionar de MONITOR_SELL para fluxo de compra", () => {
    const estadoAnterior: EstadoReversao = {
      phase: "MONITOR_SELL",
      extremePrice: 90.0,
    };

    const decisao = decidirReversao(
      false,
      81.9,
      mediasExemplo,
      5,
      estadoAnterior
    );

    assert.equal(decisao.novoEstado.phase, "MONITOR_BUY");
    assert.equal(decisao.novoEstado.extremePrice, 81.9);
  });

  it("não deve operar quando o histórico não tiver variação (maxAlta === minMax)", () => {
    const mediasSemVariacao: Medias = {
      amostras: 5,
      janelaDias: 1,
      precoAtual: 82.0,
      mediaGeral: 82.0,
      mediaMinima: 82.0,
      mediaVenda: 82.0,
      maxAlta: 82.0,
      minMax: 82.0,
    };

    const decisao = decidirReversao(
      false,
      82.0,
      mediasSemVariacao,
      5,
      { phase: "IDLE", extremePrice: null }
    );

    assert.equal(decisao.acao, "NENHUMA");
    assert.ok(decisao.motivo.includes("sem variação suficiente"));
  });

  it("não deve vender no prejuízo quando preço de mercado estiver abaixo de compra + taxas", () => {
    // Comprou a $85.00 (mínimo c/ taxas = $85.255). Mesmo acima da média de venda ($83.00),
    // em $84.50 ainda daria prejuízo! Deve segurar a posição.
    const decisao = decidirReversao(
      true,
      84.5,
      mediasExemplo,
      5,
      { phase: "IDLE", extremePrice: null },
      85.0
    );

    assert.equal(decisao.acao, "NENHUMA");
    assert.equal(decisao.novoEstado.phase, "IDLE");
    assert.ok(decisao.motivo.includes("abaixo do mínimo sem prejuízo"));
  });

  it("deve vender normalmente quando preço superar compra + taxas e atingir a máxima", () => {
    const decisao = decidirReversao(
      true,
      83.55,
      mediasExemplo,
      3,
      { phase: "MONITOR_SELL", extremePrice: 83.4 },
      80.0
    );

    assert.equal(decisao.acao, "VENDER");
  });

  it("não deve expor jargão técnico 'IDLE' nas mensagens de motivo ao usuário", () => {
    const d1 = decidirReversao(false, 82.6, mediasExemplo, 5, {
      phase: "IDLE",
      extremePrice: null,
    });
    const d2 = decidirReversao(true, 82.3, mediasExemplo, 5, {
      phase: "MONITOR_SELL",
      extremePrice: 83.2,
    }, 80.0);
    assert.ok(!d1.motivo.includes("IDLE"));
    assert.ok(!d2.motivo.includes("IDLE"));
  });

  it("não deve vender quando o custo de compra é desconhecido (precoCompra ausente)", () => {
    const decisao = decidirReversao(true, 83.55, mediasExemplo, 3, {
      phase: "MONITOR_SELL",
      extremePrice: 83.4,
    });

    assert.equal(decisao.acao, "NENHUMA");
    assert.equal(decisao.novoEstado.phase, "IDLE");
    assert.equal(decisao.novoEstado.extremePrice, null);
    assert.ok(decisao.motivo.includes("Custo de compra desconhecido"));
    assert.ok(decisao.motivo.includes("/assumir"));
  });

  it("não deve vender quando o custo de compra é zero, negativo ou inválido", () => {
    for (const custo of [0, -10, NaN, Infinity]) {
      const decisao = decidirReversao(true, 83.55, mediasExemplo, 3, {
        phase: "MONITOR_SELL",
        extremePrice: 83.4,
      }, custo);

      assert.equal(decisao.acao, "NENHUMA", `custo ${custo} não pode vender`);
      assert.ok(decisao.motivo.includes("Custo de compra desconhecido"));
    }
  });

  it("deve bloquear a venda mesmo na máxima da janela quando o custo é desconhecido", () => {
    const decisao = decidirReversao(true, 90.0, mediasExemplo, 3, {
      phase: "IDLE",
      extremePrice: null,
    });

    assert.equal(decisao.acao, "NENHUMA");
    assert.ok(decisao.motivo.includes("Custo de compra desconhecido"));
  });

  it("não deve bloquear a compra por falta de custo de compra", () => {
    const decisao = decidirReversao(false, 82.02, mediasExemplo, 0.5, {
      phase: "MONITOR_BUY",
      extremePrice: 81.6,
    });

    assert.equal(decisao.acao, "COMPRAR");
  });
});
