export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

export function positiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function connectionId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

export interface BusinessConnection {
  id: string;
  ownerId: number;
  username: string;
  enabled: boolean;
  canReply: boolean;
  date: number;
}

export function parseConnection(value: unknown): BusinessConnection | undefined {
  const connection = record(value);
  const user = record(connection?.user);
  const rights = record(connection?.rights);
  if (!connection || !user || !connectionId(connection.id) || !positiveId(user.id)
    || !positiveId(connection.date) || typeof connection.is_enabled !== "boolean"
    || (connection.rights !== undefined && !rights)
    || (rights?.can_reply !== undefined && typeof rights.can_reply !== "boolean")) return;
  return {
    id: connection.id,
    ownerId: user.id,
    username: typeof user.username === "string" ? user.username.toLowerCase() : "",
    enabled: connection.is_enabled,
    canReply: rights?.can_reply === true,
    date: connection.date,
  };
}

const mediaFields = [
  "animation", "audio", "checklist", "contact", "dice", "document", "game", "invoice",
  "live_photo", "location", "paid_media", "photo", "poll", "sticker", "story", "venue",
  "video", "video_note", "voice", "rich_message",
];

export interface IncomingMessage {
  connectionId: string;
  chatId: number;
  date: number;
  text?: string;
  stickerUniqueId?: string;
}

type Update =
  | { id: number; kind: "connection"; connection: BusinessConnection }
  | { id: number; kind: "message"; message: IncomingMessage }
  | { id: number; kind: "ignored" };

export function parseUpdate(value: unknown): Update | undefined {
  const update = record(value);
  if (!update || !positiveId(update.update_id)) return;
  const id = update.update_id;
  if ("business_connection" in update) {
    if ("business_message" in update) return;
    const connection = parseConnection(update.business_connection);
    return connection && { id, kind: "connection", connection };
  }
  if (!("business_message" in update)) return { id, kind: "ignored" };

  const message = record(update.business_message);
  const chat = record(message?.chat);
  if (!message || !chat || typeof chat.type !== "string" || !positiveId(message.message_id)
    || !positiveId(message.date) || !connectionId(message.business_connection_id)
    || (message.text !== undefined && typeof message.text !== "string")) return;
  if (chat.type !== "private") return { id, kind: "ignored" };
  if (!positiveId(chat.id)) return;
  const sender = record(message.from);
  if (!sender || sender.is_bot !== false || sender.id !== chat.id || message.sender_business_bot
    || (message.text === undefined && !mediaFields.some(field => field in message))) {
    return { id, kind: "ignored" };
  }
  const stickerId = record(message.sticker)?.file_unique_id;
  return {
    id,
    kind: "message",
    message: {
      connectionId: message.business_connection_id,
      chatId: chat.id,
      date: message.date,
      text: message.text,
      stickerUniqueId: typeof stickerId === "string" && /^[A-Za-z0-9_-]{1,256}$/u.test(stickerId) ? stickerId : undefined,
    },
  };
}
