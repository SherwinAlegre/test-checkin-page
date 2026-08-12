/* End-to-end: the real index.html/app.js in a real browser, talking to a
   PostgREST-shaped server backed by real Postgres (PGlite) running the real
   schema.sql. Nothing about the app's production code path is stubbed. */

import { PGlite } from "@electric-sql/pglite";
import puppeteer from "puppeteer";
import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ANON = "test-anon-key";

let pass = 0, fail = 0;
const check = (label, cond, got) => {
  if (cond) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}\n       got: ${JSON.stringify(got)}`); }
};

// ---------- real Postgres with the real schema ----------
const db = new PGlite();
await db.exec(`create role anon; create role authenticated;`);
await db.exec(readFileSync(join(ROOT, "supabase/schema.sql"), "utf8"));

// ---------- PostgREST-shaped server + static files ----------
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");

  if (url.pathname.startsWith("/rest/v1/rpc/")) {
    const fn = url.pathname.split("/").pop();

    // PostgREST rejects a bad/missing apikey before it ever reaches Postgres.
    if (req.headers.apikey !== ANON) {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end(JSON.stringify({ message: "Invalid API key" }));
    }

    let raw = "";
    for await (const c of req) raw += c;
    const args = raw ? JSON.parse(raw) : {};

    try {
      let out;
      if (fn === "check_in") {
        out = (await db.query("select check_in($1,$2) as o",
          [args.p_phone ?? null, args.p_name ?? null])).rows[0].o;
      } else if (fn === "checkin_stats") {
        out = (await db.query("select checkin_stats() as o")).rows[0].o;
      } else {
        res.writeHead(404, { "content-type": "application/json" });
        return res.end(JSON.stringify({ code: "PGRST202", message: "not found" }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(out));
    } catch (e) {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ message: e.message }));
    }
  }

  const p = join(ROOT, url.pathname === "/" ? "index.html" : url.pathname.slice(1));
  if (!existsSync(p)) { res.writeHead(404); return res.end("nope"); }
  res.writeHead(200, { "content-type": MIME[extname(p)] || "text/plain" });
  res.end(readFileSync(p));
});

await new Promise((r) => server.listen(0, r));
const PORT = server.address().port;
const ORIGIN = `http://localhost:${PORT}`;
console.log(`server on ${ORIGIN}\n`);

// ---------- browser ----------
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.setViewport({ width: 420, height: 900 });

const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

// Pre-seed config the way a user would via the settings dialog.
await page.evaluateOnNewDocument((origin, key) => {
  localStorage.setItem("checkin.config.v1",
    JSON.stringify({ url: origin, key, demo: false }));
}, ORIGIN, ANON);

await page.goto(ORIGIN, { waitUntil: "networkidle0" });

const text = (sel) => page.$eval(sel, (e) => e.textContent.trim());
const visible = (sel) => page.$eval(sel, (e) => !e.hasAttribute("hidden"));
const tapKeys = async (digits) => {
  for (const d of digits) await page.click(`#keypad button[data-key="${d}"]`);
};

console.log("first load");
check("count starts at 0", (await text("#count")) === "0", await text("#count"));
check("connection dot is green", (await page.$eval("#conn-dot", (e) => e.dataset.state)) === "on");
check("phone pane is the one showing", await visible("#pane-phone"));
check("demo banner hidden", !(await visible("#demo-banner")));

console.log("\nkeypad + formatting");
await tapKeys("5551234567");
check("keypad formats as (555) 123-4567",
  (await page.$eval("#phone", (e) => e.value)) === "(555) 123-4567",
  await page.$eval("#phone", (e) => e.value));
await page.click('#keypad button[data-key="back"]');
check("backspace drops a digit",
  (await page.$eval("#phone", (e) => e.value)) === "(555) 123-456",
  await page.$eval("#phone", (e) => e.value));
await page.click('#keypad button[data-key="7"]');
check("retyping restores (555) 123-4567",
  (await page.$eval("#phone", (e) => e.value)) === "(555) 123-4567",
  await page.$eval("#phone", (e) => e.value));

