import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MIN_AMOSTRAS_OPERACAO,
  calcularMedias,
  mediasEstaoProntas,
  type Medias,
} from "./medias.ts";

describe("Módulo de Médias e Prontidão de Histórico", () => {
  it("deve calcular corretamente as 4 médias a partir do histórico", () => {
    const base = calcularMedias([80, 82, 84, 86]);
    assert.ok(base);
    assert.equal(base.amostras, 4);
    assert.equal(base.mediaGeral, 83);
    assert.equal(base.minMax, 80);
    assert.equal(base.maxAlta, 86);
    assert.equal(base.mediaMinima, 81); // (80 + 82) / 2
    assert.equal(base.mediaVenda, 85);  // (84 + 86) / 2
  });

  it("deve bloquear operação quando não houver histórico suficiente (< 3 amostras)", () => {
    const semDados = mediasEstaoProntas(null);
    assert.equal(semDados.prontas, false);

    const base2 = calcularMedias([80, 82])!;
    const poucas: Medias = { ...base2, janelaDias: 1 };
    const res = mediasEstaoProntas(poucas);
    assert.equal(res.prontas, false);
    assert.ok(res.motivo?.includes(`2/${MIN_AMOSTRAS_OPERACAO}`));
  });

  it("deve bloquear operação quando todas as amostras forem iguais (sem variação)", () => {
    const baseConstante = calcularMedias([82, 82, 82, 82])!;
    const constante: Medias = { ...baseConstante, janelaDias: 1 };
    const res = mediasEstaoProntas(constante);
    assert.equal(res.prontas, false);
    assert.ok(res.motivo?.includes("sem variação"));
  });

  it("deve liberar operação com >= 3 amostras e variação de preços", () => {
    const base = calcularMedias([80, 82, 84])!;
    const pronta: Medias = { ...base, janelaDias: 1 };
    const res = mediasEstaoProntas(pronta);
    assert.equal(res.prontas, true);
  });
});
