import { normalize } from "./faq-matcher";

export const PLAYFUL_INTERVAL_MS = 120_000;

export const playfulResponses = {
  laughter: [
    "😂 انگار پیام خنده‌داری بود!",
    "خخخ، خنده‌ات واگیرداره 😂",
    "به نظر میاد حسابی خندیدی 😄",
  ],
  surprise: [
    "اووووه! 😄",
    "چه اتفاقی افتاده؟ 😅",
    "این واکنش خودش یه داستانه! 😄",
  ],
  reaction: [
    "این واکنش کلی حرف داشت 😄",
    "واکنشت کوتاه و گویا بود 😅",
    "یه ایموجی و این‌همه حرف! 😁",
  ],
  joking: [
    "شوخی بود؟ خب، جا خوردم 😄",
    "این شوخی غافلگیرکننده بود 😅",
    "شوخی بامزه‌ای بود 😄",
  ],
  sticker: [
    "استیکر جالبی بود! 😄",
    "این استیکر کلی حرف داشت 😅",
    "این یکی بدون توضیح هم گویاست 😂",
  ],
} as const;

type PlayfulCategory = keyof typeof playfulResponses;
interface PlayfulMatch { category: PlayfulCategory; signal: string; }

const surprise = new Map([
  ["اوه", "oh"], ["وای", "wow"], ["عجب", "incredible"], ["جدی", "really"],
  ["جدی میگی", "really"], ["واقعا", "really"],
]);
const joking = new Map([
  ["شوخی کردم", "just-kidding"], ["شوخی بود", "just-kidding"], ["دارم شوخی میکنم", "just-kidding"],
  ["داشتم شوخی میکردم", "just-kidding"], ["شوخیت گرفته", "joking-around"], ["ای شیطون", "teasing"],
]);
const reactionEmoji = /([😂🤣😅🙄😁🤦])\uFE0F?(?:\p{Emoji_Modifier})?(?:\u200D[♀♂]\uFE0F?)?/gu;
const emojiSignals = new Map([
  ["😂", "tears-of-joy"], ["🤣", "rolling-laugh"], ["😅", "nervous-smile"],
  ["🙄", "eye-roll"], ["😁", "grin"], ["🤦", "facepalm"],
]);

export function matchPlayful(text?: string, stickerKey?: string): PlayfulMatch | undefined {
  if (stickerKey) return { category: "sticker", signal: `sticker:${stickerKey}` };
  if (!text) return;

  const phrase = normalize(text);
  const joined = phrase.replaceAll(" ", "");
  if (/^خ{2,}$/u.test(joined)) return { category: "laughter", signal: "laughter:kh" };
  if (/^ه{3,}$/u.test(joined)) return { category: "laughter", signal: "laughter:he" };
  if (phrase === "لول" || phrase.toLowerCase() === "lol") return { category: "laughter", signal: "laughter:lol" };

  const surpriseSignal = surprise.get(phrase.replace(/(.)\1{2,}/gu, "$1"));
  if (surpriseSignal) return { category: "surprise", signal: `surprise:${surpriseSignal}` };
  const jokeSignal = joking.get(phrase);
  if (jokeSignal) return { category: "joking", signal: `joking:${jokeSignal}` };

  const firstEmoji = text.matchAll(reactionEmoji).next().value?.[1];
  const emojiSignal = firstEmoji && emojiSignals.get(firstEmoji);
  if (emojiSignal && !text.replace(reactionEmoji, "").replace(/[\p{P}\s]/gu, "")) {
    return { category: firstEmoji === "😂" || firstEmoji === "🤣" ? "laughter" : "reaction", signal: `emoji:${emojiSignal}` };
  }
}
