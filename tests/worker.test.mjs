import assert from "node:assert/strict";
import { before, beforeEach, after, test } from "node:test";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { build } from "esbuild";
import { Miniflare, Response } from "miniflare";

const webhookUrl = "https://worker.local/telegram/webhook";
const token = "123456:test-token";
const secret = "local-webhook-test-secret";
const owner = { id: 100, username: "example_backup", is_bot: false };
const DAY = 86_400_000;
const HOUR = 3_600_000;
let workdir, mf, db, script, connection, outbound, probeOutbound, sends, probes;

function newConnection(change = {}) {
  return { id: "existing-connection", user: owner, user_chat_id: owner.id,
    is_enabled: true, rights: { can_reply: true }, date: 1_700_000_000, ...change };
}

async function start() {
  mf = new Miniflare({
    resourcePersistencePath: workdir,
    workers: [{
      config: {
        name: "telegram-tests",
        compatibilityDate: "2026-12-04",
        manifest: {
          mainModule: "worker.mjs",
          modulesRoot: resolve("."),
          modules: { "worker.mjs": { type: "esm", contents: script } },
        },
        env: {
          DB: { type: "d1", id: "telegram-tests" },
          TELEGRAM_BOT_TOKEN: { type: "json", value: token },
          TELEGRAM_WEBHOOK_SECRET: { type: "json", value: secret },
          TELEGRAM_MAIN_USERNAME: { type: "json", value: "example_main" },
          TELEGRAM_BACKUP_USERNAME: { type: "json", value: "EXAMPLE_BACKUP" },
          TELEGRAM_OWNER_ID: { type: "json", value: String(owner.id) },
        },
      },
      dev: {
        outboundService: {
          type: "fetcher",
          async handler(request) {
            const url = new URL(request.url);
            assert.equal(url.origin, "https://api.telegram.org");
            const body = await request.json();
            if (url.pathname === `/bot${token}/getBusinessConnection`) {
              probes.push(body);
              return probeOutbound();
            }
            assert.equal(url.pathname, `/bot${token}/sendMessage`);
            sends.push(body);
            return outbound(body);
          },
        },
      },
    }],
  });
  db = await mf.getD1Database("DB");
}

before(async () => {
  await mkdir(".wrangler", { recursive: true });
  workdir = await mkdtemp(resolve(".wrangler", "telegram-tests-"));
  const result = await build({ entryPoints: ["src/index.ts"], bundle: true, write: false, format: "esm" });
  script = result.outputFiles[0].text;
  await start();
  for (const file of (await readdir("migrations")).filter(name => name.endsWith(".sql")).sort()) {
    const sql = await readFile(resolve("migrations", file), "utf8");
    const statements = sql.split(";").map(statement => statement.trim()).filter(Boolean);
    await db.batch(statements.map(statement => db.prepare(statement)));
  }
});

beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM processed_updates"), db.prepare("DELETE FROM chat_state"),
    db.prepare("DELETE FROM business_connections"), db.prepare("UPDATE telegram_cooldown SET retry_at_ms = 0"),
  ]);
  connection = newConnection();
  probeOutbound = () => Response.json({ ok: true, result: connection });
  outbound = () => Response.json({ ok: true, result: { message_id: 1000 + sends.length } });
  sends = [];
  probes = [];
});

after(async () => {
  await mf?.dispose();
  if (workdir && dirname(workdir) === resolve(".wrangler") && basename(workdir).startsWith("telegram-tests-")) {
    await rm(workdir, { recursive: true, force: true });
  }
});

function message(id, change = {}) {
  return {
    update_id: id,
    business_message: {
      from: { id: 200, is_bot: false }, chat: { id: 200, type: "private" },
      text: "سلام", date: Math.floor(Date.now() / 1_000), message_id: id,
      business_connection_id: connection.id,
      ...change,
    },
  };
}

function deliver(update, provided = secret) {
  return mf.dispatchFetch(webhookUrl, {
    method: "POST",
    headers: { "content-type": "application/json", "X-Telegram-Bot-Api-Secret-Token": provided },
    body: JSON.stringify(update),
  });
}

