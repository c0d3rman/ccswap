"use strict";
const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { payload, sparsePayload } = require("./fixtures");

const WEB = path.join(__dirname, "../../src/ccswap/menubar_web");
// CCSWAP_APP_JS lets a one-off run point at a scratch copy (used to prove the tests bite).
const APP_JS = process.env.CCSWAP_APP_JS || path.join(WEB, "app.js");
const HTML = fs.readFileSync(path.join(WEB, "index.html"), "utf8").replace(/<(script|link)\b[^>]*>(<\/script>)?/g, "");

let w, doc, posts;

// By default the fake bridge behaves like the app: frames are immediate and every action
// gets its reply. Busy-state tests pass { live: true } and drive both by hand.
function boot(p = payload(), { live = false } = {}) {
  if (w) w.close(); // each window owns a 30 s setInterval
  const dom = new JSDOM(HTML, { runScripts: "outside-only", pretendToBeVisual: true });
  w = dom.window;
  doc = w.document;
  posts = [];
  // jsdom has no matchMedia, WKWebView bridge or layout; stub only those.
  w.matchMedia = () => ({ matches: false, addEventListener() {} });
  w.webkit = { messageHandlers: { ccswap: { postMessage: (m) => {
    posts.push(JSON.parse(JSON.stringify(m)));
    if (!live && m.action !== "ready" && w.ccswap) w.ccswap.reply({ ok: true, action: m.action });
  } } } };
  if (!live) w.requestAnimationFrame = (cb) => { cb(0); return 0; };
  w.Range.prototype.getBoundingClientRect = () => ({ width: 0, height: 0, left: 0, top: 0, right: 0, bottom: 0 });
  w.eval(fs.readFileSync(APP_JS, "utf8"));
  w.ccswap.render(p);
  return w;
}
afterEach(() => { if (w) w.close(); w = null; });

const $ = (s) => doc.querySelector(s);
const $$ = (s) => [...doc.querySelectorAll(s)];
const tabBtn = (name) => $$("#tabs button").find((b) => b.getAttribute("aria-label") === name || b.textContent.trim() === name);
const btn = (text, root = doc) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
const btns = (text) => $$("button").filter((b) => b.textContent.trim() === text);
const click = (el) => el.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
const open = (name) => click(tabBtn(name));
const accountRow = (email) => $$(".acct").find((r) => r.querySelector(".em").textContent === email);
const lastPost = () => posts[posts.length - 1];
const tn = (b) => b.getAttribute("aria-label") || b.textContent.trim();
const VIEWS = ["All", "Claude Code", "Codex", "Antigravity", "OpenCode"];

test("boot posts ready", () => {
  boot();
  assert.deepEqual(posts[0], { action: "ready" });
});

test("header and provider strip are in every view, never a back button", () => {
  boot();
  for (const v of [...VIEWS, "settings"]) {
    if (v === "settings") click($("#f-settings")); else open(v);
    assert.ok($("#head .title") && $("#head .title").textContent === "ccswap", `header in ${v}`);
    assert.deepEqual($$("#tabs button").map((b) => tn(b)), VIEWS, `strip in ${v}`);
    assert.ok(!$$("button").some((b) => /back/i.test(b.textContent + b.title + (b.getAttribute("aria-label") || ""))), `no back in ${v}`);
  }
});

test("clicking a strip logo switches view and marks only that tab sel", () => {
  boot();
  open("Codex");
  assert.deepEqual($$("#tabs button.sel").map((b) => tn(b)), ["Codex"]);
  assert.ok($("#view").textContent.includes("c@example.com"));
  assert.ok($(".card.accounts"));
  open("All");
  assert.deepEqual($$("#tabs button.sel").map((b) => tn(b)), ["All"]);
  assert.equal($$("#view .pcard").length, 4);
});

test("the title follows tab changes, including falling back to All when a tab disappears", () => {
  const p = payload();
  boot(p);
  open("Claude Code");
  w.ccswap.render(p);
  click($("#f-settings"));
  open("Codex");
  open("All");
  open("Codex");
  p.providers[1].accounts = [];
  w.ccswap.render(p);
  assert.deepEqual($$("#tabs button.sel").map(tn), ["All"]);
  assert.deepEqual(posts.slice(1), ["claude", "codex", "overview", "codex", "overview"]
    .map((value) => ({ action: "selectTab", value })));
});

