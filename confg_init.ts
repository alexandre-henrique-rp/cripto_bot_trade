import { prisma } from "./src/database/prisma.ts";

const confg_init = async () => {
  try {
    const existente = await prisma.config.findFirst();
    if (existente) {
      console.log("ℹ️ Configuração inicial já existe:", existente.id);
      return existente;
    }

    const save = await prisma.config.create({
      data: {
        symbol: process.env.SYMBOL || "SOLUSDT",
        taxa_min: 0,
        reversal_percent: 5,
        auto_reversal: false,
        cmc_interval_min: 5,
        analysis_window_days: 1,
      },
    });
    console.log("🚀 ~ confg_init ~ save:", save);
    return save;
  } catch (error: any) {
    console.log(error);
    throw error.message || String(error);
  }
};

confg_init();