function contact(chatId = 200) {
  return db.prepare("SELECT * FROM chat_state WHERE chat_id = ?").bind(chatId).first();
}

function update(id) {
  return db.prepare("SELECT * FROM processed_updates WHERE update_id = ?").bind(id).first();
}

async function ageIntro(ms) {
  await db.prepare("UPDATE chat_state SET last_intro_at_ms = ? WHERE chat_id = 200").bind(Date.now() - ms).run();
}

test("new contact receives the Persian introduction with the correct account link", async () => {
  const response = await deliver(message(1));
  assert.equal(response.status, 200);
  assert.equal(sends.length, 1);
  assert.match(sends[0].text, /^سلام! 👋/u);
  assert.match(sends[0].text, /@example_main/u);
  assert.match(sends[0].text, /ربات خودکار/u);
  assert.equal(sends[0].business_connection_id, connection.id);
  assert.equal(sends[0].chat_id, 200);
  assert.deepEqual(sends[0].reply_markup.inline_keyboard, [[{
    text: "پیام به حساب اصلی", url: "https://t.me/example_main",
  }]]);
  assert.ok((await contact()).last_intro_at_ms);
});

test("existing Telegram chat receives the first introduction without a /start command or prior connection update", async () => {
  assert.equal((await deliver(message(1, { message_id: 12008, text: "پیام قدیمی منو دیدی؟" }))).status, 200);
  assert.equal(probes.length, 1);
  assert.match(sends[0].text, /^سلام!/u);
});

test("messages inside 24 hours do not repeat the introduction", async () => {
  await deliver(message(1));
  await ageIntro(DAY - 60_000);
  await deliver(message(2, { text: "آیدی اصلی؟" }));
  assert.equal(sends.length, 2);
  assert.doesNotMatch(sends[1].text, /^سلام!/u);
});

test("the next incoming message after 24 hours repeats the introduction", async () => {
  await deliver(message(1));
  await ageIntro(DAY + 60_000);
  await deliver(message(2));
  assert.equal(sends[0].text, sends[1].text);
});

test("an incoming message after several inactive days repeats the introduction", async () => {
  await deliver(message(1));
  await ageIntro(5 * DAY);
  await deliver(message(2));
  assert.equal(sends[0].text, sends[1].text);
});

test("FAQ timing is independent and repeated FAQ categories are rate limited", async () => {
  await deliver(message(1));
  const before = await contact();
  await deliver(message(2, { text: "چه كسي پاسخ می‌ده؟" }));
  await deliver(message(3, { text: "پیامم به صاحب حساب مي‌رسه؟" }));
  await deliver(message(4, { text: "خودتی؟" }));
  assert.equal(sends.length, 3);
  assert.match(sends[1].text, /خیر/u);
  assert.match(sends[2].text, /پاسخ ربات خودکار/u);
  assert.match(sends[2].text, /منتقل نمی‌شوند/u);
  const after = await contact();
  assert.equal(after.last_intro_at_ms, before.last_intro_at_ms);
  assert.ok(after.last_faq_at_ms);
});

test("unknown text triggers fallback and consecutive unknown messages are limited", async () => {
  await deliver(message(1));
  await deliver(message(2, { text: "یک پیام ناشناخته" }));
  await deliver(message(3, { text: "یک پیام دیگر" }));
  assert.equal(sends.length, 2);
  assert.match(sends[1].text, /سیستم پاسخ‌گوی خودکار/u);
  await db.prepare("UPDATE chat_state SET last_fallback_at_ms = ?").bind(Date.now() - 7 * HOUR).run();
  await deliver(message(4, { text: "باز هم یک پیام ناشناخته" }));
  assert.equal(sends[1].text, sends[2].text);
});

