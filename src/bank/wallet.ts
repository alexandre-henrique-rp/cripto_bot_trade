import { httpGet } from "../lib/http.ts";
import { getBinanceCredentials } from "../config/vault.ts";
import { saveErrorNotification } from "../database/errorNotification.ts";
import AlertTele from "../sms/telegram.ts";
import {
  assinarQueryBinance,
  executarComRetryTimestamp,
  extrairBaseSapi,
  obterTimestampBinance,
} from "./binanceAuth.ts";


/**
 * Consultar o saldo de uma criptomoeda.
 *
 * @returns {Promise<any>} - A promise que resolve para os dados da API.
 * @throws {Error} - Se a requisição à API falhar.
 *
 */
export default async function getWalletBalance(): Promise<any> {
  const { apiKey, secretKey, apiUrl } = getBinanceCredentials();
  const baseUrl = extrairBaseSapi(apiUrl);

  try {
    const response = await executarComRetryTimestamp(async () => {
      const signedQs = assinarQueryBinance(
        {
          timestamp: obterTimestampBinance(),
          recvWindow: 60000,
        },
        secretKey
      );
      return httpGet(`${baseUrl}/sapi/v1/asset/wallet/balance?${signedQs}`, {
        headers: { "X-MBX-APIKEY": apiKey },
      });
    }, apiUrl);

    return response.data;
  } catch (error: any) {
    console.error(
      "Erro ao consultar o saldo:",
      error.response?.data || error.message
    );
    await saveErrorNotification(error.message || String(error));
    // (Opcional) Notifica via Telegram ou outro canal de alerta
    await AlertTele(`❌ Erro ao consultar saldo:
${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
};


