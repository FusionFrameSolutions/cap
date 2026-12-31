import { db, sweep, usesSqlite } from "#db";
import { stopLive } from "#live";
import { createApp, startup } from "./app.js";
import { deprecated } from "./config.js";
import { closeEvents } from "./events/index.js";

if (process.env.SERVER_PORT && !process.env.PORT)
  deprecated("SERVER_PORT", "SERVER_PORT is deprecated. Use PORT instead.");
const serverPort = process.env.PORT || process.env.SERVER_PORT || 3000;
const serverHostname = process.env.SERVER_HOSTNAME || "0.0.0.0";
const SHUTDOWN_TIMEOUT_MS = 8_000;
const MAX_BODY_BYTES = 1024 * 1024;

if (usesSqlite) {
  const { initializeSite } = await import("./initial-site.js");
  await initializeSite(process.env);
  delete process.env.CAP_SECRET;
}
await startup();

// Expiry is checked on every read. Reclaim space in small batches so a
// backlog after downtime doesn't block the HTTP server for a long sweep.
if (usesSqlite) {
  setInterval(() => {
    sweep(1000, 1).catch((e) => console.warn("[cap] SQLite sweep:", e.message));
  }, 1000).unref();
}

const app = createApp({
  serve: {
    port: serverPort,
    hostname: serverHostname,
    maxRequestBodySize: MAX_BODY_BYTES,
  },
  websocket: { maxPayloadLength: 4096, idleTimeout: 60 },
}).listen(serverPort);

console.log(`🧢 Cap running on http://${serverHostname}:${serverPort}`);

let shuttingDown = false;
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, async () => {
    if (shuttingDown) process.exit(1);
    shuttingDown = true;
    console.log(`🧢 ${signal} received, finishing in-flight requests`);
    setTimeout(() => {
      console.error("🧢 requests still running after 8 s, exiting anyway");
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS).unref();
    stopLive();
    await app.stop();
    await closeEvents().catch(() => {});
    db.close();
    process.exit(0);
  });
}
