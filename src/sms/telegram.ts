import https from "node:https";
import { Telegraf } from "telegraf";
import { getTelegramCredentials } from "../config/vault.ts";

let botInstance: Telegraf | null = null;

// Agent HTTPS forçando IPv4 (family: 4) para não travar em containers Docker sem IPv6.
const telegramAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 10000,
  family: 4,
});

function obterBot(): Telegraf | null {
  if (!botInstance) {
    const { botToken } = getTelegramCredentials();
    if (!botToken) return null;
    botInstance = new Telegraf(botToken, {
      telegram: {
        agent: telegramAgent,
      },
    });
  }
  return botInstance;
}

export default async function AlertTele(msg: string) {
  try {
    const { chatId } = getTelegramCredentials();
    const bot = obterBot();
    if (!bot || !chatId) return;
    await bot.telegram.sendMessage(chatId, msg);
  } catch (error) {
    console.log(error);
  }
}
