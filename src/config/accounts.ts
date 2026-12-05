const usernamePattern = /^[A-Za-z][A-Za-z0-9_]{3,30}[A-Za-z0-9]$/u;

export interface TelegramAccounts {
  backupUsername: string;
  mainUsername: string;
  ownerId?: string;
}

export function telegramAccounts(env: {
  TELEGRAM_BACKUP_USERNAME?: string;
  TELEGRAM_MAIN_USERNAME?: string;
  TELEGRAM_OWNER_ID?: string;
}): TelegramAccounts | undefined {
  const backup = env.TELEGRAM_BACKUP_USERNAME;
  const main = env.TELEGRAM_MAIN_USERNAME;
  const ownerId = env.TELEGRAM_OWNER_ID;
  if (!backup || !main || !usernamePattern.test(backup) || !usernamePattern.test(main)) return;
  if ([backup, main].some(name => /^YOUR_TELEGRAM_/iu.test(name)) || backup.toLowerCase() === main.toLowerCase()) return;
  if (ownerId !== undefined && (!/^[1-9]\d*$/u.test(ownerId) || !Number.isSafeInteger(Number(ownerId)))) return;
  return { backupUsername: backup.toLowerCase(), mainUsername: main, ownerId };
}
