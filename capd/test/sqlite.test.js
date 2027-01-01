import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Backend selection happens when #db is imported. Isolate it from the
// Valkey and Workers tests, including when running the entire suite.
if (!process.env.CAP_SQLITE_TEST_DIR) {
  test("SQLite storage without a database server", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cap-sqlite-"));
    try {
      const child = Bun.spawn([process.execPath, "test", import.meta.path], {
        env: {
          ...process.env,
          CAP_SQLITE_TEST_DIR: dir,
          CAP_DB: "sqlite",
          DATA_DIR: dir,
          ADMIN_KEY: "sqlite-only-test-administrator-password",
          ADMIN_KEY_PREVIOUS: "",
          ANALYTICS: "off",
          CAP_UPDATE_CHECK: "off",
          VALKEY_URL: "invalid://unused",
        },
        stdout: "inherit",
        stderr: "inherit",
      });
      expect(await child.exited).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
} else {
  const { db, incrWithTtl, sweep, usesSqlite } = await import("#db");
  const file = join(process.env.CAP_SQLITE_TEST_DIR, "cap.sqlite");
  const disk = new Database(file, { readonly: true });
  afterAll(() => {
    disk.close();
    db.close();
  });

  const { initializeSite } = await import("../src/initial-site.js");
  const { deleteKey, siteFields } = await import("../src/server.js");
  const { hashSecret } = await import("../src/secret-hash.js");
  const { openSecret, sealSecret } = await import("../src/secret-box.js");
  const site = {
    CAP_SITE_KEY: "abc123",
    CAP_SECRET: "river-maple-lantern-pine",
    CAP_SITE_ORIGIN: "http://127.0.0.1",
    CAP_IP_HEADER: "X-Real-IP",
  };
  const record = `key:${site.CAP_SITE_KEY}`;
  const resetSite = () =>
    db.send("DEL", [
      record,
      "keys",
      "bootstrap:site",
      "settings:cors",
      "settings:headers",
    ]);

  test("site setup is optional and rejects incomplete inputs before writing", async () => {
    await resetSite();
    await initializeSite({});
    for (const change of [
      { CAP_SITE_KEY: undefined },
      { CAP_SITE_KEY: "bad/key" },
      { CAP_SECRET: undefined },
      { CAP_SECRET: "a".repeat(23) },
      { CAP_SECRET: `${site.CAP_SECRET}!` },
      { CAP_SECRET: `${site.CAP_SECRET}\n` },
      { CAP_SECRET: process.env.ADMIN_KEY },
      { CAP_SITE_ORIGIN: "https://example.org/path" },
      { CAP_IP_HEADER: "Bad: header" },
    ]) {
      await expect(initializeSite({ ...site, ...change })).rejects.toThrow();
    }
    expect(await db.exists(record)).toBe(false);
    expect(await db.smembers("keys")).toEqual([]);
  });

  test("the site, defaults and deletion marker commit together", async () => {
    await resetSite();
    const { stmt } = await import("#sql");
    stmt(`CREATE TRIGGER stop_insert BEFORE INSERT ON kv WHEN NEW.k='bootstrap:site'
          BEGIN SELECT RAISE(ABORT, 'fixture interruption'); END`).run();
    try {
      await expect(initializeSite(site)).rejects.toThrow(
        "fixture interruption",
      );
      expect(await db.smembers("keys")).toEqual([]);
      expect(await db.exists(record)).toBe(false);
      expect(await db.exists("settings:cors")).toBe(false);
    } finally {
      stmt("DROP TRIGGER stop_insert").run();
    }
    await initializeSite(site);
    expect(await db.smembers("keys")).toEqual([site.CAP_SITE_KEY]);
    expect(await db.hget(record, "secretHash")).toBe(
      hashSecret(site.CAP_SECRET),
    );
    const sealed = await db.hget(record, "secretEnc");
    expect(openSecret(site.CAP_SITE_KEY, sealed)).toBe(site.CAP_SECRET);
    expect(JSON.parse(await db.get("settings:cors")).origins).toEqual([
      site.CAP_SITE_ORIGIN,
    ]);
    expect(JSON.parse(await db.get("settings:headers")).ipHeader).toBe(
      "X-Real-IP",
    );
    expect(
      disk.query("SELECT 1 FROM kv WHERE v=?").get(site.CAP_SECRET),
    ).toBeNull();
  });

  test("restart keeps edits and requires the dashboard's rotated secret", async () => {
    await resetSite();
    await initializeSite(site);
    const jwt = await db.hget(record, "jwtSecret");
    expect(jwt).toBeTruthy();
    const config = JSON.stringify({ difficulty: 7 });
    await db.hmset(record, { name: "Edited", config });
    await db.set("settings:headers", "{}");
    await db.set("settings:cors", '{"origins":null}');
    const rotated = `sk-${"b".repeat(40)}`;
    await db.hmset(record, {
      secretHash: hashSecret(rotated),
      secretEnc: sealSecret(site.CAP_SITE_KEY, rotated),
    });
    await expect(initializeSite(site)).rejects.toThrow("does not match");
    await expect(
      initializeSite({ ...site, CAP_SITE_KEY: "wrong" }),
    ).rejects.toThrow("does not match");
    await initializeSite({ ...site, CAP_SECRET: rotated });
    expect(await db.hmget(record, ["name", "config", "jwtSecret"])).toEqual([
      "Edited",
      config,
      jwt,
    ]);
    expect(await db.get("settings:headers")).toBe("{}");
    expect(await db.get("settings:cors")).toBe('{"origins":null}');
  });

  test("a matching pre-existing dashboard site is adopted and stays deleted", async () => {
    await resetSite();
    await db.hmset(
      record,
      siteFields(site.CAP_SITE_KEY, site.CAP_SECRET, "Edited"),
    );
    await db.sadd("keys", site.CAP_SITE_KEY);
    await initializeSite(site);
    expect(await db.hget(record, "name")).toBe("Edited");
    await deleteKey(site.CAP_SITE_KEY);
    await initializeSite(site);
    expect(await db.smembers("keys")).toEqual([]);
    expect(await db.exists(record)).toBe(false);
  });

  test("existing instance settings survive first site creation", async () => {
    await resetSite();
    await db.set("settings:cors", '{"origins":["https://other.example"]}');
    await db.set("settings:headers", '{"ipHeader":"X-Client-IP"}');
    await initializeSite(site);
    expect(JSON.parse(await db.get("settings:cors")).origins).toEqual([
      "https://other.example",
    ]);
    expect(JSON.parse(await db.get("settings:headers")).ipHeader).toBe(
      "X-Client-IP",
    );
    await resetSite();
  });

  test("a different admin key cannot silently replace the saved one", async () => {
    await resetSite();
    await initializeSite(site);
    const original = process.env.ADMIN_KEY;
    try {
      process.env.ADMIN_KEY = "different-test-administrator-password";
      await expect(initializeSite(site)).rejects.toThrow("ADMIN_KEY");
    } finally {
      process.env.ADMIN_KEY = original;
    }
    await initializeSite(site);
    expect(await db.smembers("keys")).toEqual([site.CAP_SITE_KEY]);
  });

  test("replacement requires matching credentials for a dashboard site", async () => {
    await resetSite();
    await initializeSite(site);
    await deleteKey(site.CAP_SITE_KEY);
    const key = "def456";
    const secret = `sk-${"c".repeat(40)}`;
    const replacement = { ...site, CAP_SITE_KEY: key, CAP_SECRET: secret };
    await expect(initializeSite(replacement)).rejects.toThrow("does not match");
    await db.hmset(`key:${key}`, siteFields(key, secret, "Replacement"));
    await db.sadd("keys", key);
    await expect(
      initializeSite({ ...site, CAP_SITE_KEY: key }),
    ).rejects.toThrow("does not match");
    await initializeSite(replacement);
    expect(await db.get("bootstrap:site")).toBe(key);
    expect(await db.smembers("keys")).toEqual([key]);
    await deleteKey(key);
    await resetSite();
  });

  test("persists keys and binary settings in the configured directory", async () => {
    const { stmt } = await import("#sql");
    expect(usesSqlite).toBe(true);
    expect(await db.send("PING")).toBe("PONG");
    expect(disk.query("PRAGMA journal_mode").get().journal_mode).toBe("wal");
    // SQLite reports NORMAL as 1 on the connection that set it.
    expect(stmt("PRAGMA synchronous").first().synchronous).toBe(1);
    await db.hmset("key:test", { name: "site", config: "{}" });
    const site = disk.query("SELECT v FROM kv WHERE k = ? AND f = ?");
    expect(site.get("key:test", "name").v).toBe("site");
    const image = Buffer.from([0, 255, 128, 65]);
    await db.set("background", image);
    expect(await db.getBuffer("background")).toEqual(image);
  });

  test("only one redemption and one verification win a race", async () => {
    const { siteverifyServer } = await import("../src/siteverify.js");
    const race = (fn) => Promise.all(Array.from({ length: 32 }, fn));
    const claim = () => db.send("SET", ["used", "1", "NX", "EX", "60"]);
    expect((await race(claim)).filter(Boolean)).toEqual(["OK"]);
    expect(await claim()).toBeNull();
    await resetSite();
    await initializeSite(site);
    const response = `${site.CAP_SITE_KEY}:fixture:proof`;
    await db.set(`token:${response}`, String(Date.now() + 60000), "EX", 60);
    const replies = await race(() =>
      siteverifyServer.handle(
        new Request(`http://localhost/${site.CAP_SITE_KEY}/siteverify`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ secret: site.CAP_SECRET, response }),
        }),
      ),
    );
    expect(replies.filter((r) => r.ok)).toHaveLength(1);
    expect(replies.filter((r) => r.status === 404)).toHaveLength(31);
    expect(await db.get(`token:${response}`)).toBeNull();
  });

  test("a failed batch rolls back every statement", async () => {
    const { batch, stmt } = await import("#sql");
    const insert = () => stmt("INSERT INTO kv (k, t) VALUES ('once', 's')");
    expect(() => batch([insert(), insert()])).toThrow();
    expect(await db.exists("once")).toBe(false);
  });

  test("conditional updates and list cache swaps respect expiry", async () => {
    expect(await db.set("version", "a", "GET")).toBeNull();
    expect(await db.set("version", "b", "GET", "EX", 60)).toBe("a");
    expect(await db.set("version", "c", "XX", "PX", 0)).toBe("OK");
    expect(await db.set("version", "d", "XX")).toBeNull();
    expect(await db.set("version", "e", "GET")).toBeNull();
    expect(await db.get("version")).toBe("e");
  });

  test("expiry takes effect before the scheduled cleanup", async () => {
    await db.set("permanent", "keep");
    await db.set("expired", "stale", "PX", 0);
    expect(await db.getdel("expired")).toBeNull();
    await db.set("old", "used", "PX", 0);
    expect(await db.send("SET", ["old", "again", "NX", "EX", "60"])).toBe("OK");
    await db.set("trash", "1", "PX", 0);
    expect(await sweep(1, 1)).toBe(1);
    expect(await db.get("old")).toBe("again");
    expect(await db.get("permanent")).toBe("keep");
  });

  test("rate limits count concurrent requests in one window", async () => {
    const counts = await Promise.all(
      Array.from({ length: 32 }, () => incrWithTtl("bucket", 60)),
    );
    expect(counts).toEqual(Array.from({ length: 32 }, (_, i) => i + 1));
    expect(await db.send("TTL", ["bucket"])).toBeGreaterThan(0);
  });

  test("list edits invalidate cached results in Bun", async () => {
    const { addItems, createList, matchList, removeItems } = await import(
      "../src/policy/lists.js"
    );
    const id = await createList({ name: "Small", project: "p" });
    const ip = "198.51.100.7";
    const items = [{ kind: "ip", value: ip }];
    expect(await matchList(id, { ip })).toBeNull();
    await addItems(id, items);
    expect(await matchList(id, { ip })).toBe(`ip:${ip}`);
    await removeItems(id, items);
    expect(await matchList(id, { ip })).toBeNull();
  });
}
