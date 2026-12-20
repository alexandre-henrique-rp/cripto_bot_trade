import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  calcularCustoBaseFIFO,
  construirLotesFIFO,
  obterCustoBaseBinance,
  type TradeBinance,
} from "./costBasis.ts";

function trade(
  id: number,
  isBuyer: boolean,
  price: string,
  qty: string,
  time: number,
  extra: Partial<TradeBinance> = {}
): TradeBinance {
  return { id, price, qty, isBuyer, time, ...extra };
}

describe("Custo base FIFO a partir do histórico da Binance", () => {
  it("deve calcular o custo médio ponderado das unidades ainda em carteira", () => {
    const trades = [
      trade(1, true, "100.00", "1.0", 1000),
      trade(2, true, "120.00", "1.0", 2000),
    ];
    const r = calcularCustoBaseFIFO(trades, 2, "SOLUSDT");
    assert.equal(r.coberto, true);
    assert.equal(r.quantidadeLotes, 2);
    assert.ok(Math.abs(r.custoMedio - 110) < 1e-9);
  });

  it("deve consumir os lotes mais antigos a cada venda (FIFO)", () => {
    const trades = [
      trade(1, true, "100.00", "1.0", 1000),
      trade(2, true, "120.00", "1.0", 2000),
      trade(3, false, "130.00", "1.0", 3000),
    ];
    const lotes = construirLotesFIFO(trades, "SOL", "USDT");
    assert.equal(lotes.length, 1);
    assert.equal(lotes[0].preco, 120);

    const r = calcularCustoBaseFIFO(trades, 1, "SOLUSDT");
    assert.equal(r.coberto, true);
    assert.ok(Math.abs(r.custoMedio - 120) < 1e-9);
  });

  it("deve consumir venda parcial do lote mais antigo", () => {
    const trades = [
      trade(1, true, "100.00", "2.0", 1000),
      trade(2, true, "200.00", "1.0", 2000),
      trade(3, false, "150.00", "0.5", 3000),
    ];
    const lotes = construirLotesFIFO(trades, "SOL", "USDT");
    assert.equal(lotes.length, 2);
    assert.equal(lotes[0].preco, 100);
    assert.ok(Math.abs(lotes[0].qtd - 1.5) < 1e-9);
  });

  it("deve ignorar vendas maiores que os lotes conhecidos", () => {
    const trades = [
      trade(1, true, "100.00", "1.0", 1000),
      trade(2, false, "110.00", "5.0", 2000),
    ];
    const lotes = construirLotesFIFO(trades, "SOL", "USDT");
    assert.equal(lotes.length, 0);
  });

  it("deve reduzir a quantidade do lote quando a comissão é cobrada na moeda base", () => {
    const trades = [
      trade(1, true, "100.00", "1.0", 1000, {
        commission: "0.01",
        commissionAsset: "SOL",
      }),
    ];
    const lotes = construirLotesFIFO(trades, "SOL", "USDT");
    assert.equal(lotes.length, 1);
    // Pagou $100 e recebeu 0,99 SOL: o custo por unidade em carteira sobe.
    assert.ok(Math.abs(lotes[0].qtd - 0.99) < 1e-9);
    assert.ok(Math.abs(lotes[0].preco - 100 / 0.99) < 1e-9);
  });

  it("deve encarecer o lote quando a comissão é cobrada em USDT", () => {
    const trades = [
      trade(1, true, "100.00", "1.0", 1000, {
        commission: "0.10",
        commissionAsset: "USDT",
      }),
    ];
    const lotes = construirLotesFIFO(trades, "SOL", "USDT");
    assert.ok(Math.abs(lotes[0].preco - 100.1) < 1e-9);
  });

  it("deve ignorar comissão cobrada em outro ativo (ex.: BNB)", () => {
    const trades = [
      trade(1, true, "100.00", "1.0", 1000, {
        commission: "0.001",
        commissionAsset: "BNB",
      }),
    ];
    const lotes = construirLotesFIFO(trades, "SOL", "USDT");
    assert.ok(Math.abs(lotes[0].preco - 100) < 1e-9);
    assert.ok(Math.abs(lotes[0].qtd - 1) < 1e-9);
  });

  it("deve ordenar por tempo e desempatar pelo id", () => {
    const trades = [
      trade(3, true, "130.00", "1.0", 1000),
      trade(1, true, "110.00", "1.0", 1000),
      trade(2, true, "120.00", "1.0", 500),
    ];
    const lotes = construirLotesFIFO(trades, "SOL", "USDT");
    assert.deepEqual(
      lotes.map((l) => l.preco),
      [120, 110, 130]
    );
  });

  it("deve marcar como não coberto quando não há compras no histórico", () => {
    const r = calcularCustoBaseFIFO([], 1, "SOLUSDT");
    assert.equal(r.coberto, false);
    assert.equal(r.custoMedio, 0);
    assert.ok(r.motivo?.includes("Nenhuma compra"));
  });

  it("deve marcar como não coberto quando o saldo excede o total comprado", () => {
    const trades = [trade(1, true, "100.00", "1.0", 1000)];
    const r = calcularCustoBaseFIFO(trades, 1.5, "SOLUSDT");
    assert.equal(r.coberto, false);
    assert.equal(r.custoMedio, 0);
    assert.ok(r.motivo?.includes("depósito ou transferência"));
  });

  it("deve aceitar saldo dentro da tolerância de arredondamento", () => {
    const trades = [trade(1, true, "100.00", "1.0", 1000)];
    const r = calcularCustoBaseFIFO(trades, 1.0005, "SOLUSDT");
    assert.equal(r.coberto, true);
  });

  it("deve manter os lotes mais caros quando o saldo é menor que o comprado", () => {
    const trades = [
      trade(1, true, "100.00", "1.0", 1000),
      trade(2, true, "200.00", "1.0", 2000),
    ];
    const r = calcularCustoBaseFIFO(trades, 1, "SOLUSDT");
    assert.equal(r.coberto, true);
    assert.ok(Math.abs(r.custoMedio - 200) < 1e-9);
    assert.ok(Math.abs(r.quantidadeCoberta - 1) < 1e-9);
  });

  it("deve marcar como não coberto quando o saldo é inválido", () => {
    const trades = [trade(1, true, "100.00", "1.0", 1000)];
    assert.equal(calcularCustoBaseFIFO(trades, 0, "SOLUSDT").coberto, false);
    assert.equal(calcularCustoBaseFIFO(trades, NaN, "SOLUSDT").coberto, false);
  });

  it("deve ignorar trades com preço ou quantidade inválidos", () => {
    const trades = [
      trade(1, true, "0", "1.0", 1000),
      trade(2, true, "100.00", "0", 2000),
      trade(3, true, "150.00", "1.0", 3000),
    ];
    const r = calcularCustoBaseFIFO(trades, 1, "SOLUSDT");
    assert.equal(r.coberto, true);
    assert.ok(Math.abs(r.custoMedio - 150) < 1e-9);
  });

  it("deve devolver não coberto quando a consulta à Binance falha", async () => {
    const r = await obterCustoBaseBinance("SOLUSDT", 1, {
      getTrades: async () => {
        throw new Error("timeout");
      },
      apiUrl: "https://api.binance.com/api",
      apiKey: "chave-de-teste",
      secretKey: "segredo-de-teste",
    });
    assert.equal(r.coberto, false);
    assert.ok(r.motivo?.includes("Falha ao consultar"));
  });

  it("deve paginar por fromId até receber menos que o limite", async () => {
    const paginas: TradeBinance[][] = [
      Array.from({ length: 1000 }, (_, i) =>
        trade(i + 1, true, "100.00", "0.001", 1000 + i)
      ),
      [trade(1001, true, "100.00", "1.0", 5000)],
    ];
    const chamadas: string[] = [];
    const r = await obterCustoBaseBinance("SOLUSDT", 2, {
      getTrades: async (qs) => {
        chamadas.push(qs);
        return paginas[chamadas.length - 1] ?? [];
      },
      apiUrl: "https://api.binance.com/api",
      apiKey: "chave-de-teste",
      secretKey: "segredo-de-teste",
    });
    assert.equal(chamadas.length, 2);
    assert.ok(chamadas[1].includes("fromId=1001"));
    assert.equal(r.coberto, true);
  });

  it("deve devolver não coberto sem credenciais da Binance", async () => {
    const r = await obterCustoBaseBinance("SOLUSDT", 1, {
      apiKey: "",
      secretKey: "",
      apiUrl: "https://api.binance.com/api",
    });
    assert.equal(r.coberto, false);
  });
});