test("only inactive accounts with switch capability are clickable", () => {
  boot();
  open("Claude Code");
  assert.equal(accountRow("a@example.com").getAttribute("role"), null);
  assert.equal(accountRow("b@example.com").getAttribute("role"), "button");
  open("Antigravity"); // one active account
  assert.equal($$(".acct[role=button]").length, 0);
  const p = payload();
  p.providers[0].capabilities.switch = false;
  boot(p);
  open("Claude Code");
  assert.equal($$(".acct[role=button]").length, 0);
});

test("one click switches immediately and keeps account rows in slot order", () => {
  const p = payload();
  p.providers[0].accounts.reverse();
  boot(p);
  open("Claude Code");
  const names = () => $$(".acct .em").map((e) => e.textContent);
  assert.deepEqual(names(), ["a@example.com", "b@example.com"]);
  click(accountRow("b@example.com"));
  assert.deepEqual(lastPost(), { action: "switch", provider: "claude", number: 2 });
  assert.equal($(".acct.on .em").textContent, "b@example.com");
  assert.ok($(".acct.on .spin1"));
  assert.deepEqual(names(), ["a@example.com", "b@example.com"]);
  for (const a of p.providers[0].accounts) a.active = a.number === 2;
  w.ccswap.render(p);
  assert.equal($(".acct.on .em").textContent, "b@example.com");
  assert.equal($(".spin1"), null);
  assert.deepEqual(names(), ["a@example.com", "b@example.com"]);
});

test("a refresh between pointer down and release preserves the switch target", () => {
  const p = payload();
  boot(p);
  const row = accountRow("b@example.com");
  row.dispatchEvent(new w.Event("pointerdown", { bubbles: true }));
  p.providers[0].accounts[1].windows[0].pct = 51;
  w.ccswap.render(p);
  assert.equal(accountRow("b@example.com"), row);
  row.dispatchEvent(new w.Event("pointerup", { bubbles: true }));
  click(row);
  assert.deepEqual(lastPost(), { action: "switch", provider: "claude", number: 2 });
  assert.equal(accountRow("b@example.com").querySelector(".stat .pct").textContent, "51%");
});

test("a failed switch restores the previous active account", () => {
  boot(payload(), { live: true });
  open("Claude Code");
  click(accountRow("b@example.com"));
  assert.equal($(".acct.on .em").textContent, "b@example.com");
  w.ccswap.reply({ ok: false, action: "switch", error: "Keychain locked" });
  assert.equal($(".acct.on .em").textContent, "a@example.com");
  assert.equal($(".spin1"), null);
  assert.match($("#view").textContent, /Keychain locked/);
});

test("a manual hold offers Resume auto-switch in the overview and provider tab", () => {
  const p = payload();
  p.providers[0].autoSwitch.hold = 1;
  boot(p);
  click(btn("Resume auto-switch"));
  assert.deepEqual(lastPost(), { action: "resumeAuto", provider: "claude" });
  assert.deepEqual($$("#tabs button.sel").map(tn), ["All"]);
  open("Claude Code");
  assert.ok(btn("Resume auto-switch"));
  assert.equal($(".idauto small").textContent, "Stays until 90%");
  p.providers[0].autoSwitch.hold = null;
  w.ccswap.render(p);
  assert.equal(btn("Resume auto-switch"), undefined);
  assert.equal($(".idauto small").textContent, "Earliest weekly reset · Switches at 90%");
  p.settings.strategy = "best";
  w.ccswap.render(p);
  assert.equal($(".idauto small").textContent, "Switches at 90%");
});

test("providers without accounts stay hidden and a single provider keeps its tab strip", () => {
  const p = payload();
  for (const provider of p.providers.slice(1)) provider.accounts = [];
  boot(p);
  assert.deepEqual($$("#tabs button").map(tn), ["All", "Claude Code"]);
  assert.equal($$(".pcard").length, 1);
  click($("#f-settings"));
  assert.doesNotMatch($("#view").textContent, /Codex|Antigravity|OpenCode/);
});

