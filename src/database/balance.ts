import { prisma as Prisma } from "./prisma.ts";
import { truncar7Casas } from "../lib/symbol.ts";

export interface SaldoAtivoInput {
  asset: string;
  spotFree: number;
  spotLocked?: number;
  fundingFree: number;
  earnFree?: number;
}

export interface SaldoAtivoRegistro {
  id: string;
  asset: string;
  spotFree: number;
  spotLocked: number;
  fundingFree: number;
  earnFree: number;
  totalFree: number;
  updatedAt: Date;
  createdAt: Date;
}

/**
 * Persiste (upsert) o saldo consolidado de um ativo no banco SQLite
 * separando Spot (livre e em ordem), Simple Earn e Fundos, sempre com 7 casas decimais.
 */
export async function salvarSaldoAtivo(
  input: SaldoAtivoInput
): Promise<SaldoAtivoRegistro> {
  const asset = (input.asset || "").trim().toUpperCase();
  const spotFree = truncar7Casas(input.spotFree);
  const spotLocked = truncar7Casas(input.spotLocked ?? 0);
  const fundingFree = truncar7Casas(input.fundingFree);
  const earnFree = truncar7Casas(input.earnFree ?? 0);
  const totalFree = truncar7Casas(spotFree + fundingFree + earnFree);

  return Prisma.assetBalance.upsert({
    where: { asset },
    create: {
      asset,
      spotFree,
      spotLocked,
      fundingFree,
      earnFree,
      totalFree,
    },
    update: {
      spotFree,
      spotLocked,
      fundingFree,
      earnFree,
      totalFree,
    },
  });
}

/**
 * Atualiza simultaneamente no banco os saldos de USDT e da moeda base do par
 * (ex: SOLUSDT -> salva USDT e SOL).
 */
export async function salvarSaldosPar(
  symbol: string,
  usdt: Omit<SaldoAtivoInput, "asset">,
  cripto: Omit<SaldoAtivoInput, "asset">
): Promise<{ usdt: SaldoAtivoRegistro; cripto: SaldoAtivoRegistro }> {
  const moeda = (symbol || "SOLUSDT").trim().toUpperCase().replace(/USDT$/i, "");
  const [resUsdt, resCripto] = await Promise.all([
    salvarSaldoAtivo({ asset: "USDT", ...usdt }),
    salvarSaldoAtivo({ asset: moeda, ...cripto }),
  ]);
  return { usdt: resUsdt, cripto: resCripto };
}

/**
 * Busca no banco o último saldo registrado de um ativo.
 */
export async function obterSaldoBanco(
  asset: string
): Promise<SaldoAtivoRegistro | null> {
  const normalizado = (asset || "").trim().toUpperCase();
  if (!normalizado) return null;
  return Prisma.assetBalance.findUnique({ where: { asset: normalizado } });
}

/**
 * Busca no banco os últimos saldos registrados para USDT e para a cripto do par.
 */
export async function obterSaldosParBanco(symbol: string): Promise<{
  usdt: SaldoAtivoRegistro | null;
  cripto: SaldoAtivoRegistro | null;
}> {
  const moeda = (symbol || "SOLUSDT").trim().toUpperCase().replace(/USDT$/i, "");
  const [usdt, cripto] = await Promise.all([
    obterSaldoBanco("USDT"),
    obterSaldoBanco(moeda),
  ]);
  return { usdt, cripto };
}
