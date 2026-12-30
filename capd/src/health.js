import { Elysia } from "elysia";
import { db } from "#db";
import { runtime, sleep } from "#platform";

const DB_TIMEOUT_MS = 2_000;
const DB_CHECK_REUSE_MS = 1_000;

let dbCheck = null;
let dbCheckedAt = 0;

export const healthServer = new Elysia({ detail: { tags: ["Health"] } })
  .get("/health/live", () => ({ status: "ok" }), {
    detail: { description: "Answers as long as the process is running" },
  })
  .get(
    "/health",
    async ({ set }) => {
      if (
        runtime !== "bun" ||
        !dbCheck ||
        Date.now() - dbCheckedAt >= DB_CHECK_REUSE_MS
      ) {
        dbCheckedAt = Date.now();
        dbCheck = Promise.race([
          db.send("PING", []).then((reply) => reply === "PONG"),
          sleep(DB_TIMEOUT_MS).then(() => false),
        ]).catch(() => false);
      }
      if (await dbCheck) return { status: "ok" };
      set.status = 503;
      return { status: "unavailable" };
    },
    {
      detail: {
        description:
          "Returns 200 when the database answers within 2 seconds, 503 otherwise",
      },
    },
  );
