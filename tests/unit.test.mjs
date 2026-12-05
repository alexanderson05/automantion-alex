import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

async function loadModule(path) {
  const result = await build({ entryPoints: [path], bundle: true, write: false, format: "esm" });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString("base64")}`);
}

const { normalize, matchFaq } = await loadModule("src/services/faq-matcher.ts");
const { chooseReply, DAY_MS } = await loadModule("src/services/auto-reply.ts");
const { matchPlayful, PLAYFUL_INTERVAL_MS } = await loadModule("src/services/playful.ts");
const { telegramAccounts } = await loadModule("src/config/accounts.ts");

test("account settings reject placeholders, malformed links, matching accounts, and invalid owner IDs", () => {
  const env = { TELEGRAM_BACKUP_USERNAME: "EXAMPLE_Backup", TELEGRAM_MAIN_USERNAME: "example_main" };
  assert.deepEqual(telegramAccounts(env), {
    backupUsername: "example_backup", mainUsername: "example_main", ownerId: undefined,
  });
  assert.equal(telegramAccounts({ ...env, TELEGRAM_MAIN_USERNAME: "YOUR_TELEGRAM_MAIN_USERNAME" }), undefined);
  assert.equal(telegramAccounts({ ...env, TELEGRAM_MAIN_USERNAME: "https://t.me/example_main" }), undefined);
  assert.equal(telegramAccounts({ ...env, TELEGRAM_MAIN_USERNAME: "example_backup" }), undefined);
  assert.equal(telegramAccounts({ ...env, TELEGRAM_OWNER_ID: "not-an-id" }), undefined);
});

const state = {
  last_intro_at_ms: 10, last_fallback_at_ms: null, last_media_at_ms: null, faq_sent_at_ms: "{}",
  last_playful_at_ms: null, last_playful_signal: null, playful_variants: "{}",
};

test("normalizes Persian half-spaces, whitespace, diacritics, and punctuation", () => {
  assert.equal(normalize("  پِیامم رو\n می‌بینه؟!  "), "پیامم رو میبینه");
  assert.equal(matchFaq("آی‌دی اصلی؟")?.id, "contact");
});

test("Arabic yeh, kaf and both numeral sets match Persian equivalents", () => {
  assert.equal(normalize("اين حساب كدومه؟ ۱۲ و ١٢"), "این حساب کدومه 12 و 12");
  assert.equal(matchFaq("اين اكانت چيه؟")?.id, "identity");
});

test("FAQ uses whole phrases, variants and explicit priorities", () => {
  assert.equal(matchFaq("سلام، خودتی یا پیامم به صاحب حساب می‌رسه؟")?.id, "delivery");
  assert.equal(matchFaq("سلام، چه کسی پاسخ می دهد؟")?.id, "is-owner");
  assert.equal(matchFaq("ناخودتی، آیدی اصلیتر"), undefined);
  assert.equal(matchFaq("برای پیوی اصلی لطفاً راهنمایی کن")?.id, "contact");
});

test("introduction becomes eligible at exactly 24 elapsed hours", () => {
  assert.equal(chooseReply(state, "خودتی", 10 + DAY_MS - 1)?.kind, "faq");
  assert.equal(chooseReply(state, "خودتی", 10 + DAY_MS)?.kind, "intro");
  assert.equal(chooseReply(state, "😂", 10 + DAY_MS)?.kind, "intro");
});

test("playful matching recognizes Persian laughter, stretches, and emoji-only reactions", () => {
  for (const text of ["خخ", "خخخخخ 😂", "ههههه", "ههه ههه!", "لول", "😂😂", "🤣!"]) {
    assert.equal(matchPlayful(text)?.category, "laughter", text);
  }
  assert.equal(matchPlayful("🤦🏽‍♀️")?.category, "reaction");
  assert.equal(matchPlayful(" 😅 🙄 😁 ")?.category, "reaction");
  assert.equal(matchPlayful("خخخخ")?.signal, matchPlayful("خخخ!")?.signal);
});

test("surprise and gentle teasing match as phrases, while ordinary emoji-bearing text keeps the fallback", () => {
  for (const text of ["اووووه!", "وااای!", "عجب", "جدی؟", "جدی می‌گی؟"]) {
    assert.equal(matchPlayful(text)?.category, "surprise", text);
  }
  assert.equal(matchPlayful("داشتم شوخی می‌کردم 😅")?.category, "joking");
  assert.equal(matchPlayful("جدی می‌گم امروز وقت ندارم 😂"), undefined);
  assert.equal(chooseReply(state, "سلام، پیام من رسید؟ 😅", 20)?.kind, "fallback");
  assert.equal(chooseReply(state, "آیدی اصلی چیه؟ 😂", 20)?.kind, "faq");
});

test("playful cooldown ends at exactly two minutes, and repeats of the last signal stay quiet", () => {
  const last = { ...state, last_playful_at_ms: 50, last_playful_signal: "laughter:kh" };
  assert.equal(chooseReply(last, "خخخخ", 50 + PLAYFUL_INTERVAL_MS), undefined);
  assert.equal(chooseReply(last, "وااای", 50 + PLAYFUL_INTERVAL_MS - 1), undefined);
  assert.equal(chooseReply(last, "وااای", 50 + PLAYFUL_INTERVAL_MS)?.kind, "playful");
});
