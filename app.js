/* Check-in page — talks to Supabase over PostgREST. No dependencies. */

(() => {
  "use strict";

  const CFG_KEY  = "checkin.config.v1";
  const DEMO_KEY = "checkin.demo.v1";

  const $ = (id) => document.getElementById(id);

  const el = {
    banner:     $("demo-banner"),
    dot:        $("conn-dot"),
    count:      $("count"),
    panePhone:  $("pane-phone"),
    paneNew:    $("pane-new"),
    paneResult: $("pane-result"),
    phone:      $("phone"),
    keypad:     $("keypad"),
    btnCheckin: $("btn-checkin"),
    newPhone:   $("new-phone"),
    name:       $("name"),
    btnAdd:     $("btn-add"),
    btnCancel:  $("btn-cancel"),
    resultName: $("result-name"),
    resultNote: $("result-note"),
    btnNext:    $("btn-next"),
    msg:        $("msg"),
    recent:     $("recent"),
    recentList: $("recent-list"),
    dialog:     $("settings"),
    cfgUrl:     $("cfg-url"),
    cfgKey:     $("cfg-key"),
    cfgDemo:    $("cfg-demo"),
    cfgSave:    $("cfg-save"),
    cfgCancel:  $("cfg-cancel"),
    testResult: $("test-result")
  };

  let pendingPhone = "";   // phone awaiting a name in the new-member flow
  let busy = false;

  // ------------------------------------------------------------------
  // config
  // ------------------------------------------------------------------

  // Supabase shows the endpoint as https://xxx.supabase.co/rest/v1/, but we
  // append /rest/v1/rpc/... ourselves — so tolerate either being pasted in.
  function cleanUrl(u) {
    return String(u || "").trim()
      .replace(/\/+$/, "")
      .replace(/\/rest(\/v1)?$/i, "");
  }

  function getConfig() {
    const base = window.CHECKIN_CONFIG || {};
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(CFG_KEY) || "{}"); } catch { /* ignore */ }

    return {
      url:  cleanUrl(saved.url ?? base.SUPABASE_URL),
      key:  String(saved.key ?? base.SUPABASE_ANON_KEY ?? "").trim(),
      demo: saved.demo === true
    };
  }

  function saveConfig(cfg) {
    localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
  }

  const isConnected = () => {
    const c = getConfig();
    return c.demo || (!!c.url && !!c.key);
  };

  // ------------------------------------------------------------------
  // backend: Supabase RPC, or an in-browser stand-in for demo mode
  // ------------------------------------------------------------------

  async function rpc(fn, args) {
    const { url, key, demo } = getConfig();
    if (demo) return demoRpc(fn, args);

    if (!url || !key) throw new Error("NOT_CONFIGURED");

    let res;
    try {
      res = await fetch(`${url}/rest/v1/rpc/${fn}`, {
        method:  "POST",
        headers: {
          "apikey":        key,
          "Authorization": `Bearer ${key}`,
          "Content-Type":  "application/json"
        },
        body: JSON.stringify(args || {})
      });
    } catch {
      throw new Error("Can't reach Supabase. Check the project URL and your connection.");
    }

    const text = await res.text();

    if (!res.ok) {
      let detail = text;
      try {
        const body = JSON.parse(text);
        detail = body.message || body.error_description || body.error || text;
        if (body.code === "PGRST202") {
          detail = "Function not found — run supabase/schema.sql in the SQL editor.";
        }
      } catch { /* non-JSON body */ }
      if (res.status === 401) detail = "Rejected the anon key — double-check it.";
      throw new Error(detail || `Request failed (${res.status})`);
    }

    return text ? JSON.parse(text) : null;
  }

  // Demo backend: same shapes as the SQL functions, kept in localStorage so the
  // UI is explorable without a project. Deliberately NOT the real path.
  function demoRpc(fn, args) {
    const load = () => {
      try { return JSON.parse(localStorage.getItem(DEMO_KEY) || '{"members":[],"checkins":[]}'); }
      catch { return { members: [], checkins: [] }; }
    };
    const save = (d) => localStorage.setItem(DEMO_KEY, JSON.stringify(d));
    const startOfDay = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
    const db = load();
    const todayCount = () => db.checkins.filter((c) => new Date(c.at).getTime() >= startOfDay()).length;

    if (fn === "checkin_stats") {
      const recent = [...db.checkins].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5)
        .map((c) => ({ name: (db.members.find((m) => m.phone === c.phone) || {}).name || "?", at: c.at }));
      return Promise.resolve({ today_count: todayCount(), recent });
    }

    if (fn === "check_in") {
      const phone = normalizePhone(args.p_phone);
      if (phone.length < 7) return Promise.resolve({ status: "invalid_phone" });

      let member = db.members.find((m) => m.phone === phone);
      let created = false;

      if (!member) {
        const name = String(args.p_name || "").trim();
        if (!name) return Promise.resolve({ status: "not_found", phone });
        member = { phone, name };
        db.members.push(member);
        created = true;
      }

      db.checkins.push({ phone, at: new Date().toISOString() });
      save(db);

      return Promise.resolve({
        status: created ? "created" : "checked_in",
        name: member.name,
        phone,
        today_count: todayCount()
      });
    }

    return Promise.reject(new Error(`Unknown function ${fn}`));
  }

  // ------------------------------------------------------------------
  // view helpers
  // ------------------------------------------------------------------

  function showPane(which) {
    el.panePhone.hidden  = which !== "phone";
    el.paneNew.hidden    = which !== "new";
    el.paneResult.hidden = which !== "result";
  }

  function say(text, tone) {
    el.msg.textContent = text || "";
    if (tone) el.msg.dataset.tone = tone;
    else delete el.msg.dataset.tone;
  }

  function setCount(n, animate) {
    const previous = el.count.textContent;
    el.count.textContent = String(n);
    if (animate && previous !== String(n)) {
      el.count.classList.remove("bump");
      void el.count.offsetWidth;          // restart the animation
      el.count.classList.add("bump");
    }
  }

  function setBusy(on) {
    busy = on;
    el.btnCheckin.disabled = on;
    el.btnAdd.disabled = on;
  }

  function refreshConnState() {
    const cfg = getConfig();
    const state = cfg.demo ? "demo" : (cfg.url && cfg.key ? "on" : "off");
    el.dot.dataset.state = state;
    el.banner.hidden = !cfg.demo;
  }

  // US-style formatting for 10-digit numbers, plain digits otherwise.
  function formatPhone(digits) {
    const d = digits.slice(0, 15);
    if (d.length <= 3) return d;
    if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
    if (d.length <= 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
    return `+${d.slice(0, d.length - 10)} (${d.slice(-10, -7)}) ${d.slice(-7, -4)}-${d.slice(-4)}`;
  }

  const digitsOf = (s) => String(s || "").replace(/\D/g, "");

  // Mirrors public.normalize_phone() in the schema. Only used by demo mode —
  // against the real backend, Postgres is the single source of truth.
  function normalizePhone(s) {
    const d = digitsOf(s);
    return d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
  }

  function renderRecent(rows) {
    if (!Array.isArray(rows) || rows.length === 0) {
      el.recent.hidden = true;
      return;
    }
    el.recentList.replaceChildren(...rows.map((r) => {
      const li = document.createElement("li");
      const name = document.createElement("span");
      const time = document.createElement("span");
      name.textContent = r.name;
      const t = new Date(r.at);
      time.textContent = isNaN(t) ? "" : t.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      li.append(name, time);
      return li;
    }));
    el.recent.hidden = false;
  }

  // ------------------------------------------------------------------
  // actions
  // ------------------------------------------------------------------

  async function loadStats(animate) {
    if (!isConnected()) {
      setCount("—", false);
      say("Not connected yet — open settings to add your Supabase keys.");
      return;
    }
    try {
      const stats = await rpc("checkin_stats");
      setCount(stats.today_count ?? 0, animate === true);
      renderRecent(stats.recent);
      el.dot.dataset.state = getConfig().demo ? "demo" : "on";
    } catch (err) {
      el.dot.dataset.state = "error";
      say(err.message, "error");
    }
  }

  async function submit(phoneDigits, name) {
    if (busy) return;

    if (!isConnected()) {
      say("Add your Supabase URL and anon key first.", "error");
      el.dialog.showModal();
      return;
    }

    setBusy(true);
    say(name ? "Adding…" : "Checking…");

    try {
      const args = { p_phone: phoneDigits };
      if (name) args.p_name = name;

      const out = await rpc("check_in", args);

      if (out.status === "invalid_phone") {
        say("That doesn't look like a full phone number.", "error");
        showPane("phone");
        return;
      }

      if (out.status === "not_found") {
        // Bonus flow: unknown number -> collect a name, then create + check in.
        pendingPhone = out.phone;
        el.newPhone.textContent = formatPhone(out.phone);
        el.name.value = "";
        showPane("new");
        say("");
        el.name.focus();
        return;
      }

      // checked_in | created
      setCount(out.today_count, true);
      el.resultName.textContent = out.name;
      el.resultNote.textContent = out.status === "created"
        ? "Welcome — you're in the system now."
        : "";
      showPane("result");
      say("");
      loadStats(false);
      resetTimer();
    } catch (err) {
      el.dot.dataset.state = "error";
      say(err.message === "NOT_CONFIGURED" ? "Not connected to Supabase yet." : err.message, "error");
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    clearTimeout(reset._t);
    pendingPhone = "";
    el.phone.value = "";
    el.name.value = "";
    showPane("phone");
    say("");
    el.phone.focus();
  }

  function resetTimer() {
    clearTimeout(reset._t);
    reset._t = setTimeout(reset, 6000);   // kiosk: clear the screen for the next person
  }

  // ------------------------------------------------------------------
  // events
  // ------------------------------------------------------------------

  el.keypad.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-key]");
    if (!btn) return;
    const key = btn.dataset.key;
    let d = digitsOf(el.phone.value);

    if (key === "clear")     d = "";
    else if (key === "back") d = d.slice(0, -1);
    else                     d = (d + key).slice(0, 15);

    el.phone.value = formatPhone(d);
    say("");
  });

  el.phone.addEventListener("input", () => {
    const pos = el.phone.selectionStart === el.phone.value.length;
    el.phone.value = formatPhone(digitsOf(el.phone.value));
    if (pos) el.phone.setSelectionRange(el.phone.value.length, el.phone.value.length);
  });

  el.phone.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); el.btnCheckin.click(); }
  });

  el.name.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); el.btnAdd.click(); }
  });

  el.btnCheckin.addEventListener("click", () => {
    const d = digitsOf(el.phone.value);
    if (d.length < 7) {
      say("Enter a full phone number.", "error");
      return;
    }
    submit(d, null);
  });

  el.btnAdd.addEventListener("click", () => {
    const name = el.name.value.trim();
    if (name.length < 2) {
      say("Please enter a name.", "error");
      el.name.focus();
      return;
    }
    submit(pendingPhone, name);
  });

  el.btnCancel.addEventListener("click", reset);
  el.btnNext.addEventListener("click", reset);

  // ---------- settings ----------

  for (const b of document.querySelectorAll("[data-open-settings]")) {
    b.addEventListener("click", () => {
      const cfg = getConfig();
      el.cfgUrl.value  = cfg.url;
      el.cfgKey.value  = cfg.key;
      el.cfgDemo.checked = cfg.demo;
      el.testResult.textContent = "";
      delete el.testResult.dataset.tone;
      el.dialog.showModal();
    });
  }

  el.cfgCancel.addEventListener("click", () => el.dialog.close());

  el.cfgSave.addEventListener("click", async () => {
    const cfg = {
      url:  cleanUrl(el.cfgUrl.value),
      key:  el.cfgKey.value.trim(),
      demo: el.cfgDemo.checked
    };

    if (!cfg.demo && (!cfg.url || !cfg.key)) {
      el.testResult.textContent = "Enter both the project URL and the anon key (or tick demo mode).";
      el.testResult.dataset.tone = "error";
      return;
    }

    saveConfig(cfg);
    refreshConnState();

    el.testResult.textContent = "Testing…";
    delete el.testResult.dataset.tone;

    try {
      const stats = await rpc("checkin_stats");
      el.testResult.textContent = cfg.demo
        ? "Demo mode on — nothing is saved to a database."
        : `Connected. ${stats.today_count} check-in(s) today.`;
      el.testResult.dataset.tone = cfg.demo ? "" : "good";
      setTimeout(() => el.dialog.close(), 900);
      loadStats(false);
      say("");
    } catch (err) {
      el.testResult.textContent = err.message;
      el.testResult.dataset.tone = "error";
      el.dot.dataset.state = "error";
    }
  });

  // ------------------------------------------------------------------
  // start
  // ------------------------------------------------------------------

  refreshConnState();
  showPane("phone");
  loadStats(false);
  el.phone.focus();

  if (!isConnected()) el.dialog.showModal();
})();
