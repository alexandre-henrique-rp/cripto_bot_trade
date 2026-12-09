import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  assinarQueryBinance,
  consultarESalvarSaldos,
  extrairBaseSapi,
  extrairSaldoAtivo,
  garantirSaldoNoSpot,
  type SaldosConsolidados,
} from "./funding.ts";
import { parsearPosicoesEarnFlexible } from "./earn.ts";

function criarSaldosMock(
  spotUsdt: number,
  fundosUsdt: number,
  spotSol: number,
  fundosSol: number,
  earnUsdt: number = 0,
  earnSol: number = 0
): SaldosConsolidados {
  const earnPositions = parsearPosicoesEarnFlexible([
    ...(earnUsdt > 0
      ? [
          {
            asset: "USDT",
            productId: "USDT001",
            totalAmount: String(earnUsdt),
            collateralAmount: "0",
            canRedeem: true,
            autoSubscribe: true,
          },
        ]
      : []),
    ...(earnSol > 0
      ? [
          {
            asset: "SOL",
            productId: "SOL001",
            totalAmount: String(earnSol),
            collateralAmount: "0",
            canRedeem: true,
            autoSubscribe: true,
          },
        ]
      : []),
  ]);

  return {
    symbol: "SOLUSDT",
    moeda: "SOL",
    usdt: {
      spotFree: spotUsdt,
      spotLocked: 0,
      fundingFree: fundosUsdt,
      earnFree: earnUsdt,
      totalFree: Number((spotUsdt + fundosUsdt + earnUsdt).toFixed(7)),
    },
    cripto: {
      spotFree: spotSol,
      spotLocked: 0,
      fundingFree: fundosSol,
      earnFree: earnSol,
      totalFree: Number((spotSol + fundosSol + earnSol).toFixed(7)),
    },
    spotBalances: [],
    fundingBalances: [],
    earnPositions,
  };
}

