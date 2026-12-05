const updates = ["business_connection", "business_message"];
const [command, webhookArg, ...flags] = process.argv.slice(2);

async function run() {
  if (!["check", "set-webhook"].includes(command) || flags.some(flag => flag !== "--replace")
    || (command === "check" && flags.length) || (command === "set-webhook" && !webhookArg)) {
    throw new Error("Usage: check [webhook URL] | set-webhook <webhook URL> [--replace]");
  }
  const token = process.env.TELEGRAM_BOT_TOKEN ?? "";
  if (!/^\d+:[A-Za-z0-9_-]+$/u.test(token)) {
    throw new Error("Set TELEGRAM_BOT_TOKEN locally before running this command.");
  }
  const backup = process.env.TELEGRAM_BACKUP_USERNAME?.toLowerCase();
  const ownerId = process.env.TELEGRAM_OWNER_ID;
  if (!backup || !/^[a-z][a-z0-9_]{3,30}[a-z0-9]$/u.test(backup) || /^your_telegram_/u.test(backup)) {
    throw new Error("Set TELEGRAM_BACKUP_USERNAME locally to the backup account's public username without @.");
  }
  if (ownerId !== undefined && (!/^[1-9]\d*$/u.test(ownerId) || !Number.isSafeInteger(Number(ownerId)))) {
    throw new Error("TELEGRAM_OWNER_ID must be a positive numeric Telegram user ID when set.");
  }

  let requestedUrl;
  if (webhookArg) {
    try {
      requestedUrl = new URL(webhookArg);
    } catch {
      throw new Error("Provide a valid HTTPS webhook URL.");
    }
    if (requestedUrl.protocol !== "https:" || requestedUrl.pathname !== "/telegram/webhook"
      || requestedUrl.username || requestedUrl.password || requestedUrl.search || requestedUrl.hash) {
      throw new Error("Use an HTTPS URL ending in /telegram/webhook, without credentials, a query or a fragment.");
    }
  }

  async function call(method, params = {}) {
    let response;
    let data;
    try {
      response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
        redirect: "error",
        signal: AbortSignal.timeout(12_000),
      });
      data = await response.json();
    } catch {
      throw new Error(`Telegram ${method} failed because no valid API response was received.`);
    }
    if (!response.ok || !data?.ok) {
      const code = Number.isInteger(data?.error_code) ? data.error_code : response.status;
      throw new Error(`Telegram ${method} failed (code ${code}).`);
    }
    return data.result;
  }

  const me = await call("getMe");
  const current = await call("getWebhookInfo");
  const connectionId = process.env.TELEGRAM_BUSINESS_CONNECTION_ID;
  const connection = connectionId
    ? await call("getBusinessConnection", { business_connection_id: connectionId }) : undefined;
  const connectionSummary = connection && {
    ownerMatches: connection.user?.username?.toLowerCase() === backup
      && (ownerId === undefined || String(connection.user?.id) === ownerId),
    enabled: connection.is_enabled === true,
    canReply: connection.rights?.can_reply === true,
    extraGrantedRights: Object.keys(connection.rights ?? {}).filter(
      key => key !== "can_reply" && /^can_[a-z0-9_]+$/u.test(key) && connection.rights[key] === true,
    ),
  };

  function printStatus(webhook) {
    console.log(JSON.stringify({
      bot: { username: me.username, canConnectToBusiness: me.can_connect_to_business === true },
      webhook: {
        configured: Boolean(webhook.url),
        ...(requestedUrl && { matchesRequestedUrl: webhook.url === requestedUrl.href }),
        pendingUpdates: webhook.pending_update_count,
        receivesBusinessUpdates: updates.every(type => webhook.allowed_updates?.includes(type)),
        lastErrorAt: webhook.last_error_date ? new Date(webhook.last_error_date * 1_000).toISOString() : null,
      },
      connection: connectionSummary ?? "unverified: TELEGRAM_BUSINESS_CONNECTION_ID is unset",
    }, null, 2));
  }

  if (command === "check") printStatus(current);
  if (!me.is_bot || me.can_connect_to_business !== true) {
    throw new Error("The existing bot does not report support for account connections. Check its BotFather settings.");
  }
  if (connectionSummary && (!connectionSummary.ownerMatches || !connectionSummary.enabled || !connectionSummary.canReply)) {
    throw new Error("The existing connection did not pass the account, activation and reply-permission checks.");
  }
  if (command === "check") return;

  const secret = process.env.TELEGRAM_WEBHOOK_SECRET ?? "";
  if (!/^[A-Za-z0-9_-]{32,256}$/u.test(secret)) throw new Error("Use a strong local TELEGRAM_WEBHOOK_SECRET (32–256 allowed characters).");
  if (current.url && current.url !== requestedUrl.href && !flags.includes("--replace")) {
    throw new Error("A different webhook is already registered. Review the migration and rerun with --replace if authorized.");
  }
  await call("setWebhook", {
    url: requestedUrl.href,
    secret_token: secret,
    allowed_updates: updates,
    max_connections: 10,
    drop_pending_updates: false,
  });
  const registered = await call("getWebhookInfo");
  printStatus(registered);
  if (registered.url !== requestedUrl.href || !updates.every(type => registered.allowed_updates?.includes(type))) {
    throw new Error("Telegram did not report the expected webhook URL and update types after registration.");
  }
}

run().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