test("weekly-only accounts leave the 5h column empty", () => {
  const p = payload();
  p.providers[0].accounts[0].windows.shift();
  boot(p);
  const columns = [...accountRow("a@example.com").querySelectorAll(".stat")];
  assert.equal(columns.length, 2);
  assert.equal(columns[0].textContent, "");
  assert.equal(columns[1].querySelector(".pct").textContent, "30%");
});

test("+ Add menu: Current login, and token entry only where addToken", () => {
  boot();
  open("Claude Code");
  click(btn("+ Add"));
  assert.deepEqual($$(".menu .choice").map((c) => c.firstChild.textContent), ["Current login", "Setup token or API key"]);
  click($$(".choice")[0]);
  assert.deepEqual(lastPost(), { action: "addLogin", provider: "claude" });
  assert.equal($$(".menu").length, 0);

  open("Codex");
  click(btn("+ Add"));
  assert.deepEqual($$(".menu .choice").map((c) => c.firstChild.textContent), ["Current login"]);
  assert.equal($(".tokform"), null);
});

test("token form: Add disabled until token typed, email optional, posts addToken", () => {
  boot();
  open("Claude Code");
  click(btn("+ Add"));
  click($$(".choice")[1]);
  assert.ok($(".tokform"));
  const add = btn("Add", $(".tokform"));
  assert.equal(add.disabled, true);
  const tok = $("#tok");
  tok.value = "   ";
  tok.dispatchEvent(new w.Event("input"));
  assert.equal(add.disabled, true);
  tok.value = " sk-fake ";
  tok.dispatchEvent(new w.Event("input"));
  assert.equal(add.disabled, false);
  click(add); // email left empty
  assert.deepEqual(lastPost(), { action: "addToken", provider: "claude", email: "", token: "sk-fake" });
  assert.equal($(".tokform"), null);

  click(btn("+ Add"));
  click($$(".choice")[1]);
  $("#tok").value = "t2";
  $("#tok").dispatchEvent(new w.Event("input"));
  $("#tokmail").value = "n@example.com";
  click(btn("Add", $(".tokform")));
  assert.deepEqual(lastPost(), { action: "addToken", provider: "claude", email: "n@example.com", token: "t2" });
});

test("account rows switch on click, with Disable/Enable by capability and Remove always", () => {
  const p = payload();
  p.providers[0].accounts[1].disabled = true;
  boot(p);
  open("Claude Code"); // disable capable
  const row = () => $$(".acctwrap")[1];
  const names = () => [...row().querySelectorAll("button")].map((b) => b.textContent);
  assert.deepEqual(names(), ["Enable", "Remove"]);
  click(row().querySelector(".acct"));
  assert.deepEqual(lastPost(), { action: "switch", provider: "claude", number: 2 });
  click(btn("Enable", row()));
  assert.deepEqual(lastPost(), { action: "toggleDisabled", provider: "claude", number: 2, disabled: false });
  click(btn("Remove", row()));
  assert.deepEqual(lastPost(), { action: "remove", provider: "claude", number: 2 });

  open("Codex"); // not disable capable
  assert.deepEqual(names(), ["Remove"]);
});

test("Codex switches in one click and reports the session restart hint", () => {
  boot();
  open("Codex");
  click(accountRow("d@example.com"));
  assert.equal(posts.filter((m) => m.action === "switch").length, 1);
  assert.deepEqual(lastPost(), { action: "switch", provider: "codex", number: 2 });
  w.ccswap.reply({ ok: true, action: "switch", restart: true });
  assert.match($("#view").textContent, /Restart running sessions/);
});

