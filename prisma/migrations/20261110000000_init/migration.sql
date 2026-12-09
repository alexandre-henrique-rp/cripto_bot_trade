-- CreateTable
CREATE TABLE IF NOT EXISTS "Wallet" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "symbol" TEXT,
    "price" REAL,
    "quantity" TEXT,
    "usd" REAL,
    "sellPrice" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "sales" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "symbol" TEXT,
    "lucro" TEXT,
    "valor_recebido" TEXT,
    "valor_investido" TEXT,
    "quantidade" TEXT,
    "price_compra" TEXT,
    "price_venda" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "config" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "symbol" TEXT,
    "taxa_min" REAL,
    "reversal_percent" REAL DEFAULT 5,
    "auto_reversal" BOOLEAN NOT NULL DEFAULT false,
    "cmc_api_key" TEXT,
    "cmc_interval_min" INTEGER DEFAULT 5,
    "analysis_window_days" INTEGER DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "priceHistory" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "symbol" TEXT NOT NULL,
    "price" REAL NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'coinmarketcap',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "monitorState" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "phase" TEXT NOT NULL DEFAULT 'IDLE',
    "extremePrice" REAL,
    "lastPrice" REAL,
    "updatedAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "ErrorNotification" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "message" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AssetBalance" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "asset" TEXT NOT NULL,
    "spotFree" REAL NOT NULL DEFAULT 0,
    "spotLocked" REAL NOT NULL DEFAULT 0,
    "fundingFree" REAL NOT NULL DEFAULT 0,
    "totalFree" REAL NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "priceHistory_symbol_createdAt_idx" ON "priceHistory"("symbol", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AssetBalance_asset_key" ON "AssetBalance"("asset");