console.log("\nunknown number -> asks for a name (bonus flow)");
await page.click("#btn-checkin");
await page.waitForSelector("#pane-new:not([hidden])", { timeout: 5000 });
check("name pane appears", await visible("#pane-new"));
check("it shows the number it didn't recognize",
  (await text("#new-phone")) === "(555) 123-4567", await text("#new-phone"));
check("count has not moved yet", (await text("#count")) === "0", await text("#count"));

await page.type("#name", "Jane Doe");
await page.click("#btn-add");
await page.waitForSelector("#pane-result:not([hidden])", { timeout: 5000 });

console.log("\nnew member checked in");
check('shows "Checked in"', (await text(".result-kicker")).toLowerCase() === "checked in");
check("shows the name", (await text("#result-name")) === "Jane Doe", await text("#result-name"));
check("count went to 1", (await text("#count")) === "1", await text("#count"));
check("welcome note shown", (await text("#result-note")).includes("Welcome"));

console.log("\nreturning member: phone only, no name asked");
await page.click("#btn-next");
await page.waitForSelector("#pane-phone:not([hidden])");
await tapKeys("5551234567");
await page.click("#btn-checkin");
await page.waitForSelector("#pane-result:not([hidden])", { timeout: 5000 });
check("name recalled from the phone number",
  (await text("#result-name")) === "Jane Doe", await text("#result-name"));
check("count went up by 1 -> 2", (await text("#count")) === "2", await text("#count"));
check("no welcome note for a returning member", (await text("#result-note")) === "");

console.log("\nsame person, typed with a +1 country code");
await page.click("#btn-next");
await page.waitForSelector("#pane-phone:not([hidden])");
await tapKeys("15551234567");
await page.click("#btn-checkin");
await page.waitForSelector("#pane-result:not([hidden])", { timeout: 5000 });
check("still recognised as Jane Doe (no duplicate member)",
  (await text("#result-name")) === "Jane Doe", await text("#result-name"));
check("count went up by 1 -> 3", (await text("#count")) === "3", await text("#count"));

console.log("\nsecond person");
await page.click("#btn-next");
await page.waitForSelector("#pane-phone:not([hidden])");
await tapKeys("5559998888");
await page.click("#btn-checkin");
await page.waitForSelector("#pane-new:not([hidden])", { timeout: 5000 });
await page.type("#name", "Bob Smith");
await page.click("#btn-add");
await page.waitForSelector("#pane-result:not([hidden])", { timeout: 5000 });
check("Bob checked in", (await text("#result-name")) === "Bob Smith", await text("#result-name"));
check("count went up by 1 -> 4", (await text("#count")) === "4", await text("#count"));

console.log("\nrecent list");
await page.waitForFunction(
  () => document.querySelectorAll("#recent-list li").length >= 4, { timeout: 5000 });
const recent = await page.$$eval("#recent-list li", (ls) => ls.map((l) => l.firstChild.textContent));
check("newest check-in is at the top", recent[0] === "Bob Smith", recent);
check("lists 4 check-ins", recent.length === 4, recent);

console.log("\nvalidation");
await page.click("#btn-next");
await page.waitForSelector("#pane-phone:not([hidden])");
await tapKeys("123");
await page.click("#btn-checkin");
await new Promise((r) => setTimeout(r, 300));
check("short number is rejected client-side",
  (await text("#msg")).toLowerCase().includes("full phone"), await text("#msg"));
check("count unchanged by the rejected attempt", (await text("#count")) === "4", await text("#count"));

console.log("\nempty name is rejected");
await page.click('#keypad button[data-key="clear"]');
await tapKeys("5557776666");
await page.click("#btn-checkin");
await page.waitForSelector("#pane-new:not([hidden])", { timeout: 5000 });
await page.click("#btn-add");
await new Promise((r) => setTimeout(r, 300));
check("still on the name pane", await visible("#pane-new"));
check("asks for a name", (await text("#msg")).toLowerCase().includes("name"), await text("#msg"));