test("active account tools: Refresh credentials only claude, Disable by capability, Remove always", () => {
  boot();
  const row = () => $(".acct.on").closest(".acctwrap");
  const names = () => [...row().querySelectorAll("button")].map((b) => b.textContent);
  open("Claude Code");
  assert.deepEqual(names(), ["Refresh credentials", "Disable", "Remove"]);
  click(btn("Refresh credentials", row()));
  assert.deepEqual(lastPost(), { action: "refreshCreds" });
  click(btn("Disable", row()));
  assert.deepEqual(lastPost(), { action: "toggleDisabled", provider: "claude", number: 1, disabled: true });
  click(btn("Remove", row()));
  assert.deepEqual(lastPost(), { action: "remove", provider: "claude", number: 1 });
  open("Codex");
  assert.deepEqual(names(), ["Remove"]);
  open("Antigravity");
  assert.deepEqual(names(), ["Remove"]);
});

test("reply(): note shows, error shows, cancelled shows nothing", () => {
  boot();
  w.ccswap.reply({ ok: true, note: "Switched to b@example.com" });
  assert.match($("#view .card.note").textContent, /Switched to b@example.com/);
  w.close();

  boot();
  w.ccswap.reply({ ok: false, error: "Keychain locked" });
  assert.match($("#view .card.err").textContent, /Keychain locked/);
  w.ccswap.reply({ ok: false });
  assert.match($("#view .card.err").textContent, /Action failed/);
  w.close();

  boot();
  const before = $("#view").textContent;
  w.ccswap.reply({ ok: false, cancelled: true });
  assert.equal($("#view").textContent, before);
  assert.equal($$("#view .card.err, #view .card.note").length, 0);
});

for (const [name, make] of [["full", payload], ["sparse", sparsePayload]]) {
  test(`no element renders "null" or "undefined" (${name} payload)`, () => {
    boot(make());
    const check = (where) => {
      const bad = $$("body *").filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && /\b(null|undefined)\b/.test(n.nodeValue)));
      assert.deepEqual(bad.map((e) => e.outerHTML), [], where);
    };
    for (const v of VIEWS) { open(v); check(v); }
    click($("#f-settings")); check("settings");
  });
}

test("sparse payload still lists the provider error", () => {
  boot(sparsePayload());
  assert.match($("#view").textContent, /usage fetch failed/);
  open("Codex");
  assert.match($("#view").textContent, /usage fetch failed/);
});

test("Launch at login posts the desired state and shows when macOS requires approval", () => {
  const p = payload();
  boot(p);
  click($("#f-settings"));
  const toggle = () => $('[role="switch"][aria-label="Launch at login"]');
  assert.equal(toggle().getAttribute("aria-checked"), "false");
  click(toggle());
  assert.deepEqual(lastPost(), { action: "setLaunchAtLogin", value: true });
  p.settings.launchAtLogin = "requiresApproval";
  w.ccswap.render(p);
  assert.match(toggle().closest(".set").textContent, /System Settings/);
  assert.equal(toggle().getAttribute("aria-checked"), "true");
  click(toggle());
  assert.deepEqual(lastPost(), { action: "setLaunchAtLogin", value: false });
});

test("settings gear is sel while Settings is open; second click returns to All", () => {
  boot();
  const gear = $("#f-settings");
  assert.ok(!gear.classList.contains("sel"));
  click(gear);
  assert.ok(gear.classList.contains("sel"));
  assert.equal(gear.getAttribute("aria-pressed"), "true");
  assert.match($("#view").textContent, /Menu bar title/);
  assert.deepEqual($$("#tabs button.sel"), []);
  click(gear);
  assert.ok(!gear.classList.contains("sel"));
  assert.deepEqual($$("#tabs button.sel").map((b) => tn(b)), ["All"]);
  assert.equal($$("#view .pcard").length, 4);
});

