# Check-in page

A front-desk kiosk page: type a phone number, tap **Check in**, see the person's
name and a running count go up by one. Unknown numbers get asked for a name and
are added on the spot.

Data lives in **Supabase (Postgres)** — not localStorage. Check in on your phone,
refresh on a laptop, and the count is the same.

| | |
|---|---|
| **Live page** | https://sherwinalegre.github.io/test-checkin-page/ |
| **Stack** | Static HTML/CSS/JS (no build step, no dependencies) + Supabase Postgres |
| **Hosting** | GitHub Pages |

---

## Setup (about 3 minutes)

The page ships without credentials, so you point it at your own Supabase project.

**1. Create the database**

In your Supabase project, open **SQL Editor → New query**, paste all of
[`supabase/schema.sql`](supabase/schema.sql), and run it. It's idempotent, so
re-running is safe.

**2. Connect the page**

Open the live page, click the **gear icon** (top right), and paste:

- **Project URL** — Supabase → *Settings → API*
- **Publishable / anon key** — Supabase → *Settings → API Keys*. Use the
  `sb_publishable_…` key, or the legacy `anon` JWT under the *Legacy API Keys*
  tab. Both work. Never paste a `service_role` or `sb_secret_…` key — those
  bypass RLS and would be visible in the browser.

Hit **Save & test**. You'll get `Connected. N check-in(s) today.` and the dot in
the corner turns green. The values are kept in that browser's localStorage, so
each kiosk device is set up once.

> Prefer to bake them in? Put them in [`config.js`](config.js) and redeploy —
> then the page is connected for everyone with no per-device setup.

**3. Use it**

Type any number → it's unknown → it asks for a name → they're added and checked
in. Type the same number again → straight to `Checked in: <name>`, count +1.

To see the UI without a backend, tick **Demo mode** in settings. It's clearly
labelled with a banner and saves nothing to a database.

---

## How it works

```
index.html / app.js / styles.css     the kiosk page (static, ~0 deps)
        │
        │  POST /rest/v1/rpc/check_in   { p_phone, p_name? }
        ▼
Supabase PostgREST
        │
        ▼
public.check_in()   ── SECURITY DEFINER ──▶  members / check_ins tables
public.checkin_stats()                        (RLS on, no policies)
```

**Two tables.** `members` (one row per person, phone stored normalized and
unique) and `check_ins` (one row per visit, FK to the member). Separating them
means a person's history is preserved and the count is just a row count.

**Two functions, and nothing else exposed.** RLS is enabled on both tables with
*no policies*, and `anon` has no table privileges — so the public anon key
cannot read your member list, even though it's visible in the page source. All
it can do is call `check_in()` and `checkin_stats()`. Both are
`SECURITY DEFINER` with a pinned `search_path`.

**Phone numbers are normalized in Postgres**, not the browser: digits only, and
a leading US/Canada `1` is dropped. So `(555) 123-4567`, `555-123-4567` and
`+1 555 123 4567` are all the same member rather than three duplicates. The
browser only formats for display; the database is the single source of truth.

**`check_in()` returns a status the UI branches on:**

| status | meaning |
|---|---|
| `checked_in` | known number — returns their name and today's count |
| `created` | new number + a name was supplied — member added, then checked in |
| `not_found` | new number, no name yet — the UI prompts for one |
| `invalid_phone` | fewer than 7 digits |

The unknown-number path is one round trip, not a separate lookup call, so
there's no window where two kiosks could both decide a number is new.

---

## Tests

Both suites run a **real Postgres** ([PGlite](https://pglite.dev), Postgres
compiled to WASM) loading the actual `schema.sql` — no mocked database.

```bash
cd tests
npm install
npm run test:schema   # 27 checks — SQL functions, RLS, grants, idempotency
npm run test:e2e      # 40 checks — the real page in headless Chrome
```

`test:e2e` serves the real `index.html`/`app.js` and puts a PostgREST-shaped
server in front of that real Postgres, so the browser exercises the production
code path end to end — keypad taps, the new-member prompt, the count
incrementing, persistence across a reload, and a rejected anon key. It finishes
by asserting what actually landed in the database.

Both suites pass: **27/27** and **40/40**.

Two bugs were found and fixed this way: `+1`-prefixed numbers created duplicate
members, and the schema depended on the `pgcrypto` extension unnecessarily
(`gen_random_uuid()` has been core Postgres since v13).

---

## Trade-offs

- **Credentials are entered per-browser** rather than committed. It keeps keys
  out of the repo, at the cost of a one-time setup per kiosk. `config.js` is
  there if you'd rather bake them in.
- **`checkin_stats()` exposes recent first names** to anyone with the anon key —
  that's the "Recent" board, which is the point of a kiosk display. Drop the
  `recent` key from the function if you don't want it.
- **Repeat check-ins are allowed.** Tapping the same number twice counts twice,
  which matches the spec. The button disables during the request to stop
  double-submits; a "already checked in today" guard would be a one-line change
  in `check_in()`.
- **Counts are "today" in the database's timezone** (UTC on Supabase by
  default). For a venue in another timezone, change `date_trunc('day', now())`
  to use `now() at time zone 'America/New_York'` or similar.
- **No auth or rate limiting.** Anyone with the URL can check someone in. Fine
  for a tablet on a desk, not for a public link — that would want Supabase Auth
  or a per-device token.
