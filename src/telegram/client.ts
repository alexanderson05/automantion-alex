import { mainKeyboard } from "../config/messages";
import { parseConnection, positiveId, record } from "./types";

export const API_TIMEOUT_MS = 8_000;

export class TelegramError extends Error {
  constructor(readonly code: number, readonly retryAfter?: number) {
    super(`telegram_${code}`);
  }
}

export class TelegramClient {
  constructor(private readonly token: string) {}

  private async call(method: string, body: object): Promise<unknown> {
    let response: Response;
    let data: Record<string, unknown> | undefined;
    try {
      response = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      });
      if (response.status < 300 || response.status >= 400) {
        data = record(await response.json().catch(() => undefined));
      }
    } catch {
      throw new TelegramError(0);
    }
    if (response.ok && data?.ok === true) return data.result;
    if (response.status === 429 || (data?.ok === false && data.error_code === 429)) {
      const retryAfter = record(data?.parameters)?.retry_after;
      const headerDelay = Number(response.headers.get("retry-after"));
      throw new TelegramError(429, positiveId(retryAfter) ? retryAfter : positiveId(headerDelay) ? headerDelay : 30);
    }
    if (data?.ok === false && typeof data.error_code === "number"
      && Number.isInteger(data.error_code) && data.error_code >= 400 && data.error_code < 600) {
      throw new TelegramError(data.error_code);
    }
    // A proxy or invalid response may have lost Telegram's delivery confirmation.
    throw new TelegramError(response.status >= 500 ? response.status : 0);
  }

  async connection(id: string) {
    const connection = parseConnection(await this.call("getBusinessConnection", { business_connection_id: id }));
    if (!connection || connection.id !== id) throw new TelegramError(0);
    return connection;
  }

  async send(connectionId: string, chatId: number, text: string, mainUsername: string) {
    const result = record(await this.call("sendMessage", {
      business_connection_id: connectionId,
      chat_id: chatId,
      text,
      reply_markup: mainKeyboard(mainUsername),
    }));
    if (!result || !positiveId(result.message_id)) throw new TelegramError(0);
  }
}
