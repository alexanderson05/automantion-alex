import { FAQ } from "../config/faq";

export function normalize(text: string): string {
  return text.normalize("NFKC")
    .replace(/[يى]/gu, "ی")
    .replace(/ك/gu, "ک")
    .replace(/[\u0640\p{M}]/gu, "")
    .replace(/[\u200C\u200D]/gu, " ")
    .replace(/[\u200B\u200E\u200F\u061C\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/gu, "")
    .replace(/[۰-۹٠-٩]/gu, digit => String(digit.charCodeAt(0) & 15))
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    // Treat Persian verbal prefixes the same with a space, half-space or no separator.
    .replace(/(^| )(ن?می) (?=\p{L})/gu, "$1$2");
}

const entries = FAQ.map(entry => ({
  ...entry,
  phrases: entry.phrases.map(phrase => ` ${normalize(phrase)} `),
})).sort((a, b) => b.priority - a.priority);

export function matchFaq(text: string) {
  const normalized = ` ${normalize(text)} `;
  return entries.find(entry => entry.phrases.some(phrase => normalized.includes(phrase)));
}
