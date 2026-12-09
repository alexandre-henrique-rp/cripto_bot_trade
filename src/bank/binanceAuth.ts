import crypto from "node:crypto";
import { httpGet } from "../lib/http.ts";

let clockOffsetMs = 0;

/**
 * Converte uma URL de API (ex: https://api.binance.com/api) para a base SAPI
 * (ex: https://api.binance.com).
 */
export function extrairBaseSapi(apiUrl?: string): string {
  const fallback = "https://api.binance.com";
  if (!apiUrl || !apiUrl.trim()) return fallback;
  try {
    return new URL(apiUrl.trim()).origin || fallback;
  } catch {
    return fallback;
  }
}

/**
 * Monta query string em ordem determinística e assina com HMAC-SHA256.
 */
export function assinarQueryBinance(
  params: Record<string, string | number | boolean | undefined>,
  secretKey: string
): string {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) {
      search.append(k, String(v));
    }
  }
  const qs = search.toString();
  const signature = crypto
    .createHmac("sha256", secretKey)
    .update(qs)
    .digest("hex");
  return `${qs}&signature=${signature}`;
}

/**
 * Retorna o timestamp atual ajustado pelo offset de relógio da Binance.
 */
export function obterTimestampBinance(): number {
  return Date.now() + clockOffsetMs;
}

/**
 * Permite ajustar/resetar o offset em testes unitários.
 */
export function setClockOffsetBinance(offsetMs: number): void {
  clockOffsetMs = Number.isFinite(offsetMs) ? offsetMs : 0;
}

/**
 * Consulta GET /v3/time na Binance para sincronizar o offset local de relógio.
 */
export async function sincronizarRelogioBinance(
  apiUrl?: string
): Promise<number> {
  const baseUrl = apiUrl?.trim()
    ? apiUrl.trim().replace(/\/+$/, "")
    : "https://api.binance.com/api";
  try {
    const antes = Date.now();
    const res = await httpGet<{ serverTime?: number }>(`${baseUrl}/v3/time`, {
      timeout: 8000,
    });
    const depois = Date.now();
    const serverTime = Number(res?.data?.serverTime);
    if (Number.isFinite(serverTime) && serverTime > 0) {
      const localEstimado = Math.round((antes + depois) / 2);
      clockOffsetMs = serverTime - localEstimado;
    }
  } catch {
    // Mantém offset atual caso a consulta de hora falhe temporariamente.
  }
  return clockOffsetMs;
}

/**
 * Identifica erro de sincronia de timestamp da Binance (-1021).
 */
export function isErroTimestampBinance(error: any): boolean {
  const code = error?.response?.data?.code;
  const msg = String(
    error?.response?.data?.msg || error?.message || ""
  ).toLowerCase();
  return code === -1021 || msg.includes("-1021") || msg.includes("timestamp");
}

/**
 * Identifica erro de permissão/chave da API da Binance.
 */
export function isErroPermissaoBinance(error: any): boolean {
  const status = error?.response?.status;
  const code = error?.response?.data?.code;
  const msg = String(
    error?.response?.data?.msg || error?.message || ""
  ).toLowerCase();

  return (
    status === 401 ||
    status === 403 ||
    code === -1002 ||
    code === -2015 ||
    msg.includes("permissions") ||
    msg.includes("invalid api-key")
  );
}

/**
 * Executa uma chamada autenticada da Binance com retry automático em caso de
 * dessincronia de relógio (-1021), sincronizando o serverTime antes da retentativa.
 */
export async function executarComRetryTimestamp<T>(
  fn: () => Promise<T>,
  apiUrl?: string,
  sincronizar: (url?: string) => Promise<number> = sincronizarRelogioBinance
): Promise<T> {
  try {
    return await fn();
  } catch (error: any) {
    if (isErroTimestampBinance(error)) {
      await sincronizar(apiUrl);
      return await fn();
    }
    throw error;
  }
}
