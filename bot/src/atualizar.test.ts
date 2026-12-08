import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatarMensagemAtualizar, type DadosAtualizacao } from "./atualizar.ts";

describe("Comando /atualizar (Sincronização e Recálculo)", () => {
  it("deve formatar aviso de venda manual quando posicaoLiberada for true e exibir 7 casas", () => {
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
      decisaoAcao: "NENHUMA",
      decisaoMotivo: "Aguardando preço se aproximar da média mínima.",
      mediasDisponiveis: true,
      mediaMinima: 80.0,
      mediaVenda: 86.0,
      mediaGeral: 83.0,
      maxAlta: 90.0,
      reversalPercent: 5,
    };

    const msg = formatarMensagemAtualizar(dados);

    assert.ok(
      msg.includes("Detectada venda manual na Binance"),
      "Deve conter o aviso de venda manual detectada"
    );
    assert.ok(
      msg.includes("Sem cripto (Aguardando oportunidade de COMPRA)"),
      "Deve indicar que o bot está livre para comprar"
    );
    assert.ok(
      msg.includes("USDT: Spot 25.5000000 | Fundos 0.0000000 (Total: $25.50)"),
      "Deve exibir o saldo USDT Spot e Fundos com 7 casas"
    );
    assert.ok(
      msg.includes("SOL: Spot 0.0000000 | Fundos 0.0000000"),
      "Deve exibir o saldo SOL com 7 casas"
    );
    assert.ok(
      msg.includes("Preço atual do SOLUSDT: $82.50"),
      "Deve exibir a cotação atual"
    );
    assert.ok(
      msg.includes("Média Mínima (zona de compra): $80.00"),
      "Deve exibir a média mínima de compra"
    );
    assert.ok(
      msg.includes("Sugestão imediata: ⏸️ AGUARDAR"),
      "Deve indicar a ação calculada pela estratégia"
    );
  });

  it("deve formatar estado posicionado para venda e avisar quando houver saldo em Fundos", () => {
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

    assert.ok(
      !msg.includes("Detectada venda manual"),
      "Não deve exibir aviso de venda se a posição não foi liberada"
    );
    assert.ok(
      msg.includes("SOL: Spot 0.1234567 | Fundos 0.5000000 (Total: 0.6234567"),
      "Deve exibir saldo Spot e Fundos com 7 casas"
    );
    assert.ok(
      msg.includes("resgate automático para Spot"),
      "Deve avisar sobre o resgate automático de Fundos"
    );
    assert.ok(
      msg.includes("Posicionado (Monitorando VENDA)"),
      "Deve indicar que o bot está com cripto comprada"
    );
    assert.ok(
      msg.includes("Preço base de compra: $81.00"),
      "Deve indicar o preço de compra"
    );
    assert.ok(
      msg.includes("Sugestão imediata: 🔴 VENDER"),
      "Deve destacar a recomendação de VENDA"
    );
  });
});