test("duplicate Telegram update is acknowledged without repeating delivery", async () => {
  const incoming = message(1);
  assert.equal((await deliver(incoming)).status, 200);
  assert.equal((await deliver(incoming)).status, 200);
  assert.equal(sends.length, 1);
  assert.equal(probes.length, 1);
  assert.equal((await update(1)).status, "done");
});

test("simultaneous updates serialize per chat while separate chats can send independently", { timeout: 10_000 }, async () => {
  let release;
  let entered;
  const waiting = new Promise(resolve => { release = resolve; });
  const sending = new Promise(resolve => { entered = resolve; });
  outbound = async body => {
    if (body.chat_id === 200 && sends.length === 1) {
      entered();
      await waiting;
    }
    return Response.json({ ok: true, result: { message_id: 111 } });
  };
  const first = deliver(message(1));
  await sending;
  try {
    assert.equal((await deliver(message(1))).status, 503);
    assert.equal((await deliver(message(2, { text: "آیدی اصلی؟" }))).status, 503);
    assert.equal((await deliver(message(3, { chat: { id: 300, type: "private" }, from: { id: 300, is_bot: false } }))).status, 200);
  } finally {
    release();
    assert.equal((await first).status, 200);
  }
  await deliver(message(2, { text: "آیدی اصلی؟" }));
  assert.equal(sends.filter(send => send.chat_id === 200 && send.text.startsWith("سلام!")).length, 1);
  assert.equal(sends.length, 3);
});

test("rejected delivery does not advance the previous successful-send timestamp", async () => {
  await deliver(message(1));
  await ageIntro(DAY + HOUR);
  const previous = (await contact()).last_intro_at_ms;
  const success = outbound;
  outbound = () => Response.json({ ok: false, error_code: 403 }, { status: 403 });
  assert.equal((await deliver(message(2))).status, 200);
  assert.equal((await update(2)).status, "failed");
  assert.equal((await contact()).last_intro_at_ms, previous);
  outbound = success;
  await deliver(message(3));
  assert.match(sends[2].text, /^سلام!/u);
  assert.ok((await contact()).last_intro_at_ms > previous);
});

test("Worker restart preserves introduction timing and processed updates in D1", async () => {
  const incoming = message(1);
  await deliver(incoming);
  const before = (await contact()).last_intro_at_ms;
  await mf.dispose();
  await start();
  assert.equal((await contact()).last_intro_at_ms, before);
  assert.equal((await deliver(incoming)).status, 200);
  await deliver(message(2, { text: "صاحب حساب کجاست؟" }));
  assert.equal(sends.length, 2);
  assert.doesNotMatch(sends[1].text, /^سلام!/u);
});

test("disconnected accounts and lifecycle updates are handled, including out-of-order updates", async () => {
  connection = newConnection({ is_enabled: false });
  await deliver({ update_id: 4, business_connection: connection });
  await deliver({ update_id: 3, business_connection: newConnection() });
  const saved = await db.prepare("SELECT is_enabled FROM business_connections").first("is_enabled");
  assert.equal(saved, 0);
  await deliver(message(5));
  assert.equal(sends.length, 0);
  connection = newConnection();
  await deliver({ update_id: 6, business_connection: connection });
  await deliver(message(7));
  assert.equal(sends.length, 1);
});

test("reply permission is checked live even when previously granted", async () => {
  await deliver({ update_id: 1, business_connection: connection });
  connection = newConnection({ rights: {} });
  assert.equal((await deliver(message(2))).status, 200);
  assert.equal(sends.length, 0);
  assert.equal((await update(2)).error_code, "reply_permission_missing");
});

test("wrong backup owner cannot trigger replies", async () => {
  connection = newConnection({ user: { ...owner, username: "another_account" } });
  assert.equal((await deliver(message(1))).status, 200);
  assert.equal(sends.length, 0);
});

test("the optional owner ID rejects a different account with the configured username", async () => {
  connection = newConnection({ user: { ...owner, id: owner.id + 1 } });
  assert.equal((await deliver(message(1))).status, 200);
  assert.equal(sends.length, 0);
});

