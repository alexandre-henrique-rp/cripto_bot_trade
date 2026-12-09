import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { processarDecisaoEExecutar } from "./contolador.ts";
import type { MonitorState } from "./database/monitorState.ts";
import type { DecisaoReversao } from "./analise/estrategia.ts";

describe("Controlador (preservação de estado e cooldown em falhas)", () => {
  const estadoMonitorBuy: MonitorState = {
    id: "mon-1",
    phase: "MONITOR_BUY",
    extremePrice: 60.5,
    lastPrice: 62.0,
  };

  const estadoMonitorSell: MonitorState = {
    id: "mon-1",
    phase: "MONITOR_SELL",
    extremePrice: 70.0,
    lastPrice: 68.0,
  };

  it("deve preservar MONITOR_BUY e extremePrice quando a execução de compra falhar", async () => {
    let salvo: any = null;
    const decisaoCompra: DecisaoReversao = {
      acao: "COMPRAR",
      novoEstado: { phase: "IDLE", extremePrice: null },
      motivo: "Reversão de alta confirmada",
    };

    const res = await processarDecisaoEExecutar(
      decisaoCompra,
      estadoMonitorBuy,
      62.1,
      {
        executarCompraFn: async () => ({ executada: false }),
        salvarEstadoFn: async (_id, data) => {
          salvo = data;
        },
        agoraMs: () => 100000,
        ultimoErroMs: 0,
      }
    );

    assert.equal(salvo.phase, "MONITOR_BUY");
    assert.equal(salvo.extremePrice, 60.5);
    assert.equal(salvo.lastPrice, 62.1);
    assert.equal(res.novoUltimoErroMs, 100000);
    assert.equal(res.pulouPorCooldown, false);
  });

  it("deve avançar para IDLE apenas quando a ordem de compra for executada", async () => {
    let salvo: any = null;
    const decisaoCompra: DecisaoReversao = {
      acao: "COMPRAR",
      novoEstado: { phase: "IDLE", extremePrice: null },
      motivo: "Reversão de alta confirmada",
    };

    const res = await processarDecisaoEExecutar(
      decisaoCompra,
      estadoMonitorBuy,
      62.1,
      {
        executarCompraFn: async () => ({ executada: true }),
        salvarEstadoFn: async (_id, data) => {
          salvo = data;
        },
        agoraMs: () => 100000,
        ultimoErroMs: 0,
      }
    );

    assert.equal(salvo.phase, "IDLE");
    assert.equal(salvo.extremePrice, null);
    assert.equal(res.novoUltimoErroMs, 0);
  });

  it("deve respeitar cooldown entre tentativas após falha de ordem", async () => {
    let chamouCompra = 0;
    const decisaoCompra: DecisaoReversao = {
      acao: "COMPRAR",
      novoEstado: { phase: "IDLE", extremePrice: null },
      motivo: "Reversão de alta confirmada",
    };

    const res = await processarDecisaoEExecutar(
      decisaoCompra,
      estadoMonitorBuy,
      62.1,
      {
        executarCompraFn: async () => {
          chamouCompra++;
          return { executada: true };
        },
        salvarEstadoFn: async () => {},
        agoraMs: () => 105000,
        ultimoErroMs: 100000,
        cooldownMs: 15000,
      }
    );

    assert.equal(chamouCompra, 0);
    assert.equal(res.pulouPorCooldown, true);
    assert.equal(res.estadoSalvo.phase, "MONITOR_BUY");
    assert.equal(res.estadoSalvo.extremePrice, 60.5);
  });

  it("deve liberar MONITOR_SELL para IDLE quando restar apenas poeira (< $5)", async () => {
    let salvo: any = null;
    const decisaoVenda: DecisaoReversao = {
      acao: "VENDER",
      novoEstado: { phase: "IDLE", extremePrice: null },
      motivo: "Reversão de queda confirmada",
    };

    const res = await processarDecisaoEExecutar(
      decisaoVenda,
      estadoMonitorSell,
      67.5,
      {
        executarVendaFn: async () => ({ executada: false, liberouPosicao: true }),
        salvarEstadoFn: async (_id, data) => {
          salvo = data;
        },
        agoraMs: () => 100000,
        ultimoErroMs: 0,
      }
    );

    assert.equal(salvo.phase, "IDLE");
    assert.equal(salvo.extremePrice, null);
    assert.equal(res.novoUltimoErroMs, 0);
  });
});
