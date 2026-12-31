import { env } from "cloudflare:workers";

export const stmt = (query, ...args) => env.DB.prepare(query).bind(...args);
export const batch = (statements) =>
  statements.length ? env.DB.batch(statements) : Promise.resolve([]);
export const close = () => {};
