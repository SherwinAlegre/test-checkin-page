import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";

const SCHEMA = new URL("../supabase/schema.sql", import.meta.url);

const db = new PGlite();
let pass = 0, fail = 0;

function check(label, cond, got) {
  if (cond) { pass++; console.log(`  ok   ${label}`); }
  else { fail++; console.log(`  FAIL ${label}\n       got: ${JSON.stringify(got)}`); }
}

// Supabase ships these roles; PGlite doesn't. Create them so grants apply.
await db.exec(`create role anon; create role authenticated;`);

const sql = readFileSync(SCHEMA, "utf8");
try {
  await db.exec(sql);
  console.log("schema applied\n");
} catch (e) {
  console.error("SCHEMA FAILED:", e.message);
  process.exit(1);
}

const rpc = async (fn, args) => {
  const list = args.map((_, i) => `$${i + 1}`).join(", ");
  const r = await db.query(`select ${fn}(${list}) as out`, args);
  return r.rows[0].out;
};

console.log("check_in()");

let r = await rpc("check_in", ["(555) 123-4567", null]);
check("unknown number without a name -> not_found", r.status === "not_found", r);
check("  and it returns normalized digits", r.phone === "5551234567", r);

r = await rpc("check_in", ["555-123-4567", "Jane Doe"]);
check("unknown number with a name -> created", r.status === "created", r);
check("  count is 1", r.today_count === 1, r);
check("  name echoed back", r.name === "Jane Doe", r);

r = await rpc("check_in", ["5551234567", null]);
check("known number -> checked_in", r.status === "checked_in", r);
check("  count went up by 1", r.today_count === 2, r);
check("  name looked up from the phone", r.name === "Jane Doe", r);

r = await rpc("check_in", ["+1 (555) 123 4567", null]);
check("country code +1 hits the same member", r.name === "Jane Doe" && r.today_count === 3, r);

r = await rpc("check_in", ["  555.123.4567  ", null]);
check("dots and stray spaces hit the same member", r.name === "Jane Doe" && r.today_count === 4, r);

r = await rpc("check_in", ["5551234567", "Impostor"]);
check("existing member's name is NOT overwritten", r.name === "Jane Doe", r);

r = await rpc("check_in", ["12345", null]);
check("too-short number -> invalid_phone", r.status === "invalid_phone", r);

r = await rpc("check_in", ["", null]);
check("empty number -> invalid_phone", r.status === "invalid_phone", r);

r = await rpc("check_in", ["5559998888", "   "]);
check("whitespace-only name is treated as no name", r.status === "not_found", r);

r = await rpc("check_in", ["5559998888", "Bob Smith"]);
check("second member created", r.status === "created" && r.today_count === 6, r);

console.log("\ncheckin_stats()");

const s = await rpc("checkin_stats", []);
check("today_count matches", s.today_count === 6, s);
check("recent capped at 5", s.recent.length === 5, s.recent.length);
check("newest first", s.recent[0].name === "Bob Smith", s.recent[0]);
check("recent rows carry a timestamp", typeof s.recent[0].at === "string", s.recent[0]);

console.log("\ndata integrity");

const m = await db.query("select count(*)::int as n from members");
check("exactly 2 members across all check-ins", m.rows[0].n === 2, m.rows[0]);

const c = await db.query("select count(*)::int as n from check_ins");
check("6 check_in rows", c.rows[0].n === 6, c.rows[0]);

const rls = await db.query(`
  select relname, relrowsecurity from pg_class
  where relname in ('members','check_ins') order by relname`);
check("RLS enabled on both tables", rls.rows.every((x) => x.relrowsecurity === true), rls.rows);

const pol = await db.query(`select count(*)::int as n from pg_policies where schemaname='public'`);
check("no policies -> tables unreachable by anon", pol.rows[0].n === 0, pol.rows[0]);

const grants = await db.query(`
  select table_name, privilege_type from information_schema.role_table_grants
  where grantee in ('anon','authenticated') and table_schema='public'`);
check("anon has no direct table privileges", grants.rows.length === 0, grants.rows);

const fnAcl = await db.query(`
  select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon_exec
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname='public' and p.proname in ('check_in','checkin_stats','normalize_phone')
  order by p.proname`);
const acl = Object.fromEntries(fnAcl.rows.map((x) => [x.proname, x.anon_exec]));
check("anon CAN execute check_in", acl.check_in === true, acl);
check("anon CAN execute checkin_stats", acl.checkin_stats === true, acl);

console.log("\nre-running the schema (idempotency)");
try {
  await db.exec(sql);
  const after = await db.query("select count(*)::int as n from check_ins");
  check("re-run succeeds and keeps data", after.rows[0].n === 6, after.rows[0]);
} catch (e) {
  check("re-run succeeds", false, e.message);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
