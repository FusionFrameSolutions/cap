<div align="center">
    <br/>
    <p>
        <img src="/docs/public/logo.png" alt="cap logo" width="80" />
    </p>
    <p>
        a privacy-first and self-hosted CAPTCHA.
        <br>
        <a href="https://trycap.dev/?utm_source=github&utm_campaign=read_docs">read the docs</a> or <a href="https://trycap.dev/guide/demo?utm_source=github&utm_campaign=demo_link">try the demo</a>
    </p>
    <br/>
    <a href="https://trycap.dev/guide/demo?utm_source=github&utm_campaign=captcha_animated">
        <img src="./assets/captcha-animated.svg" alt="cap widget" width="270" />
    </a>
    <br/>
</div>

## Why Deskie forked Cap

Deskie uses Cap to make it harder for bots to start live chats in bulk.
We wanted to run Cap's challenge engine, dashboard and analytics in
**one self-hosted container**. Each deployment needed to be ready to verify
tokens on first startup and keep its settings and event history across upgrades.

Upstream Cap's standalone server (`capd`) relies on Valkey for site settings,
verification tokens and live dashboard updates. Cap's SQL implementation
was tied to Cloudflare Workers and D1. We needed a way to run those queries
inside `capd` against a local file.

The fork adds SQLite support to `capd` and automates the initial site setup.
Deskie can now run Cap without a separate database service or a Cloudflare
account. The browser widget, challenge engine and verification API are unchanged.

## How the fork works

### Local storage for the standalone server

We separated [Cap's SQL queries](capd/src/workers/db.js) from the
[code that sends them to D1](capd/src/workers/sql.js). With `CAP_DB=sqlite`,
the standalone server [loads only the SQLite backend](capd/src/storage.js).
The [SQLite adapter](capd/src/sqlite.js) runs those queries using Bun's
built-in `bun:sqlite` driver and groups related writes into transactions.
Valkey remains the default for Bun, and the Workers build still uses D1.

Each Deskie deployment gives Cap its own persistent volume. SQLite stores
site settings, sessions and tokens in `cap.sqlite`. Cap's existing DuckDB
backend stores analytics events in `events.duckdb`. One `capd` process owns
both files, so Deskie stops the old container before starting its replacement.

### Automatic site setup

Normally, an administrator creates a site in the dashboard and copies its
credentials into the application. Deskie supplies `CAP_SITE_KEY` and
`CAP_SECRET` at deployment time. On first startup, the
[site initializer](capd/src/initial-site.js) uses the dashboard's
[site creation code](capd/src/server.js). One transaction saves the site,
adds it to the dashboard, sets any missing defaults for the allowed origin
and client IP header, and records that setup has run.

On later starts, Cap checks the supplied credentials against the saved site
and stops if they conflict. It leaves dashboard edits intact. The setup
record survives deletion, so a restart cannot accidentally recreate a site
that an administrator removed.

### Single-use tokens and expiry

When Deskie [verifies a token](capd/src/siteverify.js), SQLite reads and
deletes it in one `DELETE … RETURNING` statement. If two requests submit
the same token at once, only one can retrieve it.

If a browser disconnects after solving a challenge, its token may never
reach Deskie. Valkey expires unused tokens automatically. In SQLite mode,
Cap checks expiry on every read, so an expired token is invalid even if
its row still exists.
A [cleanup task](capd/src/index.js) removes up to 1,000 expired rows per
second to clear any backlog in small batches.

SQLite uses write-ahead logging with `synchronous=NORMAL` to avoid a disk
sync on every commit. A power failure or operating system crash can undo
recent writes, including the deletion of an unexpired token.

### Live dashboard updates

Upstream Cap uses Valkey to relay notifications between server instances.
In Deskie, the process that saves events also serves the dashboard.
After DuckDB saves a batch, Cap [notifies the dashboard](capd/src/live.js)
directly over the existing WebSocket connections for the affected sites.

## what's cap?

cap is a self-hosted and privacy-first captcha alternative that doesn't force your users to click on traffic lights. there are no puzzles, no tracking, and no third parties watching your visitors.

instead, the user's browser quietly solves a few small challenges in the background, such as gpu-resistant proof-of-work and instrumentation, which can also be configured to stop autonomous AI agents from using up your resources.

it has no dependencies by default, is 200x smaller than hCaptcha, and you can run it with docker, on workers or on railway. it's already used in production by large companies like [bunny.net](https://bunny.net) and [adguard](https://adguard.com).

cap is fully free and self-hosted. it sets no cookies and does no tracking. any language can verify a token with one POST to `/siteverify`, and [cap gate](https://trycap.dev/guide/gate/other-languages) has clients for go, rust, python, php, ruby, java, .net and wordpress.

<img src="./assets/dashboard.webp" alt="The Cap dashboard, with a week of challenges as a 3D chart and a list of blocked bots" width="100%" />

### license

cap is licensed under [apache 2.0](LICENSE).

<br/>

[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/9920/badge?v=gold)](https://www.bestpractices.dev/projects/9920) [![jsdelivr](https://data.jsdelivr.com/v1/package/npm/@cap.js/wasm/badge)](https://www.jsdelivr.com/package/npm/@cap.js/wasm)