test("strip: each provider's logo sits in a ring filled to its active account's tightest window", () => {
  const p = payload();
  boot(p);
  for (const prov of p.providers) {
    const b = tabBtn(prov.label);
    // the active account; a provider that picks per run (OpenCode) uses the account with the most room
    const active = prov.accounts.find((a) => a.active);
    const pool = !prov.capabilities.switch && prov.accounts.map((a) => Math.max(...a.windows.map((w) => w.pct)));
    const pcts = pool ? [Math.min(...pool)]
      : (active ? active.windows : []).filter((w) => !w.scope && typeof w.pct === "number").map((w) => w.pct);
    const top = pcts.length ? Math.max(...pcts) : 0;
    assert.ok(b.querySelector(".tring img"), `${prov.id} logo inside the ring`);
    const arc = b.querySelector(".tring .a");
    if (top > 0) {
      assert.equal(arc.getAttribute("stroke-dasharray"), `${Math.max(Math.min(top, 100), 2)} 100`, prov.id);
      const lvl = top >= 90 ? "bad" : top >= 70 ? "warn" : "ok";
      assert.ok(b.querySelector(".tring").classList.contains(lvl), `${prov.id} is ${lvl}`);
      assert.match(b.title, new RegExp(`${prov.label} (5-hour|weekly|30-day) limit: ${Math.round(top)}%$`));
    } else {
      assert.equal(arc, null, `${prov.id} draws no arc at 0%`);
    }
    assert.equal(b.getAttribute("aria-label"), prov.label);
  }
  assert.equal($$("#tabs .mini").length, 0); // the old line under the logo is gone
  assert.equal(tabBtn("All").querySelector(".tring"), null);
});

const frames = () => new Promise((r) => w.requestAnimationFrame(() => w.requestAnimationFrame(() => setTimeout(r, 0))));

test("a switch shows its spinner until confirmed, and blocks other actions until the reply", async () => {
  const p = payload();
  boot(p, { live: true });
  open("Claude Code");
  const before = posts.length;
  click(accountRow("b@example.com"));
  assert.equal($(".acct.wait .spin1").getAttribute("aria-label"), "Switching");
  assert.ok(btns("Remove").every((b) => b.disabled), "other actions wait");
  assert.equal(posts.length, before, "posted only after the busy frame is drawn");
  await frames();
  assert.equal(lastPost().action, "switch");
  click(btns("Remove")[0]); // ignored while busy
  assert.equal(lastPost().action, "switch");
  w.ccswap.reply({ ok: true, action: "switch" });
  assert.ok($(".spin1"), "wait for the refreshed active account");
  assert.ok(btns("Remove").every((b) => !b.disabled));
  for (const a of p.providers[0].accounts) a.active = a.number === 2;
  w.ccswap.render(p);
  assert.equal($(".spin1"), null);
});

test("a busy refusal for another message keeps the running action's spinner", async () => {
  boot(payload(), { live: true });
  open("Claude Code");
  click(accountRow("b@example.com"));
  await frames();
  w.ccswap.reply({ ok: false, action: "toggleName", busy: true, error: "Another action is still running" });
  assert.ok($(".acct.wait .spin1"));
  assert.ok(btns("Remove").every((b) => b.disabled));
  assert.match($("#view").textContent, /still running/);
  w.ccswap.reply({ ok: false, action: "switch", cancelled: true });
  assert.equal($(".spin1"), null);
  assert.ok(btns("Remove").every((b) => !b.disabled));
});

test("+ Add shows Adding… while the current login is saved", async () => {
  boot(payload(), { live: true });
  open("Claude Code");
  click(btn("+ Add"));
  click($$(".choice")[0]);
  assert.equal($("button.busy").textContent, "Adding…");
  await frames();
  assert.deepEqual(lastPost(), { action: "addLogin", provider: "claude" });
  w.ccswap.reply({ ok: true, action: "addLogin", note: "Claude Code: account 3 added. c@example.com" });
  assert.ok(btn("+ Add"));
  assert.match($("#view").textContent, /account 3 added/);
});

test("refresh spins and the footer says Checking… while any provider is fetching", () => {
  const p = payload();
  p.providers[1].refreshing = true;
  boot(p);
  assert.equal($("#checked").textContent, "Checking…");
  assert.ok($("#f-refresh").classList.contains("spin"));
  const q = payload();
  q.providers.forEach((x) => { x.refreshing = false; });
  w.ccswap.render(q);
  assert.match($("#checked").textContent, /^(Updated just now|Not checked)/);
  assert.ok(!$("#f-refresh").classList.contains("spin"));
});

