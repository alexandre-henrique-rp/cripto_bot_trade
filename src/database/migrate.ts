import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

export const MIGRATION_INIT = "20261110000000_init";
export const MIGRATION_EARN_FREE = "20261209000000_add_earn_free_asset_balance";

export interface EstadoBancoMigracao {
  temTabelaMigrations: boolean;
  tabelasUsuario: string[];
  temAssetBalance: boolean;
  temColunaEarnFree: boolean;
}

export interface PlanoMigracao {
  acao: "DEPLOY_DIRETO" | "BASELINE_E_DEPLOY" | "SYNC_LEGADO_E_BASELINE";
  migrationsParaResolver: string[];
  motivo: string;
}

/**
 * Decide a estratégia segura de migração para SQLite:
 * - Banco novo ou já gerenciado pelo Prisma Migrate -> `migrate deploy` direto.
 * - Banco legado criado anteriormente via `db push` (sem `_prisma_migrations`):
 *   faz baseline preservando 100% dos dados e aplica apenas o que faltar.
 */
export function decidirPlanoMigracao(
  estado: EstadoBancoMigracao
): PlanoMigracao {
  if (estado.temTabelaMigrations || estado.tabelasUsuario.length === 0) {
    return {
      acao: "DEPLOY_DIRETO",
      migrationsParaResolver: [],
      motivo: estado.temTabelaMigrations
        ? "Banco já gerenciado pelo Prisma Migrate."
        : "Banco novo/vazio; aplicando todas as migrations do zero.",
    };
  }

  if (!estado.temAssetBalance) {
    return {
      acao: "SYNC_LEGADO_E_BASELINE",
      migrationsParaResolver: [MIGRATION_INIT, MIGRATION_EARN_FREE],
      motivo:
        "Banco legado antigo (sem tabela AssetBalance) detectado; sincronizando tabelas faltantes sem perda de dados e registrando baseline.",
    };
  }

  if (!estado.temColunaEarnFree) {
    return {
      acao: "BASELINE_E_DEPLOY",
      migrationsParaResolver: [MIGRATION_INIT],
      motivo:
        "Banco legado anterior ao Simple Earn detectado; marcando migration inicial e aplicando coluna earnFree.",
    };
  }

  return {
    acao: "BASELINE_E_DEPLOY",
    migrationsParaResolver: [MIGRATION_INIT, MIGRATION_EARN_FREE],
    motivo:
      "Banco já atualizado via db push detectado; registrando baseline das migrations existentes sem alterar dados.",
  };
}

/**
 * Inspeciona as tabelas e colunas atuais do banco SQLite.
 */
export async function inspecionarBanco(
  prismaClient: PrismaClient
): Promise<EstadoBancoMigracao> {
  const tabelasRows = await prismaClient.$queryRawUnsafe<Array<{ name: string }>>(
    `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`
  );
  const nomes = tabelasRows.map((r) => r.name);
  const temTabelaMigrations = nomes.includes("_prisma_migrations");
  const tabelasUsuario = nomes.filter((n) => n !== "_prisma_migrations");
  const temAssetBalance = nomes.includes("AssetBalance");

  let temColunaEarnFree = false;
  if (temAssetBalance) {
    const colunas = await prismaClient.$queryRawUnsafe<Array<{ name: string }>>(
      `PRAGMA table_info("AssetBalance")`
    );
    temColunaEarnFree = colunas.some((c) => c.name === "earnFree");
  }

  return {
    temTabelaMigrations,
    tabelasUsuario,
    temAssetBalance,
    temColunaEarnFree,
  };
}

function executarPrismaCli(
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv
): void {
  const localBin = path.join(cwd, "node_modules", ".bin", "prisma");
  const temLocalBin = fs.existsSync(localBin);
  const comando = temLocalBin ? localBin : "npx";
  const argumentos = temLocalBin ? args : ["prisma", ...args];

  execFileSync(comando, argumentos, {
    cwd,
    env,
    stdio: "inherit",
  });
}

function criarPrismaParaUrl(databaseUrl?: string): PrismaClient {
  if (databaseUrl) {
    return new PrismaClient({
      datasources: { db: { url: databaseUrl } },
    });
  }
  return new PrismaClient();
}

/**
 * Executa a migração do banco com baseline automático para bancos legados
 * e valida ao final que `AssetBalance.earnFree` existe.
 */
export async function executarMigracaoBanco(
  opcoes: { databaseUrl?: string; cwd?: string } = {}
): Promise<PlanoMigracao> {
  const cwd = opcoes.cwd ?? process.cwd();
  const databaseUrl = opcoes.databaseUrl ?? process.env.DATABASE_URL;
  const envCli: NodeJS.ProcessEnv = {
    ...process.env,
    ...(databaseUrl ? { DATABASE_URL: databaseUrl } : {}),
  };

  let estado: EstadoBancoMigracao;
  const prismaInspecao = criarPrismaParaUrl(databaseUrl);
  try {
    estado = await inspecionarBanco(prismaInspecao);
  } finally {
    await prismaInspecao.$disconnect();
  }

  const plano = decidirPlanoMigracao(estado);
  console.log(`🗄️ [Migrate] ${plano.motivo} (ação=${plano.acao})`);

  if (plano.acao === "SYNC_LEGADO_E_BASELINE") {
    executarPrismaCli(["db", "push", "--skip-generate"], cwd, envCli);
    for (const mig of plano.migrationsParaResolver) {
      executarPrismaCli(["migrate", "resolve", "--applied", mig], cwd, envCli);
    }
    executarPrismaCli(["migrate", "deploy"], cwd, envCli);
  } else if (plano.acao === "BASELINE_E_DEPLOY") {
    for (const mig of plano.migrationsParaResolver) {
      executarPrismaCli(["migrate", "resolve", "--applied", mig], cwd, envCli);
    }
    executarPrismaCli(["migrate", "deploy"], cwd, envCli);
  } else {
    executarPrismaCli(["migrate", "deploy"], cwd, envCli);
  }

  // Validação pós-migração garantindo que a coluna earnFree está presente.
  const prismaValidacao = criarPrismaParaUrl(databaseUrl);
  try {
    const estadoFinal = await inspecionarBanco(prismaValidacao);
    if (!estadoFinal.temAssetBalance || !estadoFinal.temColunaEarnFree) {
      throw new Error(
        "Validação pós-migração falhou: tabela AssetBalance ou coluna earnFree ausente."
      );
    }
  } finally {
    await prismaValidacao.$disconnect();
  }

  console.log("✅ [Migrate] Banco de dados atualizado e validado com sucesso.");
  return plano;
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  executarMigracaoBanco().catch((err) => {
    console.error("❌ [Migrate] Falha ao migrar banco de dados:", err);
    process.exit(1);
  });
}
