import { httpGet } from "../lib/http.ts";
import { getBinanceCredentials } from "../config/vault.ts";
import { notificarErroTelegram } from "../sms/notificacoes.ts";
import {
  assinarQueryBinance,
  executarComRetryTimestamp,
  obterTimestampBinance,
} from "./binanceAuth.ts";

export default async function getSpotWallet() {
  const { apiKey, secretKey, apiUrl: baseUrl } = getBinanceCredentials();

  try {
    const response = await executarComRetryTimestamp(async () => {
      const signedQs = assinarQueryBinance(
        {
          timestamp: obterTimestampBinance(),
          recvWindow: 60000,
        },
        secretKey
      );
      return httpGet(`${baseUrl}/v3/account?${signedQs}`, {
        headers: { "X-MBX-APIKEY": apiKey },
      });
    }, baseUrl);

    const responseData = {
      ...response.data,
      //trazer o balance que o free for maior que 0.00000000 (ou locked > 0)
      balances: response.data.balances.filter(
        (balance: any) =>
          parseFloat(balance.free) > 0.0 || parseFloat(balance.locked) > 0.0
      ),
    };

    return responseData;
  } catch (error: any) {
    console.error(
      "Erro ao consultar o saldo:",
      error.response?.data || error.message
    );
    await notificarErroTelegram("Consulta Saldo Spot Binance", error);
    throw error;
  }
}