test("header mark fills with the title provider's tightest window, like the menu bar glyph", () => {
  boot();
  const fill = $("#head .tile path.mf");
  assert.ok(fill, "fill path drawn");
  assert.equal(fill.getAttribute("stroke-dasharray"), "30 101"); // claude active: 5h 12%, weekly 30%
  const p = payload();
  p.title.resolved = "agy"; // active agy account has no windows
  boot(p);
  assert.ok($("#head .tile path.mt") && !$("#head .tile path.mf"), "track only when nothing is used");
});

test("an unknown reading shows ? in a neutral colour, never a green 0%", () => {
  const p = payload();
  p.providers[0].accounts[0].windows[0].pct = null;
  boot(p);
  open("Claude Code");
  const wins = $$(".win");
  const five = wins.find((el) => el.classList.contains("unknown"));
  assert.ok(five, "the null window is marked unknown");
  assert.ok(five.textContent.includes("?") && !five.textContent.includes("0%"));
});

test("remaining quota reverses fills while the tightest window still carries its warning", () => {
  const p = payload();
  p.settings.quotaDisplay = "remaining";
  const windows = p.providers[0].accounts[0].windows;
  windows[0].pct = null;
  windows[1].pct = 95;
  boot(p);
  const ring = tabBtn("Claude Code").querySelector(".tring");
  assert.ok(ring.classList.contains("bad"));
  assert.equal(ring.querySelector(".a").getAttribute("stroke-dasharray"), "5 100");
  open("Claude Code");
  assert.match($(".usage .win.bad .l").textContent, /5% left/);
  assert.equal($(".win.unknown .bar i").style.width, "0%");
  click($("#f-settings"));
  click(btn("Count up"));
  assert.deepEqual(lastPost(), { action: "setQuotaDisplay", value: "used" });
});

test("quota display stays in Settings and controls the threshold editor and header", () => {
  const p = payload();
  boot(structuredClone(p));
  for (const v of VIEWS) {
    open(v);
    assert.equal(btn("Count down"), undefined);
  }
  click($("#f-settings"));
  assert.ok(btn("Count up").classList.contains("sel"));
  click(btn("Count down"));
  assert.deepEqual(lastPost(), { action: "setQuotaDisplay", value: "remaining" });
  p.settings.quotaDisplay = "remaining";
  w.ccswap.render(structuredClone(p));
  assert.ok(btn("Count down").classList.contains("sel"));
  open("All");
  assert.equal(btn("Count down"), undefined);
  click(btn("Auto at 10% left"));
  const slider = $("input[type=range]");
  assert.deepEqual([slider.min, slider.value, slider.max], ["0.1", "10", "60"]);
  for (const [left, used] of [["0.1", 99.9], ["15", 85], ["60", 40]]) {
    slider.value = left;
    slider.dispatchEvent(new w.Event("input"));
    assert.equal(slider.getAttribute("aria-valuetext"), left + "% left");
    assert.ok(slider.parentElement.textContent.includes(left + "% left"));
    slider.dispatchEvent(new w.Event("change"));
    assert.deepEqual(lastPost(), { action: "setThreshold", value: used });
    p.settings.threshold = used;
    w.ccswap.render(structuredClone(p));
    assert.ok(btn("Auto at " + left + "% left"));
  }
  click(btn("Count up"));
  assert.deepEqual(lastPost(), { action: "setQuotaDisplay", value: "used" });
  p.settings.quotaDisplay = "used";
  p.settings.threshold = 99.9;
  w.ccswap.render(structuredClone(p));
  const used = $("input[type=range]");
  assert.deepEqual([used.min, used.value, used.max], ["40", "99.9", "99.9"]);
  assert.equal(used.getAttribute("aria-valuetext"), "99.9%");
  used.value = "80";
  used.dispatchEvent(new w.Event("change"));
  assert.deepEqual(lastPost(), { action: "setThreshold", value: 80 });
  click(btn("Consume first"));
  assert.deepEqual(lastPost(), { action: "setStrategy", value: "consume-first" });
  p.settings.strategy = "consume-first";
  w.ccswap.render(structuredClone(p));
  assert.ok(btn("Consume first").classList.contains("sel"));
});

