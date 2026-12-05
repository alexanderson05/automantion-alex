import type { Reply, ReplyState } from "../services/auto-reply";
import { DAY_MS } from "../services/auto-reply";
import type { BusinessConnection } from "../telegram/types";

const PROCESS_LEASE_MS = 60_000;
const SEND_LEASE_MS = 120_000;
const RETENTION_MS = 3 * DAY_MS;

type Status = "processing" | "sending" | "retry" | "done" | "ignored" | "failed" | "uncertain";
export interface ChatKey { ownerId: number; chatId: number; }
interface UpdateKey { id: number; token: string; }
interface Completion {
  status: "retry" | "done" | "ignored" | "failed" | "uncertain";
  error?: string;
  retryAt?: number;
  globalCooldown?: boolean;
}

export class Repository {
  constructor(private readonly db: D1Database) {}

  async claim(update: UpdateKey, now: number): Promise<"claimed" | "busy" | "finished"> {
    const row = await this.db.prepare(`
      INSERT INTO processed_updates (update_id, status, lease_token, available_at_ms, updated_at_ms)
      VALUES (?, 'processing', ?, ?, ?)
      ON CONFLICT(update_id) DO UPDATE SET
        status = CASE WHEN status = 'sending' THEN 'uncertain' ELSE 'processing' END,
        lease_token = CASE WHEN status = 'sending' THEN NULL ELSE excluded.lease_token END,
        available_at_ms = excluded.available_at_ms, updated_at_ms = excluded.updated_at_ms,
        error_code = CASE WHEN status = 'sending' THEN 'send_outcome_unknown' ELSE NULL END
      WHERE status IN ('processing', 'sending', 'retry') AND available_at_ms <= excluded.updated_at_ms
      RETURNING status
    `).bind(update.id, update.token, now + PROCESS_LEASE_MS, now).first<{ status: Status }>();
    if (row) return row.status === "processing" ? "claimed" : "finished";
    const existing = await this.db.prepare("SELECT status FROM processed_updates WHERE update_id = ?")
      .bind(update.id).first<{ status: Status }>();
    return !existing || ["processing", "sending", "retry"].includes(existing.status) ? "busy" : "finished";
  }

  async saveConnection(connection: BusinessConnection, now: number, eventId?: number) {
    await this.db.prepare(`
      INSERT INTO business_connections (
        connection_id, owner_id, owner_username, is_enabled, can_reply, connected_at_ms,
        created_at_ms, updated_at_ms, event_update_id, event_seen_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(connection_id) DO UPDATE SET
        owner_username = excluded.owner_username, is_enabled = excluded.is_enabled, can_reply = excluded.can_reply,
        updated_at_ms = excluded.updated_at_ms,
        event_update_id = COALESCE(excluded.event_update_id, event_update_id),
        event_seen_at_ms = COALESCE(excluded.event_seen_at_ms, event_seen_at_ms)
      WHERE business_connections.owner_id = excluded.owner_id
        AND (excluded.event_update_id IS NULL AND business_connections.updated_at_ms <= excluded.updated_at_ms
          OR excluded.event_update_id IS NOT NULL AND (event_update_id IS NULL
            OR excluded.event_update_id > event_update_id OR event_seen_at_ms <= excluded.updated_at_ms - ?))
    `).bind(
      connection.id, connection.ownerId, connection.username, Number(connection.enabled), Number(connection.canReply),
      connection.date * 1_000, now, now, eventId ?? null, eventId === undefined ? null : now, RETENTION_MS,
    ).run();
  }

  async knownOwner(connectionId: string) {
    return this.db.prepare("SELECT owner_id FROM business_connections WHERE connection_id = ?")
      .bind(connectionId).first<number>("owner_id");
  }

  async lockChat(chat: ChatKey, connectionId: string, update: UpdateKey, now: number) {
    return this.db.prepare(`
      INSERT INTO chat_state (
        owner_id, chat_id, connection_id, first_contact_at_ms, lease_token, lease_until_ms, created_at_ms, updated_at_ms
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM processed_updates
        WHERE update_id = ? AND lease_token = ? AND status = 'processing' AND available_at_ms > ?)
      ON CONFLICT(owner_id, chat_id) DO UPDATE SET
        connection_id = excluded.connection_id, lease_token = excluded.lease_token,
        lease_until_ms = excluded.lease_until_ms, updated_at_ms = excluded.updated_at_ms
      WHERE lease_until_ms <= excluded.updated_at_ms
      RETURNING last_intro_at_ms, last_fallback_at_ms, last_media_at_ms, faq_sent_at_ms,
        last_playful_at_ms, last_playful_signal, playful_variants
    `).bind(chat.ownerId, chat.chatId, connectionId, now, update.token, now + PROCESS_LEASE_MS,
      now, now, update.id, update.token, now).first<ReplyState>();
  }