console.log("\npersistence across a reload");
await page.reload({ waitUntil: "networkidle0" });
check("count survives a page reload (data is server-side)",
  (await text("#count")) === "4", await text("#count"));

console.log("\nproject URL pasted with /rest/v1/ still works");
for (const suffix of ["/rest/v1/", "/rest/v1", "/"]) {
  const p = await browser.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.evaluateOnNewDocument((origin, key, sfx) => {
    localStorage.setItem("checkin.config.v1",
      JSON.stringify({ url: origin + sfx, key, demo: false }));
  }, ORIGIN, ANON, suffix);
  await p.goto(ORIGIN, { waitUntil: "networkidle0" });
  const state = await p.$eval("#conn-dot", (e) => e.dataset.state);
  const shown = await p.$eval("#count", (e) => e.textContent.trim());
  check(`"...${suffix}" connects anyway`, state === "on" && shown === "4", { state, shown });
  await p.close();
}

console.log("\nbad credentials surface an error");
const badPage = await browser.newPage();
badPage.on("pageerror", (e) => errors.push(String(e)));
await badPage.evaluateOnNewDocument((origin) => {
  localStorage.setItem("checkin.config.v1",
    JSON.stringify({ url: origin, key: "wrong-key", demo: false }));
}, ORIGIN);
await badPage.goto(ORIGIN, { waitUntil: "networkidle0" });
await badPage.waitForFunction(
  () => document.getElementById("msg").dataset.tone === "error", { timeout: 5000 });
const badMsg = await badPage.$eval("#msg", (e) => e.textContent.trim());
check("shows an error on a rejected key", badMsg.toLowerCase().includes("anon key"), badMsg);
check("connection dot turns red",
  (await badPage.$eval("#conn-dot", (e) => e.dataset.state)) === "error");
check("count is not faked when the backend refuses",
  (await badPage.$eval("#count", (e) => e.textContent.trim())) === "—",
  await badPage.$eval("#count", (e) => e.textContent.trim()));
await badPage.close();

console.log("\nunconfigured -> settings dialog opens");
const freshPage = await browser.newPage();
freshPage.on("pageerror", (e) => errors.push(String(e)));
await freshPage.evaluateOnNewDocument(() => localStorage.clear());
await freshPage.goto(ORIGIN, { waitUntil: "networkidle0" });
check("settings dialog auto-opens when nothing is configured",
  await freshPage.$eval("#settings", (d) => d.open));
check("prompt explains what's missing",
  (await freshPage.$eval("#msg", (e) => e.textContent)).toLowerCase().includes("not connected"),
  await freshPage.$eval("#msg", (e) => e.textContent));

console.log("\ndemo mode is clearly labelled");
await freshPage.evaluate(() => {
  document.getElementById("cfg-demo").checked = true;
  document.getElementById("cfg-save").click();
});
await freshPage.waitForSelector("#demo-banner:not([hidden])", { timeout: 5000 });
check("demo banner is visible", await freshPage.$eval("#demo-banner", (e) => !e.hidden));
check("banner says nothing is saved",
  (await freshPage.$eval("#demo-banner", (e) => e.textContent)).toLowerCase().includes("nothing is being saved"));
check("dot shows demo state",
  (await freshPage.$eval("#conn-dot", (e) => e.dataset.state)) === "demo");
await freshPage.close();

// ---------- server-side truth ----------
console.log("\nwhat actually landed in Postgres");
const members = await db.query("select phone, name from members order by created_at");
check("2 members stored", members.rows.length === 2, members.rows);
check("phones stored normalized",
  members.rows.map((m) => m.phone).join(",") === "5551234567,5559998888",
  members.rows.map((m) => m.phone));
const cnt = await db.query("select count(*)::int as n from check_ins");
check("4 check-ins stored", cnt.rows[0].n === 4, cnt.rows[0]);

check("no uncaught JS errors on the page", errors.length === 0, errors);

await browser.close();
server.close();
await db.close();

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
