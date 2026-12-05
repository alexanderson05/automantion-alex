import { telegramAccounts } from "../config/accounts";
import { handleUpdate, retryResponse, type Env } from "../handlers/business";
import { parseUpdate } from "./types";

const MAX_BODY_BYTES = 512 * 1_024;
const secretPattern = /^[A-Za-z0-9_-]{1,256}$/u;

async function authenticated(provided: string | null, expected: string) {
  if (!provided || !secretPattern.test(provided)) return false;
  const encoder = new TextEncoder();
  const [actualHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(actualHash, expectedHash);
}

export async function webhook(request: Request, env: Env): Promise<Response> {
  if (!secretPattern.test(env.TELEGRAM_WEBHOOK_SECRET ?? "")) return retryResponse();
  if (!await authenticated(request.headers.get("X-Telegram-Bot-Api-Secret-Token"), env.TELEGRAM_WEBHOOK_SECRET)) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (!/^application\/json(?:\s*;|$)/iu.test(request.headers.get("content-type") ?? "")) {
    return new Response("Unsupported media type", { status: 415 });
  }
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    return new Response("Payload too large", { status: 413 });
  }
  if (!/^\d+:[A-Za-z0-9_-]+$/u.test(env.TELEGRAM_BOT_TOKEN ?? "")) return retryResponse();
  const accounts = telegramAccounts(env);
  if (!accounts) return retryResponse();

  const reader = request.body?.getReader();
  if (!reader) return new Response("Invalid update", { status: 400 });
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let received = 0;
  let body = "";
  let payload: unknown;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return new Response("Payload too large", { status: 413 });
      }
      body += decoder.decode(value, { stream: true });
    }
    payload = JSON.parse(body + decoder.decode());
  } catch {
    return new Response("Invalid update", { status: 400 });
  } finally {
    reader.releaseLock();
  }
  const update = parseUpdate(payload);
  if (!update) return new Response("Invalid update", { status: 400 });
  try {
    return await handleUpdate(update, env, accounts);
  } catch {
    console.error("Webhook processing failed");
    return retryResponse();
  }
}
