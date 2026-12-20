import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  avaliarPosicaoCarteira,
  validarPrecoManual,
} from "./syncPosition.ts";

describe("Sincronização de posição existente na Binance (Opção A)", () => {
  it("deve assumir a posição apenas quando o saldo de SOL atingir o mínimo em USD (>= $5)", () => {
    // 0.56789012 SOL a $180 -> quantidadePrecisao7 = 0.5678901, quantidadeAjustada = 0.567 (LOT_SIZE 3 casas)
    const valida = avaliarPosicaoCarteira(0.56789012, "SOLUSDT", 180);
    assert.equal(valida.assumir, true);
    assert.equal(valida.quantidadePrecisao7, 0.5678901);
    assert.equal(valida.quantidadeAjustada, 0.567);
    assert.equal(valida.valorEstimadoUsd, 102.22);

    // 0.01 SOL a $180 = $1.80 (poeira abaixo de $5) -> não deve assumir
    const poeira = avaliarPosicaoCarteira(0.01, "SOLUSDT", 180);
    assert.equal(poeira.assumir, false);
    assert.equal(poeira.ehPoeira, true);

    // Cenário real da imagem do usuário: 0.00674749 SOL ≈ $0.42 a ~$62.04
    const poeiraReal = avaliarPosicaoCarteira(0.00674749, "SOLUSDT", 62.04);
    assert.equal(poeiraReal.assumir, false);
    assert.equal(poeiraReal.ehPoeira, true);
    assert.equal(poeiraReal.valorEstimadoUsd, 0.42);
  });

  it("deve validar a faixa de segurança do preço manual em /assumir (50% a 200%)", () => {
    assert.equal(validarPrecoManual(180, 200), true);
    assert.equal(validarPrecoManual(100, 200), true);
    assert.equal(validarPrecoManual(400, 200), true);
    assert.equal(validarPrecoManual(99, 200), false);
    assert.equal(validarPrecoManual(401, 200), false);
    assert.equal(validarPrecoManual(0.01, 200), false);
    assert.equal(validarPrecoManual(999999, 200), false);
    assert.equal(validarPrecoManual(-10, 200), false);
    assert.equal(validarPrecoManual(NaN, 200), false);
  });

  it("deve aceitar qualquer preço positivo quando o preço atual é desconhecido", () => {
    assert.equal(validarPrecoManual(180, 0), true);
    assert.equal(validarPrecoManual(180, NaN), true);
    assert.equal(validarPrecoManual(0, 0), false);
  });
});