describe("Carteiras Spot + Simple Earn + Fundos e Resgate Automático", () => {
  it("deve extrair corretamente a URL base para endpoints SAPI", () => {
    assert.equal(
      extrairBaseSapi("https://api.binance.com/api"),
      "https://api.binance.com"
    );
    assert.equal(
      extrairBaseSapi("https://testnet.binance.vision/api/v3"),
      "https://testnet.binance.vision"
    );
    assert.equal(extrairBaseSapi(undefined), "https://api.binance.com");
  });

  it("deve assinar query string HMAC-SHA256 de forma determinística", () => {
    const secret = "segredo_teste";
    const qs = assinarQueryBinance(
      { symbol: "SOLUSDT", timestamp: 1700000000000 },
      secret
    );
    const esperadoSig = crypto
      .createHmac("sha256", secret)
      .update("symbol=SOLUSDT&timestamp=1700000000000")
      .digest("hex");

    assert.equal(
      qs,
      `symbol=SOLUSDT&timestamp=1700000000000&signature=${esperadoSig}`
    );
  });

  it("deve extrair saldos truncados com precisão de 7 casas decimais", () => {
    const balances = [
      { asset: "SOL", free: "0.123456789", locked: "0.00000019" },
      { asset: "USDT", free: "15.12345678" },
    ];
    assert.deepEqual(extrairSaldoAtivo(balances, "SOL"), {
      free: 0.1234567,
      locked: 0.0000001,
    });
    assert.deepEqual(extrairSaldoAtivo(balances, "usdt"), {
      free: 15.1234567,
      locked: 0,
    });
    assert.deepEqual(extrairSaldoAtivo(balances, "BTC"), {
      free: 0,
      locked: 0,
    });
  });

  it("deve consultar Spot, Simple Earn e Fundos (cenário real do print) e salvar no banco", async () => {
    let salvoNoBanco: any = null;
    const res = await consultarESalvarSaldos("SOLUSDT", {
      fetchSpot: async () => ({
        balances: [],
      }),
      fetchFunding: async () => [],
      fetchEarn: async () =>
        parsearPosicoesEarnFlexible([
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
            collateralAmount: "0",
            canRedeem: true,
            autoSubscribe: true,
          },
        ]),
      salvarNoBanco: async (symbol, usdt, cripto) => {
        salvoNoBanco = { symbol, usdt, cripto };
        return {} as any;
      },
    });

    assert.equal(res.usdt.spotFree, 0);
    assert.equal(res.usdt.earnFree, 20.1531618);
    assert.equal(res.usdt.totalFree, 20.1531618);
    assert.equal(res.usdt.autoSubscribe, true);
    assert.equal(res.cripto.earnFree, 0.0067474);
    assert.equal(res.cripto.totalFree, 0.0067474);
    assert.equal(salvoNoBanco.symbol, "SOLUSDT");
    assert.equal(salvoNoBanco.usdt.earnFree, 20.1531618);
  });

  it("não deve transferir de Fundos quando o Spot já tiver saldo suficiente e consolidarTudo for false", async () => {
    let transferencias = 0;
    let consultas = 0;

    const res = await garantirSaldoNoSpot("USDT", 5, "SOLUSDT", {
      consultar: async () => {
        consultas++;
        return criarSaldosMock(12.5, 8.0, 0, 0);
      },
      transferir: async () => {
        transferencias++;
        return { ok: true, quantidadeTransferida: 0 };
      },
      aguardarMs: async () => {},
    });

    assert.equal(consultas, 1);
    assert.equal(transferencias, 0);
    assert.equal(res.disponivelNoSpot, 12.5);
    assert.equal(res.resgatouDeFundos, false);
    assert.equal(res.fundingRestante, 8.0);
  });

  it("deve resgatar automaticamente do Simple Earn para Spot quando Spot estiver zerado", async () => {
    let consultas = 0;
    let ativoResgatado = "";

    const res = await garantirSaldoNoSpot("USDT", 5, "SOLUSDT", {
      consultar: async () => {
        consultas++;
        if (consultas === 1) {
          return criarSaldosMock(0, 0, 0, 0, 20.1531618, 0.0067474);
        }
        return criarSaldosMock(20.1531618, 0, 0, 0, 0, 0.0067474);
      },
      resgatarEarn: async (asset, positions) => {
        ativoResgatado = asset;
        assert.equal(positions.length, 1);
        return { ok: true, quantidadeResgatada: 20.1531618, redeemIds: [1] };
      },
      aguardarMs: async () => {},
      consolidarTudo: true,
    });

    assert.equal(consultas, 2);
    assert.equal(ativoResgatado, "USDT");
    assert.equal(res.resgatouDeEarn, true);
    assert.equal(res.quantidadeResgatadaEarn, 20.1531618);
    assert.equal(res.disponivelNoSpot, 20.1531618);
    assert.equal(res.earnRestante, 0);
  });

  it("deve resgatar de Fundos para Spot quando Spot estiver zerado e atualizar o banco", async () => {
    let consultas = 0;
    let ativoTransferido = "";
    let qtdTransferida = 0;

    const res = await garantirSaldoNoSpot("SOL", 0.08, "SOLUSDT", {
      consultar: async () => {
        consultas++;
        if (consultas === 1) {
          return criarSaldosMock(0, 0, 0, 0.2500001);
        }
        return criarSaldosMock(0, 0, 0.2500001, 0);
      },
      transferir: async (asset, qtd) => {
        ativoTransferido = asset;
        qtdTransferida = qtd;
        return { ok: true, quantidadeTransferida: qtd };
      },
      aguardarMs: async () => {},
    });

    assert.equal(consultas, 2);
    assert.equal(ativoTransferido, "SOL");
    assert.equal(qtdTransferida, 0.2500001);
    assert.equal(res.resgatouDeFundos, true);
    assert.equal(res.disponivelNoSpot, 0.2500001);
    assert.equal(res.fundingRestante, 0);
  });

  it("deve consolidar Spot + Earn quando consolidarTudo=true e Spot tiver parte do saldo", async () => {
    let consultas = 0;
    let resgatesEarn = 0;

    const res = await garantirSaldoNoSpot("USDT", 5, "SOLUSDT", {
      consultar: async () => {
        consultas++;
        if (consultas === 1) {
          return criarSaldosMock(10.0, 0, 0, 0, 15.0, 0);
        }
        return criarSaldosMock(25.0, 0, 0, 0, 0, 0);
      },
      resgatarEarn: async () => {
        resgatesEarn++;
        return { ok: true, quantidadeResgatada: 15.0, redeemIds: [99] };
      },
      aguardarMs: async () => {},
      consolidarTudo: true,
    });

    assert.equal(resgatesEarn, 1);
    assert.equal(res.resgatouDeEarn, true);
    assert.equal(res.disponivelNoSpot, 25.0);
  });

  it("não deve tentar resgatar poeira insuficiente (ex: 0.0067474 SOL no Earn)", async () => {
    let resgates = 0;

    const res = await garantirSaldoNoSpot("SOL", 0.08, "SOLUSDT", {
      consultar: async () => criarSaldosMock(0, 0, 0, 0, 0, 0.0067474),
      resgatarEarn: async () => {
        resgates++;
        return { ok: true, quantidadeResgatada: 0.0067474, redeemIds: [1] };
      },
      aguardarMs: async () => {},
      consolidarTudo: true,
    });

    assert.equal(resgates, 0);
    assert.equal(res.resgatouDeEarn, false);
    assert.equal(res.disponivelNoSpot, 0);
    assert.equal(res.earnRestante, 0.0067474);
  });

  it("não deve bloquear operação quando Spot já atende ao mínimo e resgate complementar no Earn falhar", async () => {
    const res = await garantirSaldoNoSpot("SOL", 0.08, "SOLUSDT", {
      consultar: async () => criarSaldosMock(0, 0, 0.5, 0, 0, 0.0067474),
      resgatarEarn: async () => ({
        ok: false,
        quantidadeResgatada: 0,
        redeemIds: [],
        erro: "Mínimo de resgate não atingido",
      }),
      aguardarMs: async () => {},
      consolidarTudo: true,
    });

    assert.equal(res.disponivelNoSpot, 0.5);
    assert.equal(res.erroResgate, undefined);
  });

  it("não deve tentar transferir quando não houver saldo suficiente nem em Spot nem em Fundos", async () => {
    let transferencias = 0;

    const res = await garantirSaldoNoSpot("USDT", 5, "SOLUSDT", {
      consultar: async () => criarSaldosMock(1.0, 2.0, 0, 0),
      transferir: async () => {
        transferencias++;
        return { ok: true, quantidadeTransferida: 2.0 };
      },
      aguardarMs: async () => {},
    });

    assert.equal(transferencias, 0);
    assert.equal(res.resgatouDeFundos, false);
    assert.equal(res.disponivelNoSpot, 1.0);
    assert.equal(res.fundingRestante, 2.0);
  });

  it("deve retornar erroResgate e preservar fundingRestante se a transferência falhar por permissão", async () => {
    const res = await garantirSaldoNoSpot("SOL", 0.08, "SOLUSDT", {
      consultar: async () => criarSaldosMock(0, 0, 0, 0.5),
      transferir: async () => ({
        ok: false,
        quantidadeTransferida: 0,
        erro: "Permissão insuficiente (Enable Universal Transfer)",
        erroPermissao: true,
      }),
      aguardarMs: async () => {},
    });

    assert.equal(res.resgatouDeFundos, false);
    assert.equal(res.disponivelNoSpot, 0);
    assert.equal(res.fundingRestante, 0.5);
    assert.ok(res.erroResgate?.includes("Permissão insuficiente"));
  });
});
