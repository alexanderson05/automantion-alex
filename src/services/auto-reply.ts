import { FALLBACK, INTRO, MEDIA } from "../config/messages";
import { matchFaq } from "./faq-matcher";
import { matchPlayful, PLAYFUL_INTERVAL_MS, playfulResponses } from "./playful";

export const DAY_MS = 86_400_000;
export const FAQ_INTERVAL_MS = 600_000;
export const GENERIC_INTERVAL_MS = 21_600_000;

export interface ReplyState {
  last_intro_at_ms: number | null;
  last_fallback_at_ms: number | null;
  last_media_at_ms: number | null;
  faq_sent_at_ms: string;
  last_playful_at_ms: number | null;
  last_playful_signal: string | null;
  playful_variants: string;
}

export type Reply =
  | { kind: "intro" | "fallback" | "media"; text: string }
  | { kind: "faq"; text: string; faqId: string }
  | { kind: "playful"; text: string; category: keyof typeof playfulResponses; signal: string; nextVariant: number };

export function chooseReply(state: ReplyState, text: string | undefined, now: number, stickerKey?: string): Reply | undefined {
  if (state.last_intro_at_ms === null || now - state.last_intro_at_ms >= DAY_MS) {
    return { kind: "intro", text: INTRO };
  }
  const faq = text === undefined ? undefined : matchFaq(text);
  if (faq) {
    const last = (JSON.parse(state.faq_sent_at_ms) as Record<string, number | undefined>)[faq.id];
    if (last !== undefined && now - last < FAQ_INTERVAL_MS) return;
    return {
      kind: "faq",
      faqId: faq.id,
      text: faq.identify ? `🤖 پاسخ ربات خودکار\n\n${faq.answer}` : faq.answer,
    };
  }
  const playful = matchPlayful(text, stickerKey);
  if (playful) {
    if (playful.signal === state.last_playful_signal
      || (state.last_playful_at_ms !== null && now - state.last_playful_at_ms < PLAYFUL_INTERVAL_MS)) return;
    const variants = JSON.parse(state.playful_variants) as Record<string, number | undefined>;
    const options = playfulResponses[playful.category];
    const variant = (variants[playful.category] ?? 0) % options.length;
    return {
      kind: "playful",
      ...playful,
      text: `🤖 پاسخ خودکار · ${options[variant]}`,
      nextVariant: (variant + 1) % options.length,
    };
  }
  const lastGeneric = Math.max(state.last_fallback_at_ms ?? -Infinity, state.last_media_at_ms ?? -Infinity);
  if (now - lastGeneric < GENERIC_INTERVAL_MS) return;
  return text === undefined ? { kind: "media", text: MEDIA } : { kind: "fallback", text: FALLBACK };
}
