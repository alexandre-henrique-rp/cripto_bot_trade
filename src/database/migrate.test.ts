import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import {
  MIGRATION_EARN_FREE,
  MIGRATION_INIT,
  decidirPlanoMigracao,
  executarMigracaoBanco,
  inspecionarBanco,
} from "./migrate.ts";

describe("Sistema de Migrations Seguras do Banco (Prisma + Baseline SQLite)", () => {
  it("deve escolher DEPLOY_DIRETO quando o banco estiver vazio ou já tiver _prisma_migrations", () => {
    const vazio = decidirPlanoMigracao({
      temTabelaMigrations: false,
      tabelasUsuario: [],
      temAssetBalance: false,
      temColunaEarnFree: false,
    });
    assert.equal(vazio.acao, "DEPLOY_DIRETO");
    assert.deepEqual(vazio.migrationsParaResolver, []);

    const gerenciado = decidirPlanoMigracao({
      temTabelaMigrations: true,
      tabelasUsuario: ["Wallet", "AssetBalance"],
      temAssetBalance: true,
      temColunaEarnFree: true,
    });
    assert.equal(gerenciado.acao, "DEPLOY_DIRETO");
    assert.deepEqual(gerenciado.migrationsParaResolver, []);
  });

  it("deve fazer baseline apenas da init quando banco legado tiver AssetBalance sem earnFree", () => {
    const plano = decidirPlanoMigracao({
      temTabelaMigrations: false,
      tabelasUsuario: ["Wallet", "config", "AssetBalance"],
      temAssetBalance: true,
      temColunaEarnFree: false,
    });

    assert.equal(plano.acao, "BASELINE_E_DEPLOY");
    assert.deepEqual(plano.migrationsParaResolver, [MIGRATION_INIT]);
  });

  it("deve fazer baseline completo quando banco já tiver earnFree aplicado via db push", () => {
    const plano = decidirPlanoMigracao({
      temTabelaMigrations: false,
      tabelasUsuario: ["Wallet", "AssetBalance"],
      temAssetBalance: true,
      temColunaEarnFree: true,
    });

    assert.equal(plano.acao, "BASELINE_E_DEPLOY");
    assert.deepEqual(plano.migrationsParaResolver, [
      MIGRATION_INIT,
      MIGRATION_EARN_FREE,
    ]);
  });

  it("deve usar SYNC_LEGADO_E_BASELINE quando banco muito antigo não tiver AssetBalance", () => {
    const plano = decidirPlanoMigracao({
      temTabelaMigrations: false,
      tabelasUsuario: ["Wallet", "sales", "config"],
      temAssetBalance: false,
      temColunaEarnFree: false,
    });

    assert.equal(plano.acao, "SYNC_LEGADO_E_BASELINE");
    assert.deepEqual(plano.migrationsParaResolver, [
      MIGRATION_INIT,
      MIGRATION_EARN_FREE,
    ]);
  });

  it("integração: deve criar todas as tabelas e migrations em um banco SQLite novo", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-mig-novo-"));
    const dbPath = path.join(tmpDir, "novo.db");
    const dbUrl = `file:${dbPath}`;

    try {
      const plano = await executarMigracaoBanco({ databaseUrl: dbUrl });
      assert.equal(plano.acao, "DEPLOY_DIRETO");

      const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
      try {
        const estado = await inspecionarBanco(prisma);
        assert.equal(estado.temTabelaMigrations, true);
        assert.equal(estado.temAssetBalance, true);
        assert.equal(estado.temColunaEarnFree, true);

        const aplicadas = await prisma.$queryRawUnsafe<
          Array<{ migration_name: string }>
        >(
          `SELECT migration_name FROM "_prisma_migrations" ORDER BY migration_name ASC`
        );
        assert.deepEqual(
          aplicadas.map((m) => m.migration_name),
          [MIGRATION_INIT, MIGRATION_EARN_FREE]
        );
      } finally {
        await prisma.$disconnect();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("integração: deve migrar banco legado sem earnFree preservando 100% dos dados existentes", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-mig-legado-"));
    const dbPath = path.join(tmpDir, "legado.db");
    const dbUrl = `file:${dbPath}`;

    try {
      // 1) Cria um banco legado usando exatamente o SQL da migration inicial (sem earnFree e sem _prisma_migrations)
      const initSqlPath = path.join(
        process.cwd(),
        "prisma",
        "migrations",
        MIGRATION_INIT,
        "migration.sql"
      );
      const initSql = fs.readFileSync(initSqlPath, "utf8");
      const comandos = initSql
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean);

      const prismaSetup = new PrismaClient({ datasources: { db: { url: dbUrl } } });
      try {
        for (const cmd of comandos) {
          await prismaSetup.$executeRawUnsafe(cmd);
        }
        // Insere registros reais pré-existentes em Wallet e AssetBalance
        await prismaSetup.$executeRawUnsafe(
          `INSERT INTO "Wallet" ("id", "symbol", "price", "quantity", "usd", "sellPrice") VALUES ('w-1', 'SOLUSDT', 142.5, '0.5000000', 71.25, 1)`
        );
        await prismaSetup.$executeRawUnsafe(
          `INSERT INTO "AssetBalance" ("id", "asset", "spotFree", "spotLocked", "fundingFree", "totalFree", "updatedAt") VALUES ('ab-1', 'USDT', 10.5, 0, 5.0, 15.5, CURRENT_TIMESTAMP)`
        );
      } finally {
        await prismaSetup.$disconnect();
      }

      // 2) Roda o executor seguro de migração
      const plano = await executarMigracaoBanco({ databaseUrl: dbUrl });
      assert.equal(plano.acao, "BASELINE_E_DEPLOY");
      assert.deepEqual(plano.migrationsParaResolver, [MIGRATION_INIT]);

      // 3) Valida schema atualizado + preservação total dos dados legados
      const prismaCheck = new PrismaClient({ datasources: { db: { url: dbUrl } } });
      try {
        const estado = await inspecionarBanco(prismaCheck);
        assert.equal(estado.temTabelaMigrations, true);
        assert.equal(estado.temAssetBalance, true);
        assert.equal(estado.temColunaEarnFree, true);

        const wallets = await prismaCheck.wallet.findMany();
        assert.equal(wallets.length, 1);
        assert.equal(wallets[0].id, "w-1");
        assert.equal(wallets[0].symbol, "SOLUSDT");
        assert.equal(wallets[0].price, 142.5);

        const balances = await prismaCheck.assetBalance.findMany();
        assert.equal(balances.length, 1);
        assert.equal(balances[0].asset, "USDT");
        assert.equal(balances[0].spotFree, 10.5);
        assert.equal(balances[0].fundingFree, 5.0);
        assert.equal(balances[0].earnFree, 0);
      } finally {
        await prismaCheck.$disconnect();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