test("label toggles change only the suffix on quotas, gauges and switch points", () => {
  for (const direction of ["used", "remaining"]) {
    for (const labels of ["none", "used", "left", "both"]) {
      const p = payload();
      Object.assign(p.settings, { quotaDisplay: direction, quotaLabels: labels });
      p.providers[0].accounts[0].windows[0].pct = 88;
      boot(p);
      const left = direction === "remaining";
      const word = left ? "left" : "used";
      const suffix = labels === word || labels === "both" ? " " + word : "";
      const pct = left ? 12 : 88;
      const expected = pct + "%" + suffix;
      assert.equal(tabBtn("Claude Code").title, "Claude Code 5-hour limit: " + expected);
      assert.equal(tabBtn("Claude Code").querySelector(".a").getAttribute("stroke-dasharray"), pct + " 100");
      open("Claude Code");
      const session = $(".usage .win");
      assert.ok(session.querySelector(".l").textContent.endsWith(expected), "Session window first");
      assert.equal(session.querySelector(".bar i").style.width, pct + "%");
      assert.ok($$(".usage .win")[1].querySelector(".l").textContent.endsWith((left ? 70 : 30) + "%" + suffix));
      assert.equal(btn("Used"), undefined);
      click($("#f-settings"));
      const threshold = (left ? 10 : 90) + "%" + suffix;
      assert.ok(btn("Auto at " + threshold));
      assert.equal($("input[type=range]").getAttribute("aria-valuetext"), threshold);
      for (const label of ["used", "left"]) {
        const button = btn(label === "left" ? "Left" : "Used");
        assert.equal(button.getAttribute("aria-pressed"), String(labels === label || labels === "both"));
        click(button);
        assert.deepEqual(lastPost(), { action: "toggleQuotaLabel", value: label });
      }
    }
  }
});

test("use plan: a line per account, worded like ccswap list, nothing without one", () => {
  const p = payload();
  const [a, b] = p.providers[0].accounts;
  a.usePlan = { state: "use-now", until: null, unusedPct: null, why: "7d resets soonest" };
  b.usePlan = { state: "blocked", until: "2026-12-09T08:00:00Z", unusedPct: null, why: "7d" };
  boot(p);
  open("Claude Code");
  assert.match($("#view").textContent, /Use now · 7d resets soonest/);
  assert.match($("#view").textContent, /Blocked until .* · 7d full/);
  b.usePlan = { state: "unused", until: "2026-12-09T08:00:00Z", unusedPct: 41.6, why: null };
  boot(p);
  open("Claude Code");
  assert.match($("#view").textContent, /~42% of 7d unused at reset/);
  boot();
  open("Claude Code");
  assert.doesNotMatch($("#view").textContent, /Use now|Later|null|undefined/);
});

test("the provider tab shows the active account's use plan; the overview row stays one glance", () => {
  const p = payload();
  p.providers[0].accounts[0].usePlan = { state: "use-now", until: null, unusedPct: null, why: "7d resets soonest" };
  boot(p);
  assert.doesNotMatch($$(".pcard")[0].textContent, /Use now/);
  open("Claude Code");
  assert.match($("#view").textContent, /Use now · 7d resets soonest/);
});

test("the overview shows both quota columns for every account", () => {
  const p = payload();
  p.providers[0].accounts[0].usePlan = { state: "use-now", until: null, unusedPct: null, why: "7d resets soonest" };
  boot(p);
  const rows = [...$(".pcard").querySelectorAll(".acct")];
  assert.deepEqual(rows.map((r) => [...r.querySelectorAll(".stat .pct")].map((s) => s.textContent)),
    [["12%", "30%"], ["40%", "50%"]]);
  assert.ok(rows.every((r) => r.querySelectorAll(".stat .rs").length === 2));
});

test("the provider heading opens its tab without switching accounts", () => {
  boot();
  click($(".pcard .head .go"));
  assert.deepEqual($$("#tabs button.sel").map(tn), ["Claude Code"]);
  assert.deepEqual(posts, [{ action: "ready" }, { action: "selectTab", value: "claude" }]);
});

