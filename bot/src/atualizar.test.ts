import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatarMensagemAtualizar, type DadosAtualizacao } from "./atualizar.ts";

describe("Comando /atualizar (Sincronização e Recálculo)", () => {
  it("deve formatar aviso de venda manual quando posicaoLiberada for true e exibir 7 casas sem asteriscos", () => {
    const dados: DadosAtualizacao = {
      symbol: "SOLUSDT",
      moeda: "SOL",
      usdtSpot: 25.5,
      usdtFundos: 0,
      usdtTotal: 25.5,
      criptoSpot: 0,
      criptoFundos: 0,
      criptoTotal: 0,
      valorMoedaUsd: 0,
      precoAtual: 82.5,
      posicaoLiberada: true,
      temCripto: false,
      precoCompra: 0,
      fase: "MONITOR_BUY",
      extremePrice: 80.1,
      decisaoAcao: "NENHUMA",
      decisaoMotivo: "Aguardando preço cair até $80.00 para iniciar monitoramento de compra.",
      mediasDisponiveis: true,
      mediaMinima: 80.0,
      mediaVenda: 86.0,
      mediaGeral: 83.0,
      maxAlta: 90.0,
      reversalPercent: 5,
    };

    const msg = formatarMensagemAtualizar(dados);

    assert.ok(!msg.includes("*"), "Não deve conter asteriscos de Markdown em texto puro");
    assert.ok(
      msg.includes("Detectada venda manual na Binance"),
      "Deve conter o aviso de venda manual detectada"
    );
    assert.ok(
      msg.includes("Sem cripto (livre para COMPRAR na baixa)"),
      "Deve indicar que o bot está livre para comprar"
    );
    assert.ok(
      msg.includes("Monitorando fundo para COMPRAR (menor fundo visto: $80.10)"),
      "Deve exibir a fase real e o fundo monitorado"
    );
    assert.ok(
      msg.includes("USDT: Spot 25.5000000 | Earn 0.0000000 | Fundos 0.0000000 (Total: $25.50)"),
      "Deve exibir o saldo USDT Spot, Earn e Fundos com 7 casas"
    );
    assert.ok(
      msg.includes("SOL: Spot 0.0000000 | Earn 0.0000000 | Fundos 0.0000000"),
      "Deve exibir o saldo SOL com 7 casas"
    );
    assert.ok(
      msg.includes("Preço atual: $82.50"),
      "Deve exibir a cotação atual"
    );
    assert.ok(
      msg.includes("Zona de compra (média mínima): $80.00"),
      "Deve exibir a média mínima de compra"
    );
    assert.ok(
      msg.includes("Decisão: ⏸️ AGUARDAR"),
      "Deve indicar a ação calculada pela estratégia"
    );
  });

  it("deve formatar estado posicionado para venda, mínimo sem prejuízo e avisar quando houver saldo em Fundos", () => {
    const dados: DadosAtualizacao = {
      symbol: "SOLUSDT",
      moeda: "SOL",
      usdtSpot: 2.1,
      usdtFundos: 0,
      usdtTotal: 2.1,
      criptoSpot: 0.1234567,
      criptoFundos: 0.5,
      criptoTotal: 0.6234567,
      valorMoedaUsd: 51.44,
      precoAtual: 82.5,
      posicaoLiberada: false,
      temCripto: true,
      precoCompra: 81.0,
      fase: "MONITOR_SELL",
      extremePrice: 83.2,
      decisaoAcao: "VENDER",
      decisaoMotivo: "Atingiu a máxima da janela.",
      mediasDisponiveis: true,
      mediaMinima: 79.0,
      mediaVenda: 82.0,
      mediaGeral: 80.5,
      maxAlta: 82.5,
      reversalPercent: 5,
    };

    const msg = formatarMensagemAtualizar(dados);

    assert.ok(!msg.includes("*"), "Não deve conter asteriscos");
    assert.ok(
      !msg.includes("Detectada venda manual"),
      "Não deve exibir aviso de venda se a posição não foi liberada"
    );
    assert.ok(
      msg.includes("SOL: Spot 0.1234567 | Earn 0.0000000 | Fundos 0.5000000 (Total: 0.6234567"),
      "Deve exibir saldo Spot, Earn e Fundos com 7 casas"
    );
    assert.ok(
      msg.includes("O resgate para Spot acontece automaticamente"),
      "Deve avisar sobre o resgate automático"
    );
    assert.ok(
      msg.includes("Comprado (monitorando momento de VENDA)"),
      "Deve indicar que o bot está com cripto comprada"
    );
    assert.ok(
      msg.includes("Preço pago na compra: $81.00"),
      "Deve indicar o preço de compra"
    );
    assert.ok(
      msg.includes("Mínimo sem prejuízo (com taxas): $81.24"),
      "Deve indicar o mínimo sem prejuízo com taxas"
    );
    assert.ok(
      msg.includes("Decisão: 🔴 VENDER AGORA"),
      "Deve destacar a recomendação de VENDA"
    );
  });

  it("deve exibir aviso de poeira e Inscrição Automática quando saldo estiver no Earn", () => {
    const dados: DadosAtualizacao = {
      symbol: "SOLUSDT",
      moeda: "SOL",
      usdtSpot: 0,
      usdtEarn: 20.1531618,
      usdtFundos: 0,
      usdtTotal: 20.1531618,
      criptoSpot: 0,
      criptoEarn: 0.0067474,
      criptoFundos: 0,
      criptoTotal: 0.0067474,
      valorMoedaUsd: 0.42,
      precoAtual: 62.04,
      posicaoLiberada: false,
      temCripto: false,
      precoCompra: 0,
      fase: "IDLE",
      decisaoAcao: "NENHUMA",
      decisaoMotivo: "Aguardando preço cair até a zona de compra.",
      mediasDisponiveis: false,
      reversalPercent: 5,
      autoSubscribeAtivo: true,
      criptoEhPoeira: true,
    };

    const msg = formatarMensagemAtualizar(dados);
    assert.ok(!msg.includes("*"), "Não deve conter asteriscos");
    assert.ok(msg.includes("Earn 20.1531618"));
    assert.ok(msg.includes("Inscrição Automática do Simple Earn está ATIVA"));
    assert.ok(msg.includes("ignorado como poeira"));
  });
});
