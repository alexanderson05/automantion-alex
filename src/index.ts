import { Repository } from "./database/repository";
import type { Env } from "./handlers/business";
import { webhook } from "./telegram/webhook";

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/telegram/webhook") {
      if (request.method === "POST") return webhook(request, env);
      return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
    }
    if (pathname === "/" || pathname === "/health") {
      if (request.method !== "GET") {
        return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
      }
      if (pathname === "/") return Response.json({ service: "telegram-backup-auto-reply" });
      try {
        await new Repository(env.DB).cooldown();
        return Response.json({ status: "ok" }, { headers: { "cache-control": "no-store" } });
      } catch {
        return Response.json({ status: "unavailable" }, { status: 503, headers: { "cache-control": "no-store" } });
      }
    }
    return new Response("Not found", { status: 404 });
  },
  async scheduled(_event, env) {
    try {
      await new Repository(env.DB).cleanup(Date.now());
    } catch {
      console.error("Processed update cleanup failed");
      throw new Error("Processed update cleanup failed");
    }
  },
} satisfies ExportedHandler<Env>;
