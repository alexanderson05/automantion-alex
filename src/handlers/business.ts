import type { TelegramAccounts } from "../config/accounts";
import { formatMessage } from "../config/messages";
import { Repository, type ChatKey } from "../database/repository";
import { chooseReply, DAY_MS } from "../services/auto-reply";
import { API_TIMEOUT_MS, TelegramClient, TelegramError } from "../telegram/client";
import { parseUpdate, type BusinessConnection } from "../telegram/types";

const MAX_FUTURE_SKEW_MS = 60_000;

export interface Env {
  DB: D1Database;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  TELEGRAM_BACKUP_USERNAME?: string;
  TELEGRAM_MAIN_USERNAME?: string;
  TELEGRAM_OWNER_ID?: string;
}

export function retryResponse(retryAt = Date.now() + 1_000) {
  return new Response("Retry later", {
    status: 503,
    headers: { "retry-after": String(Math.max(1, Math.ceil((retryAt - Date.now()) / 1_000))) },
  });
}

function isBackup(connection: BusinessConnection, accounts: TelegramAccounts) {
  return connection.username === accounts.backupUsername
    && (accounts.ownerId === undefined || String(connection.ownerId) === accounts.ownerId);
}

export async function handleUpdate(update: NonNullable<ReturnType<typeof parseUpdate>>, env: Env, accounts: TelegramAccounts) {
  const receivedAt = Date.now();
  if (update.kind === "ignored") return new Response("OK");
  if (update.kind === "message") {
    const age = receivedAt - update.message.date * 1_000;
    if (age < -MAX_FUTURE_SKEW_MS || age >= DAY_MS) return new Response("OK");
  }
  const repo = new Repository(env.DB);
  const key = { id: update.id, token: crypto.randomUUID() };
  const claim = await repo.claim(key, receivedAt);
  if (claim === "busy") return retryResponse();
  if (claim === "finished") return new Response("OK");

  if (update.kind === "connection") {
    const connection = update.connection;
    if (isBackup(connection, accounts) || await repo.knownOwner(connection.id) === connection.ownerId) {
      await repo.saveConnection(connection, receivedAt, update.id);
    }
    await repo.finish(key, { status: "done" }, Date.now());
    return new Response("OK");
  }

  const message = update.message;
  const telegram = new TelegramClient(env.TELEGRAM_BOT_TOKEN);
  let chat: ChatKey | undefined;
  let sendStarted = false;
  const cooldown = await repo.cooldown();
  if (cooldown > Date.now()) {
    await repo.finish(key, { status: "retry", error: "telegram_cooldown", retryAt: cooldown }, Date.now());
    return retryResponse(cooldown);
  }

  let reply: ReturnType<typeof chooseReply>;
  try {
    const checkedAt = Date.now();
    const connection = await telegram.connection(message.connectionId);
    if (!isBackup(connection, accounts) || connection.ownerId === message.chatId) {
      await repo.finish(key, { status: "ignored" }, Date.now());
      return new Response("OK");
    }
    await repo.saveConnection(connection, checkedAt);
    if (!connection.enabled || !connection.canReply) {
      await repo.finish(key, { status: "ignored", error: connection.enabled ? "reply_permission_missing" : "connection_disabled" },
        Date.now());
      return new Response("OK");
    }
    chat = { ownerId: connection.ownerId, chatId: message.chatId };
    const state = await repo.lockChat(chat, connection.id, key, Date.now());
    if (!state) {
      await repo.finish(key, { status: "retry", error: "chat_busy" }, Date.now());
      return retryResponse();
    }

    let stickerKey: string | undefined;
    if (message.stickerUniqueId) {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(message.stickerUniqueId));
      stickerKey = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    }
    reply = chooseReply(state, message.text, Date.now(), stickerKey);
    const replyWindowEnds = message.date * 1_000 + DAY_MS;
    // Leave enough time for Telegram to apply its own reply-window check during the request.
    if (!reply || Date.now() + API_TIMEOUT_MS >= replyWindowEnds) {
      await repo.finish(key, { status: "ignored" }, Date.now(), chat);
      return new Response("OK");
    }
    const deadline = await repo.markSending(chat, key, Date.now());
    if (!deadline || Date.now() + API_TIMEOUT_MS >= deadline) {
      await repo.finish(key, { status: "retry", error: "send_deferred" }, Date.now(), chat);
      return retryResponse();
    }
    if (Date.now() + API_TIMEOUT_MS >= replyWindowEnds) {
      await repo.finish(key, { status: "ignored", error: "reply_window_elapsed" }, Date.now(), chat);
      return new Response("OK");
    }
    // The committed intent fences retries of this update before any outbound request.
    sendStarted = true;
    await telegram.send(connection.id, chat.chatId, formatMessage(reply.text, accounts.mainUsername), accounts.mainUsername);
  } catch (error) {
    if (!(error instanceof TelegramError)) throw error;
    const now = Date.now();
    if (error.code === 429) {
      const retryAt = now + Math.min(error.retryAfter ?? 30, Number.MAX_SAFE_INTEGER / 2_000) * 1_000;
      await repo.finish(key, { status: "retry", error: "telegram_429", retryAt, globalCooldown: true }, now, chat);
      return retryResponse(retryAt);
    }
    if (error.code === 401 || error.code === 404 || (!sendStarted && (error.code === 0 || error.code === 408 || error.code >= 500))) {
      const retryAt = now + 30_000;
      await repo.finish(key, { status: "retry", error: error.message, retryAt }, now, chat);
      console.warn("Telegram request will be retried", error.message);
      return retryResponse(retryAt);
    }
    if (sendStarted && (error.code === 0 || error.code === 408 || error.code >= 500)) {
      await repo.finish(key, { status: "uncertain", error: error.message }, now, chat);
      console.warn("Telegram delivery outcome unknown", error.message);
      return new Response("OK");
    }
    await repo.finish(key, { status: "failed", error: error.message }, now, chat);
    console.warn("Telegram rejected request", error.message);
    return new Response("OK");
  }

  const confirmedAt = Date.now();
  for (let attempt = 0; ; attempt++) {
    try {
      await repo.finish(key, { status: "done" }, confirmedAt, chat, reply);
      return new Response("OK");
    } catch (error) {
      if (attempt === 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
}