test("invalid webhook secrets and malformed payloads are rejected", async () => {
  assert.equal((await deliver(message(1), "incorrect")).status, 401);
  assert.equal((await deliver({ update_id: 2, business_message: {} })).status, 400);
  assert.equal((await deliver({ update_id: 3, business_connection: {} })).status, 400);
  assert.equal(probes.length, 0);
  assert.equal(sends.length, 0);
});

test("Telegram bots and business bot-generated messages are ignored", async () => {
  await deliver(message(1, { from: { id: 200, is_bot: true } }));
  await deliver(message(2, { sender_business_bot: { id: 123456, is_bot: true } }));
  assert.equal(probes.length, 0);
  assert.equal(sends.length, 0);
});

test("owner-generated messages are ignored regardless of attribution", async () => {
  await deliver(message(1, { from: owner }));
  await deliver(message(2, { from: owner, chat: { id: owner.id, type: "private" } }));
  assert.equal(sends.length, 0);
});

test("non-text messages at first contact get the intro, later media gets a short answer", async () => {
  await deliver(message(1, { text: undefined, photo: [{ file_id: "placeholder" }] }));
  await deliver(message(2, { text: undefined, caption: "آیدی اصلی؟", voice: { file_id: "placeholder" } }));
  await deliver(message(3, { text: undefined, sticker: { file_id: "placeholder" } }));
  await deliver(message(4, { text: undefined, document: { file_id: "placeholder" } }));
  await deliver(message(5, { text: undefined, video: { file_id: "placeholder" } }));
  assert.match(sends[0].text, /^سلام!/u);
  assert.match(sends[1].text, /^🤖 این پاسخ توسط ربات خودکار/u);
  assert.equal(sends.length, 2);
  assert.ok((await contact()).last_media_at_ms);
});

test("playful replies rotate per category, share a two-minute cooldown, and suppress the last successful reaction", async () => {
  await deliver(message(1));
  await deliver(message(2, { text: "خخخخ" }));
  await deliver(message(3, { text: "خخخ" }));
  await deliver(message(4, { text: "وااای!" }));
  assert.equal(sends.length, 2);
  assert.match(sends[1].text, /^🤖 پاسخ خودکار/u);
  const firstPlayful = (await contact()).last_playful_at_ms;
  assert.ok(firstPlayful);

  await db.prepare("UPDATE chat_state SET last_playful_at_ms = ?").bind(Date.now() - 121_000).run();
  await deliver(message(5, { text: "خخخ!" }));
  assert.equal(sends.length, 2);
  await deliver(message(6, { text: "😂" }));
  assert.equal(sends.length, 3);
  assert.notEqual(sends[1].text, sends[2].text);
  assert.equal(JSON.parse((await contact()).playful_variants).laughter, 2);
  assert.equal((await contact()).last_fallback_at_ms, null);
});

test("stickers honor introduction priority and rotate by distinct sticker without storing Telegram file IDs", async () => {
  const sticker = { file_unique_id: "firstStickerId", file_id: "unusedFileId" };
  await deliver(message(1, { text: undefined, sticker }));
  await deliver(message(2, { text: undefined, sticker }));
  assert.match(sends[0].text, /^سلام!/u);
  assert.match(sends[1].text, /استیکر/u);
  assert.match((await contact()).last_playful_signal, /^sticker:[0-9a-f]{64}$/u);
  await db.prepare("UPDATE chat_state SET last_playful_at_ms = ?").bind(Date.now() - 121_000).run();
  await deliver(message(3, { text: undefined, sticker: { ...sticker, file_id: "newFileId" } }));
  await deliver(message(4, { text: undefined, sticker: { ...sticker, file_unique_id: "secondStickerId" } }));
  assert.equal(sends.length, 3);
  assert.notEqual(sends[1].text, sends[2].text);
  assert.equal((await contact()).last_media_at_ms, null);
});

