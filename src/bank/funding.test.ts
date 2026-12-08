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

function criarSaldosMock(
  spotUsdt: number,
  fundosUsdt: number,
  spotSol: number,
  fundosSol: number
): SaldosConsolidados {
  return {
    symbol: "SOLUSDT",
    moeda: "SOL",
    usdt: {
      spotFree: spotUsdt,
      spotLocked: 0,
      fundingFree: fundosUsdt,
      totalFree: Number((spotUsdt + fundosUsdt).toFixed(7)),
    },
    cripto: {
      spotFree: spotSol,
      spotLocked: 0,
      fundingFree: fundosSol,
      totalFree: Number((spotSol + fundosSol).toFixed(7)),
    },
    spotBalances: [],
    fundingBalances: [],
  };
}

describe("Carteira de Fundos e Resgate Automático (Funding -> Spot)", () => {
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

  it("deve consultar Spot e Fundos e salvar saldos com 7 casas no banco", async () => {
    let salvoNoBanco: any = null;
    const res = await consultarESalvarSaldos("SOLUSDT", {
      fetchSpot: async () => ({
        balances: [
          { asset: "USDT", free: "10.12345678", locked: "0" },
          { asset: "SOL", free: "0.12345678", locked: "0.00000015" },
        ],
      }),
      fetchFunding: async () => [
        { asset: "USDT", free: "5.00000019" },
        { asset: "SOL", free: "0.50000009" },
      ],
      salvarNoBanco: async (symbol, usdt, cripto) => {
        salvoNoBanco = { symbol, usdt, cripto };
        return {} as any;
      },
    });

    assert.equal(res.usdt.spotFree, 10.1234567);
    assert.equal(res.usdt.fundingFree, 5.0000001);
    assert.equal(res.usdt.totalFree, 15.1234568);
    assert.equal(res.cripto.spotFree, 0.1234567);
    assert.equal(res.cripto.spotLocked, 0.0000001);
    assert.equal(res.cripto.fundingFree, 0.5);
    assert.equal(salvoNoBanco.symbol, "SOLUSDT");
  });

  it("não deve transferir de Fundos quando o Spot já tiver saldo suficiente", async () => {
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
