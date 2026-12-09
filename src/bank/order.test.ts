import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  executarOrdemMercado,
  extrairResumoOrdem,
} from "./order.ts";
import {
  executarComRetryTimestamp,
  setClockOffsetBinance,
} from "./binanceAuth.ts";

describe("Execução de Ordens e Sincronia de Timestamp Binance", () => {
  it("deve extrair o resumo real da ordem calculando preço médio pela execução", () => {
    const resumo = extrairResumoOrdem({
      orderId: 554433,
      executedQty: "0.32000000",
      cummulativeQuoteQty: "20.00000000",
      fills: [{ price: "62.50" }],
    });

    assert.equal(resumo.ok, true);
    assert.equal(resumo.orderId, 554433);
    assert.equal(resumo.executedQty, 0.32);
    assert.equal(resumo.cummulativeQuoteQty, 20);
    assert.equal(resumo.avgPrice, 62.5);
  });

  it("deve executar ordem BUY usando quoteOrderQty na query assinada", async () => {
    let queryRecebida = "";

    const res = await executarOrdemMercado(
      {
        symbol: "SOLUSDT",
        side: "BUY",
        quoteOrderQty: "20.15",
      },
      {
        secretKey: "segredo_teste",
        apiUrl: "https://api.binance.com/api",
        postOrder: async (signedQs) => {
          queryRecebida = signedQs;
          return {
            orderId: 101,
            executedQty: "0.325",
            cummulativeQuoteQty: "20.15",
          };
        },
        notificarErro: async () => {},
      }
    );

    assert.equal(res.ok, true);
    assert.ok(queryRecebida.includes("symbol=SOLUSDT"));
    assert.ok(queryRecebida.includes("side=BUY"));
    assert.ok(queryRecebida.includes("quoteOrderQty=20.15"));
    assert.ok(queryRecebida.includes("recvWindow=60000"));
    assert.equal(res.executedQty, 0.325);
    assert.equal(res.cummulativeQuoteQty, 20.15);
  });

  it("deve executar ordem SELL usando quantity na query assinada", async () => {
    let queryRecebida = "";

    const res = await executarOrdemMercado(
      {
        symbol: "SOLUSDT",
        side: "SELL",
        quantity: "0.325",
      },
      {
        secretKey: "segredo_teste",
        apiUrl: "https://api.binance.com/api",
        postOrder: async (signedQs) => {
          queryRecebida = signedQs;
          return {
            orderId: 202,
            executedQty: "0.325",
            cummulativeQuoteQty: "21.45",
          };
        },
        notificarErro: async () => {},
      }
    );

    assert.equal(res.ok, true);
    assert.ok(queryRecebida.includes("side=SELL"));
    assert.ok(queryRecebida.includes("quantity=0.325"));
    assert.equal(res.cummulativeQuoteQty, 21.45);
  });

  it("deve sincronizar relógio e repetir chamada automaticamente em erro -1021", async () => {
    let tentativas = 0;
    let sincronizou = false;
    setClockOffsetBinance(0);

    const resultado = await executarComRetryTimestamp(
      async () => {
        tentativas++;
        if (tentativas === 1) {
          const err: any = new Error("Timestamp ahead");
          err.response = {
            status: 400,
            data: { code: -1021, msg: "Timestamp for this request is outside of the recvWindow." },
          };
          throw err;
        }
        return "ok";
      },
      "https://api.binance.com/api",
      async () => {
        sincronizou = true;
        return 1200;
      }
    );

    assert.equal(resultado, "ok");
    assert.equal(tentativas, 2);
    assert.equal(sincronizou, true);
  });
});