test("background setting: translucent by default, solid on request, posts setBackground", () => {
  boot();
  assert.equal(doc.documentElement.dataset.bg, "translucent");
  click($("#f-settings"));
  click(btn("Solid"));
  assert.deepEqual(lastPost(), { action: "setBackground", value: "solid" });
  const p = payload(); p.settings.background = "solid";
  w.ccswap.render(p);
  assert.equal(doc.documentElement.dataset.bg, "solid");
});

test("the binding window is marked", () => {
  const p = payload();
  p.providers[0].accounts[0].usage = Object.assign({}, p.providers[0].accounts[0].usage, { binding: "7d" });
  boot(p);
  open("Claude Code");
  assert.equal($$(".win small").filter((s) => s.textContent === "binding").length, 1);
});

test("the active account's main window is marked when it binds", () => {
  const p = payload();
  p.providers[0].accounts[0].usage = Object.assign({}, p.providers[0].accounts[0].usage, { binding: "5h" });
  boot(p);
  open("Claude Code");
  assert.equal($$(".usage .win .n small").filter((s) => s.textContent.trim() === "binding").length, 1);
});

test("OpenCode: logo, 30-day bars, terminal sign-in hint and logo-only title choices", () => {
  boot();
  const oc = $$("#view .pcard").find((c) => c.textContent.includes("OpenCode"));
  assert.ok(oc.querySelector('img[data-p="opencode-ultra"]'), "logo, not the fallback dot");
  assert.deepEqual([...oc.querySelectorAll(".stat .pct")].map((s) => s.textContent), ["42%", "7%"]);
  open("OpenCode");
  assert.match($(".idcard").textContent, /2 accounts · picks one per run/);
  assert.match($(".idcard .ring").textContent, /7%30d/, "the ring shows the account with the most room");
  assert.deepEqual($$(".accounts .rs b").map((s) => s.textContent), ["30d", "30d"]);
  assert.ok($(".secthead + section.card.accounts"));
  click(btn("+ Add"));
  assert.match($(".menu.hint").textContent, /ccswap opencode-ultra login/);
  assert.equal(btn("Current login"), undefined);
  click($("#f-settings"));
  const show = $$(".seg.full")[0];
  assert.deepEqual([...show.querySelectorAll("button")].map((b) => tn(b)), ["Auto", "Claude Code", "Codex", "Antigravity", "OpenCode"]);
  assert.ok([...show.querySelectorAll("button")].slice(1).every((b) => b.textContent.trim() === "" && b.querySelector("img")));
});

test("macOS Reduce transparency forces the solid background", () => {
  const p = payload();
  p.reduceTransparency = true;
  boot(p);
  assert.equal(doc.documentElement.dataset.bg, "solid");
});

test("footer says how long ago usage was checked; the exact time is the tooltip", () => {
  const p = payload();
  p.lastCheckedAt = Date.now() / 1000 - 5 * 60;
  boot(p);
  assert.equal($("#checked").textContent, "Updated 5 min ago");
  assert.match($("#checked").title, /^Last checked \d\d:\d\d$/);
  p.lastCheckedAt = Date.now() / 1000 - 90 * 60;
  w.ccswap.render(p);
  assert.equal($("#checked").textContent, "Updated 1h 30m ago");
});

test("OpenCode accounts show their 30-day spend, with the learned cap when there is one", () => {
  const p = payload();
  const [a, b] = p.providers[3].accounts;
  a.usage = { spend: { used: 76.5, limit: 180, pct: 42.5, currency: "USD" } };
  b.usage = { spend: { used: 12, limit: null, pct: null, currency: "USD" } };
  boot(p);
  open("OpenCode");
  const text = $("#view").textContent;
  assert.match(text, /\$76\.50 of \$180\.00 in 30 days/);
  assert.match(text, /\$12\.00 in 30 days/);
  open("Claude Code");
  assert.doesNotMatch($("#view").textContent, /in 30 days/);
});

test("switch history reads as account change and time", () => {
  boot();
  click($("#f-settings"));
  const line = $(".logline");
  assert.deepEqual([...line.children].map((c) => c.textContent), ["#3 → #1", "2026-06-27 02:06"]);
});