test("playful, FAQ and generic cooldowns are independent and do not move the introduction timestamp", async () => {
  await deliver(message(1));
  const introTime = (await contact()).last_intro_at_ms;
  await deliver(message(2, { text: "یک متن معمولی" }));
  await deliver(message(3, { text: "اووووه!" }));
  await deliver(message(4, { text: "آیدی اصلی چیه؟ 😂" }));
  await deliver(message(5, { text: "آیدی اصلی چیه؟ 😂" }));
  await deliver(message(6, { text: "یک متن معمولی دیگر" }));
  assert.equal(sends.length, 4);
  assert.match(sends[1].text, /سیستم پاسخ‌گوی خودکار/u);
  assert.match(sends[2].text, /اووووه/u);
  assert.match(sends[3].text, /از طریق آیدی اصلی او/u);
  assert.equal((await contact()).last_intro_at_ms, introTime);
});

test("concurrent duplicate playful updates and distinct playful updates send only once", { timeout: 10_000 }, async () => {
  await deliver(message(1));
  let entered, release;
  const sending = new Promise(resolve => { entered = resolve; });
  const waiting = new Promise(resolve => { release = resolve; });
  outbound = async () => {
    entered();
    await waiting;
    return Response.json({ ok: true, result: { message_id: 111 } });
  };
  const incoming = message(2, { text: "😂" });
  const other = message(3, { text: "وااای" });
  const first = deliver(incoming);
  await sending;
  try {
    assert.deepEqual((await Promise.all([deliver(incoming), deliver(other)])).map(result => result.status), [503, 503]);
  } finally {
    release();
    assert.equal((await first).status, 200);
  }
  assert.deepEqual((await Promise.all([deliver(incoming), deliver(other)])).map(result => result.status), [200, 200]);
  assert.equal(sends.length, 2);
  assert.equal((await update(2)).status, "done");
  assert.equal((await update(3)).status, "ignored");
});

test("rate limits persist and Telegram confirms delivery before D1 advances the timer", async () => {
  const success = outbound;
  outbound = () => Response.json({ ok: false, error_code: 429, parameters: { retry_after: 60 } }, { status: 429 });
  const incoming = message(1);
  const limited = await deliver(incoming);
  assert.equal(limited.status, 503);
  assert.ok(Number(limited.headers.get("retry-after")) >= 59);
  assert.equal((await contact()).last_intro_at_ms, null);
  assert.equal((await update(1)).status, "retry");
  assert.equal((await deliver(message(2))).status, 503);
  assert.equal(sends.length, 1);
  assert.equal(probes.length, 1);
  await db.batch([
    db.prepare("UPDATE processed_updates SET available_at_ms = 0"),
    db.prepare("UPDATE telegram_cooldown SET retry_at_ms = 0"),
  ]);
  outbound = success;
  assert.equal((await deliver(incoming)).status, 200);
  assert.ok((await contact()).last_intro_at_ms);
  await deliver(incoming);
  assert.equal(sends.length, 2);
});

test("ambiguous delivery never retries the same send or advances the intro timer", async () => {
  outbound = () => new Response("upstream lost the response", { status: 502 });
  const incoming = message(1);
  assert.equal((await deliver(incoming)).status, 200);
  assert.equal((await deliver(incoming)).status, 200);
  assert.equal((await deliver(message(2))).status, 503);
  assert.equal(sends.length, 1);
  assert.equal((await contact()).last_intro_at_ms, null);
  assert.equal((await update(1)).status, "uncertain");
});

test("expired send intent after a crash is never sent again", async () => {
  await db.prepare(`
    INSERT INTO processed_updates (update_id, status, lease_token, available_at_ms, updated_at_ms)
    VALUES (1, 'sending', 'crashed', 0, 0)
  `).run();
  assert.equal((await deliver(message(1))).status, 200);
  assert.equal(sends.length, 0);
  assert.equal((await update(1)).status, "uncertain");
});

