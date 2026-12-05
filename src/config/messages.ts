export const MAIN_ACCOUNT = "{{MAIN_ACCOUNT}}";

export function formatMessage(template: string, username: string) {
  return template.replaceAll(MAIN_ACCOUNT, `@${username}`);
}

export function mainKeyboard(username: string) {
  return { inline_keyboard: [[{ text: "پیام به حساب اصلی", url: `https://t.me/${username}` }]] };
}

export const INTRO = `سلام! 👋

این حساب، حساب پشتیبان است و صاحب حساب در حال حاضر اینجا حضور ندارد.

پاسخ‌گویی به پیام‌های این حساب توسط یک ربات خودکار انجام می‌شود.

برای گفت‌وگوی مستقیم به حساب اصلی پیام بده:

${MAIN_ACCOUNT}

برای دسترسی سریع‌تر می‌توانی از دکمهٔ زیر استفاده کنی.

ممنون از درکت 🌱`;

export const FALLBACK = `🤖 این پیام توسط سیستم پاسخ‌گوی خودکار دریافت شده است.

این حساب پشتیبان است. برای گفت‌وگوی مستقیم، لطفاً به حساب اصلی مراجعه کن:

${MAIN_ACCOUNT}`;

export const MEDIA = `🤖 این پاسخ توسط ربات خودکار ارسال شده است. برای گفت‌وگوی مستقیم به حساب اصلی پیام بده: ${MAIN_ACCOUNT}`;