  async markSending(chat: ChatKey, update: UpdateKey, now: number) {
    const deadline = now + SEND_LEASE_MS;
    const [intent] = await this.db.batch([
      this.db.prepare(`
        UPDATE processed_updates SET status = 'sending', available_at_ms = ?, updated_at_ms = ?
        WHERE update_id = ? AND lease_token = ? AND status = 'processing' AND available_at_ms > ?
          AND (SELECT retry_at_ms FROM telegram_cooldown WHERE singleton = 1) <= ?
          AND EXISTS (SELECT 1 FROM chat_state
            WHERE owner_id = ? AND chat_id = ? AND lease_token = ? AND lease_until_ms > ?)
      `).bind(deadline, now, update.id, update.token, now, now, chat.ownerId, chat.chatId, update.token, now),
      this.db.prepare(`
        UPDATE chat_state SET lease_until_ms = ?
        WHERE owner_id = ? AND chat_id = ? AND lease_token = ?
          AND EXISTS (SELECT 1 FROM processed_updates WHERE update_id = ? AND lease_token = ? AND status = 'sending')
      `).bind(deadline, chat.ownerId, chat.chatId, update.token, update.id, update.token),
    ]);
    return intent?.meta.changes === 1 ? deadline : undefined;
  }

  async finish(update: UpdateKey, completion: Completion, now: number, chat?: ChatKey, reply?: Reply) {
    const statements: D1PreparedStatement[] = [];
    if (completion.globalCooldown) {
      statements.push(this.db.prepare("UPDATE telegram_cooldown SET retry_at_ms = MAX(retry_at_ms, ?) WHERE singleton = 1")
        .bind(completion.retryAt ?? now));
    }
    if (chat) {
      const faqId = reply?.kind === "faq" ? reply.faqId : null;
      const playful = reply?.kind === "playful" ? reply : undefined;
      statements.push(this.db.prepare(`
        UPDATE chat_state SET
          last_intro_at_ms = CASE WHEN ? = 'intro' THEN ? ELSE last_intro_at_ms END,
          last_faq_at_ms = CASE WHEN ? = 'faq' THEN ? ELSE last_faq_at_ms END,
          faq_sent_at_ms = CASE WHEN ? IS NOT NULL THEN json_set(faq_sent_at_ms, ?, ?) ELSE faq_sent_at_ms END,
          last_fallback_at_ms = CASE WHEN ? = 'fallback' THEN ? ELSE last_fallback_at_ms END,
          last_media_at_ms = CASE WHEN ? = 'media' THEN ? ELSE last_media_at_ms END,
          last_playful_at_ms = CASE WHEN ? IS NOT NULL THEN ? ELSE last_playful_at_ms END,
          last_playful_signal = COALESCE(?, last_playful_signal),
          playful_variants = CASE WHEN ? IS NOT NULL THEN json_set(playful_variants, ?, ?) ELSE playful_variants END,
          lease_token = CASE WHEN ? = 'uncertain' THEN lease_token ELSE NULL END,
          lease_until_ms = CASE WHEN ? = 'uncertain' THEN lease_until_ms ELSE 0 END,
          updated_at_ms = ?
        WHERE owner_id = ? AND chat_id = ? AND lease_token = ?
      `).bind(reply?.kind ?? null, now, reply?.kind ?? null, now, faqId, faqId ? `$.${faqId}` : null, now,
        reply?.kind ?? null, now, reply?.kind ?? null, now, playful?.signal ?? null, now,
        playful?.signal ?? null, playful?.category ?? null, playful ? `$.${playful.category}` : null, playful?.nextVariant ?? null,
        completion.status, completion.status, now,
        chat.ownerId, chat.chatId, update.token));
    }
    statements.push(this.db.prepare(`
      UPDATE processed_updates SET status = ?, error_code = ?, lease_token = NULL, available_at_ms = ?, updated_at_ms = ?
      WHERE update_id = ? AND lease_token = ?
    `).bind(completion.status, completion.error ?? null, completion.retryAt ?? now, now, update.id, update.token));
    await this.db.batch(statements);
  }

  async cooldown() {
    const retryAt = await this.db.prepare("SELECT retry_at_ms FROM telegram_cooldown WHERE singleton = 1")
      .first<number>("retry_at_ms");
    if (retryAt === null) throw new Error("Missing Telegram cooldown state");
    return retryAt;
  }

  async cleanup(now: number) {
    await this.db.prepare("DELETE FROM processed_updates WHERE updated_at_ms < ?").bind(now - RETENTION_MS).run();
  }
}
