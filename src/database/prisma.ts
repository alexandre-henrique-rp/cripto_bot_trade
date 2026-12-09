import { PrismaClient } from "@prisma/client";

/**
 * Instância única (singleton) do PrismaClient compartilhada em todo o processo.
 * Evita múltiplas conexões concorrentes disputando lock de escrita (SQLITE_BUSY) no SQLite.
 */
export const prisma = new PrismaClient();
