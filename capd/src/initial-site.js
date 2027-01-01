import { db } from "#db";
import { batch, stmt } from "#sql";
import { headerNames } from "./policy/header-names.js";
import { openSecret } from "./secret-box.js";
import { verifySecret } from "./secret-hash.js";
import { siteFields } from "./server.js";

// This marker survives dashboard deletion. An operator can select another
// existing site by supplying its matching key and secret.
const marker = "bootstrap:site";

export async function initializeSite(env) {
  const {
    CAP_SITE_KEY: key,
    CAP_SECRET: secret,
    CAP_SITE_ORIGIN: origin,
    CAP_IP_HEADER: ipHeader,
  } = env;
  if ([key, secret, origin, ipHeader].every((v) => v === undefined)) return;
  if (!/^[a-z0-9]{1,64}$/.test(key ?? ""))
    throw new Error(
      "CAP_SITE_KEY must contain 1–64 lowercase letters or digits",
    );
  if (!/^[A-Za-z0-9_-]{24,}$/.test(secret ?? ""))
    throw new Error(
      "CAP_SECRET must contain at least 24 ASCII letters, digits, underscores or hyphens",
    );
  if (secret === process.env.ADMIN_KEY)
    throw new Error("CAP_SECRET and ADMIN_KEY must be different");

  const previous = await db.get(marker);
  const listed = await db.sismember("keys", key);
  if (await db.exists(`key:${key}`)) {
    const [hash, sealed] = await db.hmget(`key:${key}`, [
      "secretHash",
      "secretEnc",
    ]);
    if (!listed || !verifySecret(secret, hash))
      throw new Error(
        "Configured Cap site or verification secret does not match SQLite",
      );
    if (sealed && openSecret(key, sealed) !== secret)
      throw new Error(
        "Cannot open the saved Cap secret; check ADMIN_KEY and ADMIN_KEY_PREVIOUS",
      );
    if (previous !== key) await db.set(marker, key);
    return;
  }
  if (!listed && previous === key) {
    console.warn(
      "[cap] The configured site was deleted. Leaving it deleted; verification is unavailable.",
    );
    return;
  }
  if (previous || (await db.scard("keys")))
    throw new Error(
      "CAP_SITE_KEY does not match an existing site in this SQLite database",
    );

  // Publish the site, dashboard index, marker and missing defaults together.
  // A crash before commit leaves a fresh database safe to retry.
  const fields = siteFields(key, secret, key);
  const statements = Object.entries(fields).map(([field, value]) =>
    stmt(
      "INSERT INTO kv (k,f,t,v) VALUES (?,?,'h',?)",
      `key:${key}`,
      field,
      value,
    ),
  );
  statements.push(
    stmt("INSERT INTO kv (k,f,t,v) VALUES ('keys',?,'z','')", key),
    stmt("INSERT INTO kv (k,t,v) VALUES (?,'s',?)", marker, key),
  );
  const defaults = (name, value) =>
    statements.push(
      stmt(
        "INSERT OR IGNORE INTO kv (k,t,v) VALUES (?,'s',?)",
        name,
        JSON.stringify(value),
      ),
    );
  if (origin !== undefined) {
    if (
      !URL.canParse(origin) ||
      !/^https?:\/\//.test(origin) ||
      new URL(origin).origin !== origin
    )
      throw new Error("CAP_SITE_ORIGIN must be a single HTTP or HTTPS origin");
    defaults("settings:cors", { origins: [origin] });
  }
  if (ipHeader !== undefined) {
    if (headerNames([ipHeader])[0] !== ipHeader)
      throw new Error("Invalid CAP_IP_HEADER");
    defaults("settings:headers", {
      ipHeader,
      countryHeader: "",
      asnHeader: "",
    });
  }
  batch(statements);
}
