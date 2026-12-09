import { prisma as Prisma } from "./prisma.ts";

/**
 * Salva uma leitura de preço no histórico.
 */
export async function savePriceHistory(
  symbol: string,
  price: number,
  source: string = "coinmarketcap"
) {
  return Prisma.priceHistory.create({
    data: { symbol, price, source },
  });
}

/**
 * Busca os preços de um símbolo dentro da janela de análise (em dias),
 * ordenados do mais antigo para o mais recente.
 *
 * @param symbol Símbolo (ex: "ETHUSDT").
 * @param windowDays Janela em dias (1 a 5).
 */
export async function getPriceHistory(
  symbol: string,
  windowDays: number
): Promise<{ price: number; createdAt: Date }[]> {
  const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
  const rows = await Prisma.priceHistory.findMany({
    where: { symbol, createdAt: { gte: since } },
    orderBy: { createdAt: "asc" },
    select: { price: true, createdAt: true },
  });
  return rows;
}

/**
 * Remove registros de histórico mais antigos que `diasRetencao` dias
 * para evitar crescimento indefinido do banco SQLite.
 */
export async function limparHistoricoAntigo(
  diasRetencao: number = 7
): Promise<number> {
  const corte = new Date(Date.now() - diasRetencao * 24 * 60 * 60 * 1000);
  const res = await Prisma.priceHistory.deleteMany({
    where: { createdAt: { lt: corte } },
  });
  return res.count;
}
