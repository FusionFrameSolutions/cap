// Import only the selected backend: the Valkey client connects on import.
const backend = process.env.CAP_DB || "valkey";
if (backend !== "valkey" && backend !== "sqlite")
  throw new Error("CAP_DB must be valkey or sqlite");

export const usesSqlite = backend === "sqlite";
export const { db, hgetall, incrWithTtl, swapValues, sweep } = usesSqlite
  ? await import("./workers/db.js")
  : await import("./db.js");