test("a confirmed send is not repeated when D1 fails to record its success", async () => {
  const incoming = message(1);
  await db.prepare(`
    CREATE TRIGGER fail_confirmation BEFORE UPDATE OF last_intro_at_ms ON chat_state
    WHEN NEW.last_intro_at_ms IS NOT NULL
    BEGIN SELECT RAISE(FAIL, 'simulated D1 write failure'); END
  `).run();
  try {
    assert.equal((await deliver(incoming)).status, 503);
    assert.equal((await update(1)).status, "sending");
    assert.equal((await contact()).last_intro_at_ms, null);
    assert.equal((await deliver(incoming)).status, 503);
    assert.equal(sends.length, 1);
  } finally {
    await db.prepare("DROP TRIGGER fail_confirmation").run();
  }
  await db.prepare("UPDATE processed_updates SET available_at_ms = 0 WHERE update_id = 1").run();
  assert.equal((await deliver(incoming)).status, 200);
  assert.equal((await update(1)).status, "uncertain");
  assert.equal(sends.length, 1);
});

test("invalid bot token and transient permission lookup failures retry without sending", async () => {
  const success = probeOutbound;
  const incoming = message(1);
  probeOutbound = () => Response.json({ ok: false, error_code: 401 }, { status: 401 });
  assert.equal((await deliver(incoming)).status, 503);
  assert.equal((await update(1)).error_code, "telegram_401");
  probeOutbound = () => new Response("temporary API failure", { status: 502 });
  assert.equal((await deliver(message(2))).status, 503);
  assert.equal((await update(2)).error_code, "telegram_502");
  assert.equal(sends.length, 0);
  await db.prepare("UPDATE processed_updates SET available_at_ms = 0 WHERE update_id = 1").run();
  probeOutbound = success;
  assert.equal((await deliver(incoming)).status, 200);
  assert.equal(sends.length, 1);
});

test("scheduled cleanup prunes old update IDs, preserves chat state and sends no messages", async () => {
  await deliver(message(1));
  await db.prepare(`
    INSERT INTO processed_updates (update_id, status, available_at_ms, updated_at_ms) VALUES (2, 'done', 0, ?)
  `).bind(Date.now() - 4 * DAY).run();
  await (await mf.getWorker()).scheduled({ cron: "19 2 * * *" });
  assert.equal(await update(2), null);
  assert.equal((await update(1)).status, "done");
  assert.ok((await contact()).last_intro_at_ms);
  assert.equal(sends.length, 1);
});

test("stale, unsupported and ordinary bot updates never trigger replies", async () => {
  await deliver(message(1, { date: Math.floor((Date.now() - DAY) / 1_000) }));
  await deliver(message(2, { chat: { id: -200, type: "group" } }));
  await deliver({ update_id: 3, message: message(3).business_message });
  await deliver(message(4, { text: undefined, new_chat_title: "service event" }));
  assert.equal(probes.length, 0);
  assert.equal(sends.length, 0);
});

test("a replaced connection for the same account does not reset per-contact timing", async () => {
  await deliver(message(1));
  connection = newConnection({ id: "replacement-connection" });
  await deliver(message(2, { text: "اکانت اصلی کدومه؟" }));
  assert.equal(sends[1].business_connection_id, connection.id);
  assert.doesNotMatch(sends[1].text, /^سلام!/u);
});

test("public health and service endpoints expose only status information", async () => {
  const health = await mf.dispatchFetch("https://worker.local/health");
  assert.deepEqual(await health.json(), { status: "ok" });
  const root = await mf.dispatchFetch("https://worker.local/");
  assert.deepEqual(await root.json(), { service: "telegram-backup-auto-reply" });
});

test("health reports unavailable during a D1 initialization failure", async () => {
  await db.prepare("DELETE FROM telegram_cooldown").run();
  try {
    const health = await mf.dispatchFetch("https://worker.local/health");
    assert.equal(health.status, 503);
    assert.deepEqual(await health.json(), { status: "unavailable" });
    assert.equal((await deliver(message(1))).status, 503);
    assert.equal(sends.length, 0);
  } finally {
    await db.prepare("INSERT INTO telegram_cooldown (singleton, retry_at_ms) VALUES (1, 0)").run();
  }
});
