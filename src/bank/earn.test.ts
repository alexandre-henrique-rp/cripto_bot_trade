import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  extrairSaldoEarnAtivo,
  parsearPosicoesEarnFlexible,
  resgatarSimpleEarnParaSpot,
} from "./earn.ts";

describe("Módulo Binance Simple Earn (Flexível)", () => {
  it("deve parsear posições flexíveis tratando colateral, canRedeem e valores zerados", () => {
    const rows = [
      {
        asset: "USDT",
        productId: "USDT001",
        totalAmount: "20.15316182",
        collateralAmount: "0",
        canRedeem: true,
        autoSubscribe: true,
      },
      {
        asset: "SOL",
        productId: "SOL001",
        totalAmount: "0.00674749",
        collateralAmount: "0.00100000",
        canRedeem: true,
        autoSubscribe: false,
      },
      {
        asset: "BTC",
        productId: "BTC001",
        totalAmount: "0.5",
        collateralAmount: "0",
        canRedeem: false,
        autoSubscribe: true,
      },
      {
        asset: "POL",
        productId: "POL001",
        totalAmount: "0",
        collateralAmount: "0",
        canRedeem: true,
        autoSubscribe: false,
      },
    ];

    const pos = parsearPosicoesEarnFlexible(rows);
    assert.equal(pos.length, 3);

    assert.equal(pos[0].asset, "USDT");
    assert.equal(pos[0].redeemableAmount, 20.1531618);
    assert.equal(pos[0].autoSubscribe, true);

    assert.equal(pos[1].asset, "SOL");
    assert.equal(pos[1].redeemableAmount, 0.0057474);
    assert.equal(pos[1].collateralAmount, 0.001);

    assert.equal(pos[2].asset, "BTC");
    assert.equal(pos[2].redeemableAmount, 0);
    assert.equal(pos[2].canRedeem, false);
  });

  it("deve consolidar múltiplas posições do mesmo ativo com 7 casas e detectar autoSubscribe", () => {
    const positions = parsearPosicoesEarnFlexible([
      {
        asset: "USDT",
        productId: "USDT001",
        totalAmount: "10.00000019",
        collateralAmount: "0",
        canRedeem: true,
        autoSubscribe: false,
      },
      {
        asset: "USDT",
        productId: "USDT002",
        totalAmount: "10.15316170",
        collateralAmount: "2.00000000",
        canRedeem: true,
        autoSubscribe: true,
      },
    ]);

    const resumo = extrairSaldoEarnAtivo(positions, "usdt");
    assert.equal(resumo.free, 18.1531618);
    assert.equal(resumo.locked, 2);
    assert.equal(resumo.autoSubscribe, true);
    assert.equal(resumo.positions.length, 2);
  });

  it("deve resgatar usando redeemAll=true quando não houver colateral", async () => {
    const chamadas: Array<{ productId: string; params: Record<string, any> }> = [];
    let msgTelegram = "";

    const positions = parsearPosicoesEarnFlexible([
      {
        asset: "USDT",
        productId: "USDT001",
        totalAmount: "20.15316182",
        collateralAmount: "0",
        canRedeem: true,
        autoSubscribe: true,
      },
    ]);

    const res = await resgatarSimpleEarnParaSpot("USDT", positions, {
      postRedeem: async (productId, params) => {
        chamadas.push({ productId, params });
        return { redeemId: 98765, success: true };
      },
      notificarTelegram: async (msg) => {
        msgTelegram = msg;
      },
      notificarErro: async () => {},
    });

    assert.equal(res.ok, true);
    assert.equal(res.quantidadeResgatada, 20.1531618);
    assert.deepEqual(res.redeemIds, [98765]);
    assert.equal(chamadas.length, 1);
    assert.equal(chamadas[0].params.redeemAll, "true");
    assert.equal(chamadas[0].params.destAccount, "SPOT");
    assert.ok(msgTelegram.includes("Earn ➔ Spot"));
  });

  it("deve resgatar usando amount quando houver colateral bloqueado", async () => {
    const chamadas: Array<{ productId: string; params: Record<string, any> }> = [];

    const positions = parsearPosicoesEarnFlexible([
      {
        asset: "SOL",
        productId: "SOL001",
        totalAmount: "1.50000000",
        collateralAmount: "0.50000000",
        canRedeem: true,
        autoSubscribe: false,
      },
    ]);

    const res = await resgatarSimpleEarnParaSpot("SOL", positions, {
      postRedeem: async (productId, params) => {
        chamadas.push({ productId, params });
        return { redeemId: 123, success: true };
      },
      notificarTelegram: async () => {},
      notificarErro: async () => {},
    });

    assert.equal(res.ok, true);
    assert.equal(res.quantidadeResgatada, 1);
    assert.equal(chamadas[0].params.redeemAll, "false");
    assert.equal(chamadas[0].params.amount, "1");
  });

  it("deve identificar erro de permissão ao falhar o resgate no Simple Earn", async () => {
    let erroNotificado = "";
    const positions = parsearPosicoesEarnFlexible([
      {
        asset: "USDT",
        productId: "USDT001",
        totalAmount: "20.15",
        collateralAmount: "0",
        canRedeem: true,
        autoSubscribe: false,
      },
    ]);

    const res = await resgatarSimpleEarnParaSpot("USDT", positions, {
      postRedeem: async () => {
        const err: any = new Error("HTTP 401");
        err.response = {
          status: 401,
          data: { code: -2015, msg: "Invalid API-key, IP, or permissions for action." },
        };
        throw err;
      },
      notificarTelegram: async () => {},
      notificarErro: async (_ctx, err) => {
        erroNotificado = err?.message || String(err);
      },
    });

    assert.equal(res.ok, false);
    assert.equal(res.erroPermissao, true);
    assert.ok(res.erro?.includes("Enable Spot & Margin Trading"));
    assert.ok(erroNotificado.includes("Enable Spot & Margin Trading"));
  });
});
