import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { setImmediate } from "node:timers/promises";
import { defaults, version } from "../storage.mjs";
import { ledger } from "../history.mjs";

test("Magpie's installed row and sidebar share the bundled Plus icon", () => {
  const { magpie } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(magpie.compactInstalledRow, true);
  const icon = readFileSync(new URL(`../${magpie.page.icon}`, import.meta.url));
  assert.match(icon.toString(), /^<svg\b/);
  assert.equal(magpie.icon, `data:image/svg+xml;base64,${icon.toString("base64")}`);
});

test("GitHub is a top-level action beside both titles", () => {
  const local = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const magpie = readFileSync(new URL("../page/index.html", import.meta.url), "utf8");
  const titleAction = /<h1>WorkBuddy Plus<\/h1>\s*<([^>]+)>\s*GitHub/;
  const anchor = local.match(titleAction)?.[1];
  assert.match(anchor || "", /^a\s/);
  assert.match(anchor, /href="https:\/\/github\.com\/sabercomo\/magpie-workbuddy-plus"(?=\s|$)/);
  assert.match(anchor, /target="_blank" rel="noopener noreferrer"/);
  assert.match(magpie.match(titleAction)?.[1] || "", /^button\b[^>]*data-action="open-github"/);
  assert.match(magpie, /id="github-address"[^>]*readonly value="https:\/\/github\.com\/sabercomo\/magpie-workbuddy-plus"/);
});

test("both headers place the plugin version before the balance status", () => {
  for (const [file, status] of [["../page/index.html", "state"], ["../public/index.html", "board-state"]]) {
    const header = readFileSync(new URL(file, import.meta.url), "utf8").match(/<header>[\s\S]*?<\/header>/)[0];
    assert.match(header, new RegExp(`<h1>WorkBuddy Plus</h1>[\\s\\S]*id="plugin-version"[^>]*\\bhidden></span>\\s*<span id="${status}"`));
  }
});

test("the status line says what is wrong when the service cannot be reached, and nothing false otherwise", () => {
  const context = vm.createContext({ ResizeObserver: class { observe() {} } });
  vm.runInContext(readFileSync(new URL("../page/board.js", import.meta.url), "utf8"), context);
  const { serviceStatus } = context.WBBoard;
  // A snapshot the plugin wrote because it could not reach the service.
  const fault = serviceStatus({ generated: new Date().toISOString(), fault: { state: "后台无响应", notice: "插件连不上本机后台（127.0.0.1:3439），连接超时。", blocked: "后台没有响应，暂时不能操作" } });
  assert.equal(fault.state, "后台无响应");
  assert.equal(fault.notice, "插件连不上本机后台（127.0.0.1:3439），连接超时。", "the plugin's own wording, not reworded");
  assert.equal(fault.blocked, "后台没有响应，暂时不能操作");
  assert.equal(fault.hint, false, "an unreachable service is a problem, not a hint");
  // The header is held only where there is no service to act on.
  assert.equal(fault.hold, true);
  // No snapshot at all: the service has not written one yet. Name the state; do not guess a cause.
  const none = serviceStatus(undefined);
  assert.equal(none.state, "后台还没有启动");
  assert.equal(none.blocked, "后台还没有启动，暂时不能操作");
  assert.equal(none.notice, undefined, "nothing is known yet, so no reason is invented");
  assert.equal(none.hold, true);
  assert.ok(!/端口被系统保留|service\.log/.test(JSON.stringify(none)), "the old text blamed a reserved port, which is one cause among several");
  // An older service that will not step aside keeps its own, more precise notice, and a usable header: Settings is where the port is changed.
  const old = serviceStatus({ generated: new Date().toISOString(), handoff: "old" });
  assert.equal(old.state, "后台尚未完成升级");
  assert.equal(old.notice, undefined);
  assert.equal(old.hold, false);
  // A healthy board: the balance time, and nothing about the service.
  const live = serviceStatus({ generated: new Date().toISOString(), at: Date.now(), refreshing: false, version });
  assert.match(live.state, /^余额更新于 /);
  assert.equal(live.blocked, undefined);
  assert.equal(live.hold, false);
  // A board the service stopped refreshing more than 25 minutes ago still has no fault to show: only the service knows why.
  const stale = serviceStatus({ generated: new Date(Date.now() - 30 * 60_000).toISOString(), at: Date.now() - 30 * 60_000, refreshing: true, version });
  assert.match(stale.state, /正在刷新… · 后台服务可能未运行$/);
  assert.equal(stale.hold, false, "a stale board may still be the service mid-refresh: the page does not lock the user out");
  assert.equal(stale.notice, undefined, "no cause is invented for a stale board");
  // Idle loading text must not sit under a line that says the service is down.
  const unreachable = { generated: new Date().toISOString(), fault: { state: "后台无响应", notice: "连接超时。", blocked: "后台没有响应，暂时不能操作" } };
  assert.equal(context.WBBoard.boardPlaceholder(unreachable), "后台不可用，暂时读不到账号和余额。");
  const healthy = { generated: new Date().toISOString(), at: 0, version };
  assert.equal(context.WBBoard.boardPlaceholder(healthy), "正在读取余额与旅行状态…", "a healthy board with no rows yet is still reading");
  assert.equal(context.WBBoard.boardPlaceholder(undefined), "正在读取余额与旅行状态…", "with no snapshot the service may still be starting");
  // A fault names the plugin's condition; it never carries board data, so it must not look like one.
  assert.equal(serviceStatus(healthy).notice, undefined);
  assert.equal(context.WBPLUS, undefined, "reading the status writes nothing");
});

test("header menus stay inside the panel when the actions wrap or the panel narrows", () => {
  let resize, bounds = { left: 24, right: 600, width: 576 };
  const header = { getBoundingClientRect: () => bounds };
  const context = vm.createContext({ ResizeObserver: class {
    constructor(callback) { resize = callback; }
    observe(observed) { assert.equal(observed, header); }
  } });
  vm.runInContext(readFileSync(new URL("../page/board.js", import.meta.url), "utf8"), context);
  function menu(right) {
    const style = {}, popup = { style, get offsetWidth() { return Math.min(280, Number.parseFloat(style.maxWidth)); } };
    return {
      style, open: false, closest: () => header, querySelector: () => popup,
      getBoundingClientRect: () => ({ right }), addEventListener: (name, callback) => { assert.equal(name, "toggle"); popup.toggle = callback; },
      toggle() { this.open = true; popup.toggle(); }
    };
  }
  const run = menu(140), login = menu(544);
  context.WBBoard.keepHeaderMenusInBounds([run, login]);
  assert.deepEqual(run.style, {}, "closed menus are not measured");
  run.toggle();
  assert.equal(140 - Number.parseFloat(run.style.right) - 280, 24, "a left-aligned trigger no longer clips the menu");
  login.toggle();
  assert.equal(login.style.right, "0px", "a menu that already fits stays right-aligned to its trigger");
  bounds = { left: 16, right: 232, width: 216 };
  resize();
  assert.equal(run.style.maxWidth, "216px");
  assert.equal(140 - Number.parseFloat(run.style.right) - 216, 16, "the open menu shrinks to the panel, not the outer window");
  assert.equal(544 - Number.parseFloat(login.style.right), 232, "the menu cannot extend past the panel's right edge");
});

// Exercise the shipped page script with a small DOM fixture. This checks
// button/account selection, two-level navigation, board views, task center,
// models catalog, and schedule editing without contacting a vendor.
test("panel runs selected accounts and saves deduplicated schedule times", async () => {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.value = ""; this.dataset = {}; this.style = {}; this.classList = { toggle() {}, add() {}, remove() {} }; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(k, v) { (this.attributes ||= {})[k] = v; }
    getAttribute(k) { return this.attributes?.[k] ?? null; }
    removeAttribute() {}
    get firstChild() { return this.children[0]; }
    get lastChild() { return this.children.at(-1); }
    focus() { context.document.activeElement = this; }
    scrollIntoView() {}
  }
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const nodes = new Map(), buttonNames = [...html.matchAll(/data-action="([^"]+)"/g)].map(m => m[1]);
  assert.match(html, /class="wb-header-brand"[^>]*>\s*<button[^>]*id="wb-nav-toggle"/);
  assert.doesNotMatch(html.match(/<header>[\s\S]*?<\/header>/)[0], /<img\b/, "the panel title has no logo");
  const buttons = buttonNames.map(action => { const b = new Element("button"); b.dataset.action = action; return b; });
  for (const id of ["error", "accounts", "jobs", "updated", "config-form", "schedule-fields", "intl-schedule-fields", "intl-fields", "intl-conversation", "intl-model-pick", "tz-pick", "tz-custom", "cn-state", "intl-state", "saved", "board", "board-state", "board-refresh", "add-menu", "open-settings", "close-settings", "settings", "sched-pill", "run-scope-note", "wb-nav-toggle", "plugin-version"]) nodes.set(id, new Element("div"));
  nodes.get("add-menu").contains = () => false;
  const form = nodes.get("config-form"), saveButton = new Element("button");
  form.elements = {}; form.querySelector = () => saveButton;
  for (const name of ["timezone", "proxy", "intlProxy", "spread", "intlWeb", "campaignApp", "skillShare"]) form.elements[name] = new Element("input");
  for (const id of ["schedule-fields", "intl-schedule-fields"]) {
    const host = nodes.get(id);
    host.append = function (...labels) { for (const label of labels) { const input = label.children[0]; form.elements[input.name] = input; } this.children.push(...labels); };
    host.replaceChildren = function (...labels) { this.children = []; this.append(...labels); };
  }
  const modelHost = nodes.get("intl-model-pick");
  modelHost.append = function (...children) { for (const child of children) if (child.name) form.elements[child.name] = child; this.children.push(...children); };
  modelHost.replaceChildren = function (...children) { this.children = []; this.append(...children); };
  const calls = [], status = { version, magpieTimezone: "UTC", config: { ...structuredClone(defaults), timezone: "magpie", intlProxy: "http://127.0.0.1:1082" }, intlSchedules: structuredClone(defaults.intlSchedules), intlModels: ["hy3", "kimi-k3"], accounts: [
    { id: "cn:a", name: "国内测试", realm: "cn", source: "magpie", enabled: true },
    { id: "intl:c", name: "国际测试", realm: "intl", source: "magpie", enabled: true },
    { id: "cn:b", name: "国内测试二", realm: "cn", source: "magpie", enabled: true }
  ], jobs: [{
    id: "partial-job",
    actions: ["tasks"],
    accounts: ["cn:a"],
    status: "partial",
    counts: { succeeded: 3, failed: 1, limited: 0, total: 4 },
    created: "2026-11-15T08:15:00.000Z",
    finished: "2026-11-15T08:17:30.973Z",
    results: [],
    queue: [{ account: "cn:a", status: "failed", actions: ["tasks"], completed: 1, total: 1 }],
    logs: [{ at: "2026-11-15T08:17:26.369Z", account: "cn:a", message: "桌面端对话1次：已领奖，100 积分 / 5 能量" }],
    retries: [{ at: "2026-11-15T08:17:20.000Z", account: "cn:a", action: "tasks", attempt: 1, status: 429, waitMs: 5000 }]
  }] };
  const board = { at: Date.now(), enabled: true, intlEnabled: false, networkPaused: { until: Date.now() + 600_000, at: new Date().toISOString(), message: "ECONNRESET: The socket connection was closed unexpectedly." }, signin: { status: "waiting", started: new Date().toISOString(), url: "https://www.workbuddy.cn/login?state=s" }, today: { timezone: "Asia/Shanghai", next: { kind: "daily", at: "21:00", status: "upcoming" }, slots: [
    { kind: "daily", at: "09:00", status: "succeeded", attempts: 1 }, { kind: "tasks", at: "09:10", status: "failed", attempts: 2 }, { kind: "daily", at: "21:00", status: "upcoming", attempts: 0 }, { kind: "intl-web", at: "10:30", status: "upcoming", attempts: 0, paused: true }
  ] }, accounts: [{ id: "cn:a", name: "国内测试", expires: 0, errors: {}, health: { state: "normal", failures: 0, lastSuccess: new Date(Date.now() - 60_000).toISOString(), cooldownUntil: 0, next: "21:00" }, balance: { balance: 120, size: 300, packages: [{ name: "活动赠送", balance: 120, size: 300, expires: Date.now() + 86400_000 }] },
    streak: { days: 8, makeupCards: 1, active: true, nextTier: { days: 14, remaining: 6, credit: 50, energy: 3 } },
    growth: { energy: 30, earned: 110, spent: 80, draws: 0, buddies: 2, rarity: { SR: 1, R: 1 }, current: ["团子"] },
    compensation: { active: true, claimed: false, credit: 500, end: new Date(Date.now() + 108 * 3600_000).toISOString() },
    buddy: { affordable: 2, maxOpen: 5 },
    tasks: { total: 3, claimed: 1, credit: 200, open: [{ code: "chat_5", title: "聊天 5 次", state: "auto", current: 0, target: 1, credit: 100, energy: 0, ends: 0 }, { title: "关注公众号", state: "manual", note: "需要关注官方公众号", current: 0, target: 1, credit: 100, energy: 5, ends: 0 }] },
    campaigns: [{ code: "campaign_starbucks_2026", label: "星巴克协作", tasks: [
      { code: "ai_chat", label: "与 AI 对话 3 次", progress: 3, target: 3, credit: 100, done: true, claimed: true, manual: false },
      { code: "app", label: "解锁 App 强大能力", progress: 1, target: 1, credit: 100, done: true, claimed: true, manual: false },
      { code: "invite", label: "邀请好友", progress: 0, target: 1, credit: 0, done: false, claimed: false, manual: true }
    ] }],
    travel: { state: "traveling", location: "咖啡馆", departAt: Date.now() - 3600_000, arriveAt: Date.now() + 3600_000 }, usage: { credit: 3, count: 2, days: [{ date: "2026-10-29", credit: 3, count: 2 }], models: [], charges: 14, free: 1, recent: [{ at: Date.now() - 1 * 60_000, credit: 0.37, model: "glm-5.2", client: "WorkBuddy" }, { at: Date.now() - 2 * 60_000, credit: 0.2, model: "glm-5.2", client: "WorkBuddy" }, { at: Date.now() - 3 * 60_000, credit: 0.2, model: "glm-5.2", client: "WorkBuddy" }, { at: Date.now() - 4 * 60_000, credit: 0.2, model: "glm-5.2", client: "WorkBuddy" }, { at: Date.now() - 5 * 60_000, credit: 0.2, model: "glm-5.2", client: "WorkBuddy" }, { at: Date.now() - 6 * 60_000, credit: 0.2, model: "glm-5.2", client: "WorkBuddy" }, { at: Date.now() - 7 * 60_000, credit: 0.2, model: "glm-5.2", client: "WorkBuddy" }, { at: Date.now() - 8 * 60_000, credit: 0.2, model: "glm-5.2", client: "WorkBuddy" }, { at: Date.now() - 9 * 60_000, credit: 0.2, model: "glm-5.2", client: "WorkBuddy" }, { at: Date.now() - 10 * 60_000, credit: 0.2, model: "glm-5.2", client: "WorkBuddy" }, { at: Date.now() - 11 * 60_000, credit: 0.2, model: "glm-5.2", client: "WorkBuddy" }, { at: Date.now() - 12 * 60_000, credit: 0.2, model: "glm-5.2", client: "WorkBuddy" }] },
    checkin: { outcome: "claimed", credit: 100, streak: 11, at: Date.now() },
    limits: [{ model: "kimi-k3-1", resets: Date.now() + 3600_000 }],
    ledger: { gained: 110, used: 3, sources: [["每日签到", 100], ["猫猫旅行", 10]], entries: [{ at: Date.now() - 60_000, credit: 10, name: "CodeBuddy个人版国内运营裂变包", left: 0, source: "猫猫旅行" }, { at: Date.now() - 3600_000, credit: 100, name: "CodeBuddy个人版国内运营裂变包", left: 100, ends: Date.now() + 20 * 86400_000, source: "每日签到" }] } },
    { id: "cn:e", name: "企业号", enterprise: true, expires: 0, errors: {}, health: { state: "paused", failures: 0, lastSuccess: null, cooldownUntil: 0, next: null }, checkin: { outcome: "inactive" }, limits: [{ model: "kimi-k3.1-pro", queued: { position: 907, size: 908, at: Date.now() - 60_000, until: Date.now() + 3600_000 } }] },
    { id: "intl:x", name: "海外号", realm: "intl", expires: 0, errors: {}, health: { state: "failed", failures: 3, lastSuccess: new Date(Date.now() - 7200_000).toISOString(), cooldownUntil: Date.now() + 20_000, next: "21:01" }, travel: { state: "none" }, streak: { days: 2, active: false, makeupCards: 0 }, tasks: { claimed: 0, total: 1, open: [{ code: "first_chat", title: "完成一次对话", state: "manual" }] }, growth: { energy: 0, buddies: 0, draws: 0, rarity: {} }, checkin: { outcome: "closed" },
      ledger: { gained: 30, used: 0, sources: [["每日活跃奖励", 30]], entries: [{ at: Date.now() - 1000, credit: 30, name: "Bonus Pack", left: 30, source: "每日活跃奖励" }] } }],
    models: { at: Date.now(),
      ent: { account: "企业号", plan: { name: "企业", paid: true }, models: [
        { id: "kimi-k3.1-pro", name: "Kimi-K3.1-Pro", desc: "", rate: 0.97, context: 256000, reasoning: { levels: ["low", "high", "max"], default: "high", off: false } },
        { id: "kimi-k2.5", name: "Kimi-K2.5", desc: "", rate: 0.45, context: 256000, reasoning: { levels: ["medium"], default: "medium", fixed: true, off: false } }] },
      cn: { account: "国内测试", plan: { name: "体验版", paid: false }, models: [
        { id: "auto", name: "Auto", desc: "自动选择", rate: null, context: 256000, isDefault: true },
        { id: "hy3", name: "Hy3", desc: "混元", rate: 0, context: 192000, promo: { label: "限时免费", note: "", hours: "", until: 0, rate: 0 } },
        { id: "glm-5.2", name: "GLM-5.2", desc: "长程", rate: 0.79, context: 1000000, reasoning: { levels: ["high", "xhigh"], default: "high", off: true }, promo: { label: "夜间折扣", note: "", hours: "23:00–07:50", until: 0, rate: 0.5 } },
        { id: "glm-5.3", name: "GLM-5.3", desc: "旗舰", rate: 0.69, context: 1000000, tier: { label: "订阅优先", note: "会员优先调度", exclusive: false } },
        { id: "deepseek-v4.1-flash", name: "DeepSeek-V4.1-Flash", desc: "", rate: 0.11, context: 1000000, promo: { label: "夜间折扣", note: "非高峰期积分5折", hours: "非高峰", until: 0, rate: 0.06, approx: true } }] },
      intl: { account: "abroad", plan: { name: "Free", paid: false }, models: [
        { id: "deepseek-v4.1-flash-sg", name: "Deepseek-V4.1-Flash", desc: "", rate: 0.03, context: 1000000 },
        { id: "primary-model", name: "Primary", desc: "", rate: 3.31, context: 272000 },
        { id: "gpt-6-luna", name: "GPT-6-Luna", desc: "", rate: 0.07, context: 1000000, tier: { label: "Pro Only", note: "模型仅面向 Pro 用户开放。", exclusive: true } }] } } };
  board.accounts[0].expires = Date.now() - 60_000;
  board.accounts[2].expires = Date.now() + 3600_000;
  board.accounts[1].balance = { balance: 42.75, size: 2000, packages: [] };
  const receiptDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format();
  board.accounts[0].ledger.earned = { day: receiptDay, total: 110, modules: { checkin: 100, travel: 10 } };
  board.accounts[2].ledger.earned = { day: receiptDay, total: 30, modules: { active: 30 } };
  const bodyEl = new Element("body");
  let failConfig = false, snapshot = { config: status.config, accounts: status.accounts, jobs: [] };
  const polls = new Map();
  const context = vm.createContext({
    document: { body: bodyEl, getElementById: id => nodes.get(id) ?? (/^wb-(account-scope|record)-/.test(id) ? findNode(nodes.get("board"), n => n.id === id) : undefined), createElement: tag => new Element(tag), createElementNS: (ns, tag) => new Element(tag), querySelectorAll: selector => selector === "[data-action]" ? buttons : [], querySelector: () => null, addEventListener() {} },
    fetch: async (path, init) => { calls.push({ path, body: init.body ? JSON.parse(init.body) : undefined }); if (path === "/api/config" && failConfig) return { ok: false, json: async () => ({ error: "配置无效" }) }; return { ok: true, json: async () => path === "/api/status" ? structuredClone(snapshot) : path === "/api/board" ? structuredClone(board) : {} }; },
    setInterval(fn, ms) { polls.set(ms, fn); }, console
  });
  context.globalThis = context;
  for (const file of ["../page/board.js", "../public/app.js"]) vm.runInContext(readFileSync(new URL(file, import.meta.url), "utf8"), context);
  await setImmediate();
  assert.match(nodes.get("error").textContent, /后台是旧版本.*重启电脑/, "a v0.5.4-style status reports the upgrade issue instead of reading 'daily'");
  assert.equal(nodes.get("plugin-version").hidden, true, "no version is invented for a board without version data");
  assert.equal(saveButton.disabled, true);
  await polls.get(4000)(); await setImmediate();
  assert.equal(nodes.get("schedule-fields").children.length, 4, "polling must not append a second set of domestic fields");
  assert.equal(form.elements["schedule-daily"].readOnly, true);
  for (const oldStatus of [{ ...status, version: "0.7.10" }, { ...status, intlSchedules: undefined }, { ...status, config: { ...status.config, schedules: undefined } },
    { ...status, config: { ...status.config, schedules: { ...status.config.schedules, daily: null } } },
    { ...status, intlSchedules: {} }, { ...status, accounts: undefined }]) {
    snapshot = oldStatus;
    await polls.get(4000)(); await setImmediate();
    assert.equal(saveButton.disabled, true);
    await form.onsubmit({ preventDefault() {}, currentTarget: form });
    await assert.rejects(vm.runInContext('save({ enabled: false })', context), /后台是旧版本/);
  }
  assert.ok(!calls.some(call => call.path === "/api/config"), "neither the form nor a board control writes to an incompatible service");
  snapshot = status;
  await polls.get(4000)(); await setImmediate();
  assert.equal(saveButton.disabled, false);
  assert.equal(nodes.get("error").hidden, true);
  assert.equal(nodes.get("schedule-fields").children.length, 4);
  assert.equal(form.elements["schedule-daily"].readOnly, false);
  assert.equal(form.elements["intl-web"].value, defaults.intlSchedules.web.join(", "));
  board.version = "0.8.99";
  await polls.get(15000)(); await setImmediate();
  assert.equal(nodes.get("plugin-version").hidden, false);
  assert.equal(nodes.get("plugin-version").textContent, "v0.8.99", "the board response supplies the running version");
  assert.match(nodes.get("board-state").textContent, /^余额更新于 /);
  calls.length = 0;
  const text = node => typeof node === "string" ? node : [node.textContent || "", ...(node.children || []).map(text)].join(" ");
  const findNode = (node, predicate) => {
    if (typeof node === "string") return;
    if (predicate(node)) return node;
    for (const child of node.children || []) { const hit = findNode(child, predicate); if (hit) return hit; }
  };
  const all = (node, cls) => typeof node === "string" ? [] : [...(node.className === cls ? [node] : []), ...node.children.flatMap(c => all(c, cls))];
  const domesticTotal = findNode(nodes.get("board"), n => n.className === "wb-group-total");
  assert.equal(text(domesticTotal).replace(/\s+/g, " ").trim(), "120 个人积分 · 1 个账号 1 个企业账号 · 额度单独列示", "personal totals must exclude the independently shared enterprise allowance");
  const button = (node, label) => typeof node === "string" ? undefined : node.onclick && text(node).trim() === label ? node : node.children.map(c => button(c, label)).find(Boolean);

  assert.match(text(nodes.get("board")), /^\s*正在等待国内版 WorkBuddy 登录[\s\S]*https:\/\/www\.workbuddy\.cn\/login\?state=s/);

  // Primary navigation tabs separate functional modules from board view modes.
  const navTabs = [];
  (function walk(n) { if (typeof n === "string" || n.inert) return; if (n.dataset?.tab) navTabs.push(n.dataset.tab); (n.children || []).forEach(walk); })(nodes.get("board"));
  assert.deepEqual(navTabs, ["board", "accounts", "tasks", "schedule", "models"]);
  assert.equal(bodyEl.dataset.wbTab, "board");

  context.WBBoard.goTab("schedule");
  const concurrencyGroup = findNode(nodes.get("board"), n => n.getAttribute?.("aria-label") === "账号并发");
  await button(concurrencyGroup, "2").onclick();
  assert.ok(calls.some(call => call.path === "/api/config" && call.body.concurrency === 2));
  calls.length = 0;
  assert.match(text(nodes.get("board")), /任务队列进度[\s\S]*账号并发[\s\S]*旅行后自动开盲盒/);
  const workTab = key => findNode(nodes.get("board"), n => n.dataset?.workTab === key);
  workTab("runs").onclick();
  const record = findNode(nodes.get("board"), n => n.dataset?.job === "partial-job");
  assert.equal(record.open, false, "completed records start folded");
  assert.match(text(record), /部分失败[\s\S]*成长任务[\s\S]*成功 3 \/ 失败 1[\s\S]*桌面端对话1次：已领奖/);
  assert.ok(button(record, "现在重试"), "a real failed action can still be retried");
  const skipped = { id: "skipped-login", actions: ["tasks"], status: "skipped", accounts: ["intl:disabled"], created: new Date().toISOString(),
    counts: { succeeded: 0, failed: 0, total: 1, skipped: 1 },
    logs: [{ at: new Date().toISOString(), account: "intl:disabled", action: "tasks", message: "账号已停用，跳过本次操作" }] };
  context.WBBoard.render(nodes.get("board"), { ...board, jobs: [skipped, ...status.jobs] });
  const skippedRecord = findNode(nodes.get("board"), n => n.dataset?.job === skipped.id);
  assert.match(text(skippedRecord), /已跳过[\s\S]*成功 0 \/ 失败 0 \/ 跳过 1[\s\S]*账号已停用/);
  assert.equal(button(skippedRecord, "现在重试"), undefined);
  context.WBBoard.render(nodes.get("board"), { ...board, jobs: status.jobs });
  workTab("logs").onclick();
  assert.match(text(nodes.get("board")), /桌面端对话1次：已领奖/);
  const logPanel = findNode(nodes.get("board"), n => n.className === "wb-work-card");
  button(logPanel, "对话").onclick();
  assert.match(text(nodes.get("board")), /暂无记录/);
  context.WBBoard.goTab("board");

  const wonAt = new Date(Date.now() - 86400_000).toISOString();
  const priorDraw = { id: "prior-draw", actions: ["bonus"], status: "succeeded", accounts: ["cn:a"], created: wonAt,
    logs: [{ at: wonAt, account: "cn:a", action: "bonus", message: "成长抽奖 1/1：纪念杯（实物奖，请到成长中心填写收件信息）" }] };
  const priorBoard = { ...board, jobs: status.jobs, pastPrizeJobs: [priorDraw], prizeReminders: [{ job: priorDraw.id, account: "cn:a", prize: "纪念杯", at: wonAt }] };
  context.WBBoard.render(nodes.get("board"), priorBoard);
  const reminder = findNode(nodes.get("board"), n => n.className?.includes("wb-alert-prize"));
  assert.match(text(reminder), /国内测试 获得实物奖「纪念杯」[\s\S]*请到成长中心填写收件信息/);
  button(reminder, "查看执行记录").onclick();
  const drawRecord = findNode(nodes.get("board"), n => n.dataset?.job === priorDraw.id);
  assert.equal(drawRecord.open, true);
  assert.equal(context.document.activeElement, drawRecord.children[0]);
  assert.match(text(drawRecord), /成长抽奖 1\/1：纪念杯/);
  assert.deepEqual(calls, [], "the reminder opens retained records without sending a request");
  context.WBBoard.goTab("board");
  context.WBBoard.render(nodes.get("board"), { ...board, jobs: status.jobs });
  assert.equal(findNode(nodes.get("board"), n => n.className?.includes("wb-alert-prize")), undefined);

  // Accounts tab is the approved health/task matrix; the nav can become a sidebar.
  findNode(nodes.get("board"), n => n.dataset?.tab === "accounts").onclick();
  assert.equal(bodyEl.dataset.wbTab, "accounts");
  const accountText = text(nodes.get("board"));
  assert.match(accountText, /账号与健康[\s\S]*正常 1[\s\S]*需留意 0[\s\S]*连续失败 1[\s\S]*已暂停 1/);
  const accountScope = key => findNode(nodes.get("board"), n => n.dataset?.accountScope === key);
  const accountRows = () => all(nodes.get("board"), "wb-account-main-row");
  assert.deepEqual(["all", "domestic", "international", "enterprise", "abnormal"].map(key => accountScope(key)?.getAttribute("aria-label")),
    ["全部账号 3 个账号", "国内个人 1 个账号", "国际个人 1 个账号", "企业 1 个账号", "仅看异常 2 个账号"]);
  const filterAccounts = key => {
    const input = accountScope(key);
    input.focus();
    input.onchange();
    assert.equal(accountScope(key).checked, true);
    assert.equal(context.document.activeElement, accountScope(key), "filter changes retain keyboard focus");
    return accountRows().map(row => row.dataset.account);
  };
  assert.deepEqual(filterAccounts("international"), ["intl:x"]);
  assert.match(text(accountRows()[0]), /海外号[\s\S]*国际个人/);
  const internationalEnterprise = { id: "intl:e", name: "国际企业测试", realm: "intl", enterprise: true, enabled: false };
  context.WBBoard.render(nodes.get("board"), { ...board, accounts: [...board.accounts, internationalEnterprise] });
  assert.deepEqual(accountRows().map(row => row.dataset.account), ["intl:x"], "international personal still excludes enterprise after refresh");
  assert.deepEqual(filterAccounts("enterprise"), ["cn:e", "intl:e"]);
  assert.match(text(accountRows()[1]), /国际企业测试[\s\S]*企业账号[\s\S]*只读/);
  assert.deepEqual(filterAccounts("abnormal"), ["cn:e", "intl:x", "intl:e"]);
  context.WBBoard.render(nodes.get("board"), { ...board, accounts: [board.accounts[0]] });
  assert.deepEqual(filterAccounts("enterprise"), []);
  assert.equal(accountScope("enterprise").getAttribute("aria-label"), "企业 0 个账号");
  assert.match(text(nodes.get("board")), /暂无企业账号/);
  assert.deepEqual(filterAccounts("domestic"), ["cn:a"]);
  context.WBBoard.render(nodes.get("board"), { ...board, jobs: status.jobs });
  assert.deepEqual(filterAccounts("all"), ["cn:a", "cn:e", "intl:x"]);
  assert.deepEqual(calls, [], "category changes use existing snapshot data");
  assert.match(accountText, /账号 健康状态 · 下次定时 停用账号/);
  assert.doesNotMatch(accountText, /每日签到 · 加油站|成长任务 · 福利活动|成长计划连登/);
  assert.doesNotMatch(accountText, /执行成长任务|派出旅行|猫猫旅行/);
  const pauseTask = findNode(nodes.get("board"), n => n.textContent === "停用账号" && n.className === "wb-account-pause");
  assert.ok(pauseTask);
  await pauseTask.onclick();
  assert.ok(calls.some(call => call.path === "/api/config" && (call.body?.pausedAccounts || []).includes("cn:a")));
  calls.length = 0;
  assert.deepEqual(filterAccounts("domestic"), ["cn:a"]);
  const selectAll = findNode(nodes.get("board"), n => n.getAttribute?.("aria-label") === "选择当前筛选的全部账号");
  selectAll.checked = true;
  selectAll.onchange();
  assert.match(text(nodes.get("board")), /已选 1 个账号/);
  const batch = findNode(nodes.get("board"), n => n.className === "wb-account-batch");
  assert.equal(nodes.get("board").children[2].children[0], batch, "the fixed batch bar sits outside the page container");
  assert.deepEqual(all(batch, "wb-account-batch-button").map(node => text(node).trim()), ["刷新余额", "暂停账号任务", "取消选择"]);
  assert.match(readFileSync(new URL("../page/board.css", import.meta.url), "utf8"), /\.wb-account-batch\{[^}]*grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(readFileSync(new URL("../page/board.css", import.meta.url), "utf8"), /\.wb-board \.wb-account-table th:nth-child\(3\) \{ width: 46%; \}/);
  assert.doesNotMatch(readFileSync(new URL("../page/board.css", import.meta.url), "utf8"), /\.wb-account-table\{min-width:900px\}/);
  await button(batch, "暂停账号任务").onclick();
  assert.ok(calls.some(call => call.path === "/api/config" && (call.body?.pausedAccounts || []).includes("cn:a")));
  calls.length = 0;
  await button(batch, "取消选择").onclick();
  const accountToggle = findNode(nodes.get("board"), n => n.className === "wb-account-toggle" && /国内测试/.test(text(n)));
  accountToggle.onclick();
  assert.match(text(nodes.get("board")), /国内测试 · 诊断与积分[\s\S]*120 \/ 300 积分[\s\S]*连续失败 0 次[\s\S]*请求重试明细[\s\S]*HTTP 429[\s\S]*等待 5 秒后重试/);
  const retryAccount = findNode(nodes.get("board"), n => n.textContent === "重试失败操作" && n.className === "wb-account-detail-action");
  assert.ok(retryAccount);
  await retryAccount.onclick();
  assert.ok(calls.some(call => call.path === "/api/retry" && call.body.id === "partial-job"));
  calls.length = 0;
  const navToggle = nodes.get("wb-nav-toggle");
  const sidebar = findNode(nodes.get("board"), n => n.className === "wb-nav wb-side-nav");
  const horizontal = findNode(nodes.get("board"), n => n.className === "wb-nav wb-top-nav");
  assert.equal(navToggle.getAttribute("aria-pressed"), "false");
  assert.equal(sidebar.inert, true);
  assert.equal(horizontal.inert, false);
  navToggle.onclick();
  assert.equal(navToggle.getAttribute("aria-pressed"), "true");
  assert.equal(sidebar.inert, false);
  assert.equal(horizontal.inert, true);
  assert.equal(findNode(sidebar, n => n.dataset?.tab === "accounts").getAttribute("aria-current"), "page");
  assert.match(text(nodes.get("board")), /账号与健康[\s\S]*国内测试/);
  const splitter = findNode(nodes.get("board"), n => n.getAttribute?.("role") === "separator");
  assert.equal(splitter.hidden, false);
  context.WBBoard.render(nodes.get("board"), board);
  assert.equal(findNode(nodes.get("board"), n => n.getAttribute?.("role") === "separator"), splitter, "refresh keeps the same drag handle");
  navToggle.onclick();
  assert.equal(navToggle.getAttribute("aria-pressed"), "false");
  assert.equal(splitter.hidden, true);
  assert.equal(sidebar.inert, true);
  assert.equal(horizontal.inert, false);
  findNode(nodes.get("board"), n => n.dataset?.tab === "board").onclick();

  // Both status cards follow the accounts and disclose their own flat lists.
  const alertFooter = findNode(nodes.get("board"), n => n.className?.startsWith("wb-alert-footer"));
  const [alertSummary] = alertFooter.children;
  assert.equal(alertFooter.tag, "details");
  assert.equal(alertSummary.tag, "summary");
  assert.match(text(alertSummary).trimStart(), /^待处理事件/);
  assert.ok(findNode(alertSummary, n => n.className === "wb-alert-preview"), "the preview belongs to the expandable row");
  assert.equal(findNode(alertSummary, n => n.tag === "button"), undefined, "the row is one native control");
  const quota = findNode(nodes.get("board"), n => n.className === "wb-quota-details");
  assert.equal(quota.tag, "details");
  assert.equal(quota.children[0].tag, "summary");
  assert.match(text(quota.children[0]).trimStart(), /^模型额度/);
  for (const summary of [alertSummary, quota.children[0]]) {
    assert.equal(summary.lastChild.className, "wb-chevron");
    assert.equal(summary.lastChild.getAttribute("aria-hidden"), "true");
  }
  assert.ok(text(nodes.get("board")).indexOf("国内测试 个人 · 连登 8 天") < text(nodes.get("board")).indexOf("模型额度"));
  assert.match(text(nodes.get("board")), /模型额度[\s\S]*kimi-k3-1[\s\S]*国内测试[\s\S]*额度已用完[\s\S]*kimi-k3\.1-pro[\s\S]*企业号[\s\S]*排队中/);
  alertFooter.open = true;
  alertFooter.ontoggle();
  assert.match(text(alertSummary), /收起/);
  context.WBBoard.render(nodes.get("board"), board);
  assert.equal(findNode(nodes.get("board"), n => n.className?.startsWith("wb-alert-footer")).open, true, "a refresh preserves the expanded reminders");
  const rendered = text(nodes.get("board")), alerts = rendered.slice(rendered.indexOf("需要你处理"));
  assert.match(alerts, /需要你处理[\s\S]*网络\/代理连续失败，自动任务暂停至 \d\d\/\d\d \d\d:\d\d[\s\S]*120 积分（活动赠送）将作废[\s\S]*其他提醒 2 件[\s\S]*官方补偿 500 积分待领[\s\S]*「关注公众号」需手动完成 \+100 积分/);
  assert.doesNotMatch(alerts, /星巴克协作：邀请好友/);
  assert.match(alerts, /国内测试 的登录已过期[\s\S]*请在 Magpie「供应商」确认登录状态/);
  assert.doesNotMatch(alerts, /海外号 的登录/);

  // Tasks center: the restored per-account matrix, with the 0.7.4 boxes below it.
  findNode(nodes.get("board"), n => n.dataset?.tab === "tasks").onclick();
  assert.equal(bodyEl.dataset.wbTab, "tasks");
  assert.equal(nodes.get("board").children[2].children.length, 0, "switching views clears the floating batch controls");
  const taskText = text(nodes.get("board"));
  assert.match(taskText, /1 项可以自动做[\s\S]*2 项待办 · 1 项需手动 · 合计 \+100 积分/);
  assert.match(taskText, /全部 2[\s\S]*可领奖 0[\s\S]*可自动 1[\s\S]*需手动 1[\s\S]*未解锁 0/);
  assert.match(taskText, /国内版[\s\S]*积分 · 1 个账号[\s\S]*国内测试[\s\S]*1\/3 已领 · 2 项待办/);
  assert.match(taskText, /聊天 5 次[\s\S]*定时会完成[\s\S]*0\/1 · \+100 积分[\s\S]*执行/);
  assert.match(taskText, /关注公众号[\s\S]*需手动[\s\S]*官方客户端/);
  assert.match(taskText, /猫猫旅行快捷处理[\s\S]*一键收派/);
  assert.match(taskText, /Buddy 盲盒[\s\S]*打开全部[\s\S]*国内测试 能量 30 · 猫猫正在旅行，暂不能开盒/);
  assert.match(taskText, /官方补偿 1[\s\S]*国内测试 官方补偿 \+500 积分 · 剩余 5 天/);
  assert.match(taskText, /运营活动任务[\s\S]*星巴克协作/);
  assert.doesNotMatch(taskText, /有 \d+ 件需要你处理|查看全部任务/);
  const extras = findNode(nodes.get("board"), n => n.className === "wb-task-extras");
  assert.ok(extras, "travel, Buddy, compensation and campaigns live in one extras grid");
  assert.ok(findNode(extras, n => n.className?.includes("wb-task-panel")), "the two 0.7.4 panels are reused");
  assert.equal(all(nodes.get("board"), "wb-card-handle").length, 5, "the account card and four extras each get a drag grip");
  await findNode(nodes.get("board"), n => n.textContent === "补领奖励" && n.className === "wb-task-sweep").onclick();
  assert.ok(calls.some(call => call.path === "/api/run" && JSON.stringify(call.body) === JSON.stringify({ action: "sweep", accounts: [] })));
  calls.length = 0;
  await findNode(nodes.get("board"), n => n.textContent === "执行全部待办" && n.className === "wb-task-run-all").onclick();
  assert.ok(calls.some(call => call.path === "/api/run" && JSON.stringify(call.body) === JSON.stringify({ actions: ["tasks"], accounts: ["cn:a"] })));
  calls.length = 0;
  await findNode(nodes.get("board"), n => n.textContent === "执行" && n.className === "wb-task-run").onclick();
  assert.ok(calls.some(call => call.path === "/api/run" && JSON.stringify(call.body) === JSON.stringify({ actions: ["task"], accounts: ["cn:a"], task: "chat_5" })));
  calls.length = 0;
  await button(extras, "领取").onclick();
  assert.ok(calls.some(call => call.path === "/api/run" && JSON.stringify(call.body) === JSON.stringify({ action: "compensation", accounts: ["cn:a"] })));
  calls.length = 0;
  const buddyCard = () => findNode(nodes.get("board"), n => n.dataset?.card === "buddy");
  assert.equal(button(buddyCard(), "打开全部").disabled, true, "traveling cats do not count toward bulk opening");
  assert.equal(findNode(buddyCard(), n => n.tag === "button" && n.textContent === "开盲盒").disabled, true, "a traveling cat cannot be replaced by opening a box");
  const idle = { ...board.accounts[0], id: "cn:idle", name: "空闲猫猫", buddy: { affordable: 3, maxOpen: 2 }, travel: { state: "idle" } };
  const arrived = { ...idle, id: "cn:arrived", name: "归来猫猫", travel: { state: "arrived" } };
  const first = { ...idle, id: "cn:first", name: "首只猫猫", buddy: { affordable: 1, maxOpen: 1 }, travel: { state: "none" } };
  const unknown = { ...idle, id: "cn:unknown", name: "未知猫猫", travel: { state: "unknown" } };
  const missing = { ...idle, id: "cn:missing", name: "缺失猫猫", travel: undefined };
  const failed = { ...idle, id: "cn:failed", name: "查询失败猫猫", errors: { ...idle.errors, travel: "HTTP 502" } };
  const quotaFailed = { ...idle, id: "cn:quota-failed", name: "配额失败猫猫", errors: { ...idle.errors, buddy: "HTTP 502" } };
  board.accounts.push(idle, arrived, first, unknown, missing, failed, quotaFailed);
  context.WBBoard.render(nodes.get("board"), board);
  assert.match(text(buddyCard()), /归来猫猫 能量 30 · 旅行奖励待领取，暂不能开盒/);
  for (const blocked of [failed, unknown, missing, quotaFailed]) {
    const row = buddyCard().children.find(n => n.className === "wb-task-panel-row" && text(n).includes(blocked.name));
    if (blocked === quotaFailed) {
      assert.match(text(row), /配额查询失败/);
      assert.equal(findNode(row, n => n.tag === "button" && /^开 \d+ 个$/.test(n.textContent)), undefined);
    } else {
      assert.match(text(row), /旅行状态(?:无法确认|查询失败)/);
      assert.equal(findNode(row, n => n.tag === "button" && n.textContent === "开盲盒").disabled, true);
    }
  }
  const arrivedRow = buddyCard().children.find(n => n.className === "wb-task-panel-row" && text(n).includes(arrived.name));
  assert.equal(findNode(arrivedRow, n => n.tag === "button" && n.textContent === "开盲盒").disabled, true);
  await button(buddyCard(), "开 2 个").onclick();
  await button(buddyCard(), "开 1 个").onclick();
  await button(buddyCard(), "打开全部 · 3 个").onclick();
  assert.deepEqual(calls.filter(c => c.path === "/api/run").map(c => c.body), [
    { action: "buddy", accounts: ["cn:idle"] },
    { action: "buddy", accounts: ["cn:first"] },
    { action: "buddy", accounts: ["cn:idle", "cn:first"] }
  ], "only eligible or first-time accounts are submitted; the total uses the single-open cap");
  delete failed.errors.travel;
  context.WBBoard.render(nodes.get("board"), board);
  const recoveredRow = buddyCard().children.find(n => n.className === "wb-task-panel-row" && text(n).includes(failed.name));
  await button(recoveredRow, "开 2 个").onclick();
  await button(buddyCard(), "打开全部 · 5 个").onclick();
  assert.deepEqual(calls.filter(c => c.path === "/api/run").slice(-2).map(c => c.body), [
    { action: "buddy", accounts: ["cn:failed"] },
    { action: "buddy", accounts: ["cn:idle", "cn:first", "cn:failed"] }
  ], "a successful travel refresh restores both single and bulk opening");
  board.accounts.splice(-7);
  context.WBBoard.render(nodes.get("board"), board);
  calls.length = 0;
  const autoBuddy = findNode(nodes.get("board"), n => n.className === "wb-task-auto")?.children[1];
  assert.equal(autoBuddy.checked, false);
  assert.equal(autoBuddy.getAttribute("role"), "switch");
  assert.equal(autoBuddy.className, "wb-pill-switch");
  autoBuddy.checked = true;
  await autoBuddy.onchange();
  assert.ok(calls.some(call => call.path === "/api/config" && call.body.buddyAuto === true));
  calls.length = 0;

  // The old status filter and grouping still work after the restore.
  button(nodes.get("board"), "按状态分组").onclick();
  assert.match(text(nodes.get("board")), /定时会完成 \(1\)[\s\S]*需手动 \(1\)/);
  button(nodes.get("board"), "按账号分组").onclick();
  button(nodes.get("board"), "可自动 1").onclick();
  const filtered = text(nodes.get("board"));
  assert.match(filtered, /聊天 5 次/);
  assert.doesNotMatch(filtered, /关注公众号[\s\S]*需手动/);
  button(nodes.get("board"), "全部 2").onclick();

  // Back to Board: list view preserves original expanded account detail unchanged.
  findNode(nodes.get("board"), n => n.dataset?.tab === "board").onclick();
  assert.equal(findNode(nodes.get("board"), n => n.className === "wb-reward-cards"), undefined, "Board stays read-only for task actions");
  assert.match(text(nodes.get("board")), /kimi-k3-1 额度已用完 (今天|明天) \d\d:\d\d 恢复[\s\S]*kimi-k3.1-pro 排队中 第 907 位 · 预计 (今天|明天) \d\d:\d\d/);
  assert.match(text(nodes.get("board")), /模型额度[\s\S]*kimi-k3-1[\s\S]*国内测试 · 额度已用完[\s\S]*kimi-k3\.1-pro[\s\S]*企业号 · 排队中[\s\S]*第 907 位/);
  assert.match(text(nodes.get("board")), /积分流水 · 近 7 天 获得 \+110 · 用掉 3[\s\S]*每日签到 \+100 · 猫猫旅行 \+10[\s\S]*\+10 猫猫旅行 已用完[\s\S]*\+100 每日签到 余 100 · \d\d\/\d\d 作废/);
  assert.match(text(nodes.get("board")), /扣分明细 · 近 7 天 14 次扣分 · 另有 1 次免费[\s\S]*−0.37 glm-5.2 WorkBuddy[\s\S]*再显示 2 条[\s\S]*只保留最近 12 条/);
  const find = (node, cls) => typeof node === "string" ? undefined : node.className === cls ? node : node.children.map(c => find(c, cls)).find(Boolean);
  assert.match(text(find(nodes.get("board"), "wb-col-r")), /猫猫旅行[\s\S]*扣分明细 · 近 7 天/);
  assert.doesNotMatch(text(find(nodes.get("board"), "wb-col-l")), /扣分明细/);
  const receiptRows = all(nodes.get("board"), "wb-row wb-row-earnings").filter(r => r.tag === "button");
  assert.deepEqual(receiptRows.map(r => r.getAttribute("aria-expanded")), ["false", "false", "false"]);
  const receipts = all(nodes.get("board"), "wb-earned compact");
  assert.deepEqual(receipts.map(n => text(findNode(n, c => c.className?.startsWith("wb-earned-total"))).trim()), ["+110", "+30"], "one personal account is compact in either version, even alongside an enterprise account");
  assert.deepEqual(receiptRows.map(r => text(findNode(r, n => n.className?.startsWith("wb-earned-value"))).trim()), ["+110", "—", "+30"]);
  const notes = all(nodes.get("board"), "wb-alert-more");
  assert.equal(notes.length, 1);
  assert.ok(!notes[0].open);
  assert.equal(all(notes[0], "wb-alert-row plain").length, 2);
  assert.ok(findNode(nodes.get("board"), n => n.className?.startsWith("wb-alert-footer")));
  assert.ok(all(nodes.get("board"), "wb-fold").length >= 2 && all(nodes.get("board"), "wb-fold").every(f => !f.open));
  const intlDetail = all(nodes.get("board"), "wb-detail-grid").find(g => /每日活跃奖励/.test(text(g)));
  assert.ok(intlDetail);
  assert.doesNotMatch(text(intlDetail), /猫猫旅行/);
  assert.match(text(intlDetail), /每日活跃奖励 今日到账 \+30 \d\d:\d\d 到账；奖励在活跃后的次日凌晨发放[\s\S]*成长 连登 2 天/);
  assert.doesNotMatch(text(intlDetail), /暂无签到活动|每日签到|完成一次对话/);
  assert.doesNotMatch(text(nodes.get("board")), /「完成一次对话」/);

  const heads = all(nodes.get("board"), "wb-group-head").map(h => text(h).replace(/\s+/g, " ").trim());
  assert.equal(heads.length, 2);
  assert.match(heads[0], /^国内版 120 个人积分 · 1 个账号 1 个企业账号 · 额度单独列示 今日 0\/1 完成 · 成长 1\/3 · 近 7 天 \d+/);
  assert.match(heads[1], /^国际版 移到上面 0 个人积分 · 1 个账号 每日奖励 今日到账 \+30 · 近 7 天/);
  assert.doesNotMatch(heads[1], /成长|猫猫/);
  const receiptsStatus = structuredClone(board), rewardNow = Date.now();
  const intlReceipt = receiptsStatus.accounts.find(a => a.realm === "intl");
  const received = reason => {
    intlReceipt.ledger = ledger({ grants: [{ at: rewardNow, credit: 30, name: "Bonus Pack", left: 30, grantReason: reason }] }, {}, [], null, rewardNow, 7, "intl");
    context.WBBoard.render(nodes.get("board"), receiptsStatus, rewardNow);
    return text(all(nodes.get("board"), "wb-group-head")[1]);
  };
  assert.match(received("Campaign gift"), /每日奖励 今日到账 \+30/, "the status still reads the compatibility marker");
  assert.match(received("成长抽奖"), /每日奖励 今日未到账/, "a 30-credit draw must not imply the daily activity reward");
  context.WBBoard.render(nodes.get("board"), board);
  const listNames = () => all(nodes.get("board"), "wb-who").map(w => text(w).trim().split(/\s+/)[0]);
  assert.deepEqual(listNames(), ["国内测试", "企业号", "海外号"]);
  button(nodes.get("board"), "移到上面").onclick();
  assert.deepEqual(listNames(), ["海外号", "国内测试", "企业号"]);
  button(nodes.get("board"), "移到上面").onclick();
  assert.deepEqual(listNames(), ["国内测试", "企业号", "海外号"]);
  // Personal logins lead and enterprise logins close the 国内版 group, whatever order the API sends.
  board.accounts = [board.accounts[1], board.accounts[2], board.accounts[0]];
  nodes.get("board-refresh").onclick();
  await setImmediate();
  assert.deepEqual(listNames(), ["国内测试", "企业号", "海外号"]);

  // Board view switcher: Rings & Widgets live inside Board and keep the alert footer.
  button(nodes.get("board"), "圆环").onclick();
  assert.match(text(nodes.get("board")), /国际版[\s\S]*海外号[^海]*今日完成 1\/2/);
  assert.match(text(nodes.get("board")), /国内版\s+120\s+个人积分 · 1 个账号[\s\S]*1 个企业账号 · 额度单独列示[\s\S]*国内测试 120 积分 今日完成 1\/3/);
  findNode(nodes.get("board"), n => n.className === "wb-ringcard" && /国内测试/.test(text(n))).onclick();
  assert.match(text(nodes.get("board")), /今日活跃 连登 8 天[\s\S]*猫猫旅行 在咖啡馆[\s\S]*成长任务 1\/3[\s\S]*每日签到 已签到 \+100[\s\S]*近 7 天用量/);

  button(nodes.get("board"), "小组件").onclick();
  assert.match(text(nodes.get("board")), /即将作废 明天 120 积分[\s\S]*今日 0\/2 完成[\s\S]*签到 1\/1[\s\S]*猫猫 1 只在咖啡馆\s+国内测试 · 约 \d\d:\d\d 归来\s+能量 30[\s\S]*成长任务 1\/3[\s\S]*关注公众号 需手动\s+连登 8 天/);

  // Models tab
  findNode(nodes.get("board"), n => n.dataset?.tab === "models").onclick();
  assert.equal(bodyEl.dataset.wbTab, "models");
  assert.match(text(nodes.get("board")), /国内版 5[\s\S]*国际版 3[\s\S]*你现在能用 全部 5 个 不开会员也能用；1 个高峰时会员优先[\s\S]*正在优惠 3 个模型 限时免费 1 · 夜间折扣 2[\s\S]*最省积分 Hy3 免费 其次 DeepSeek-V4.1-Flash ×0.11[\s\S]*全部用户可用模型：5[\s\S]*Auto 默认[\s\S]*auto[\s\S]*256K\s+随任务浮动[\s\S]*GLM-5.2 夜间折扣[\s\S]*×0.79 23:00–07:50 ×0.50[\s\S]*GLM-5.3 订阅优先[\s\S]*DeepSeek-V4.1-Flash 夜间折扣[\s\S]*×0.11\s+非高峰 约 ×0.06/);
  assert.match(text(nodes.get("board")), /推理档位[\s\S]*auto\s+—\s+256K[\s\S]*glm-5.2\s+high\s+xhigh\s+可关/);
  assert.match(text(nodes.get("board")), /企业 2\s+国内版 5\s+国际版 3/);
  button(nodes.get("board"), "企业 2").onclick();
  assert.match(text(nodes.get("board")), /企业账号 企业号 模型由企业配置决定[\s\S]*企业账号读到的列表[\s\S]*Kimi-K3.1-Pro[\s\S]*low\s+high\s+max[\s\S]*Kimi-K2.5[\s\S]*medium\s+固定/);
  button(nodes.get("board"), "国际版 3").onclick();
  assert.match(text(nodes.get("board")), /你现在能用 2 个模型 共 3 个，另外 1 个是 Pro-only[\s\S]*国际版账号 Free 计划 abroad · 升级 Pro 才能用全部[\s\S]*最省积分 Deepseek-V4.1-Flash ×0.03[\s\S]*Free 用户可用模型：2[\s\S]*Primary[\s\S]*×3.31[\s\S]*Pro-only 模型：1[\s\S]*GPT-6-Luna Pro/);

  // Schedule & Logs tab
  findNode(nodes.get("board"), n => n.dataset?.tab === "schedule").onclick();
  assert.equal(bodyEl.dataset.wbTab, "schedule");
  assert.match(text(nodes.get("board")), /今日定时 · 每天 4 次\s+下一次 21:00 国内版 活跃 · 旅行 · 福利[\s\S]*国内版\s+运行中\s+09:00 完成[\s\S]*09:10 失败 成长任务[\s\S]*21:00 下一次[\s\S]*国际版\s+已暂停\s+10:30 已暂停 网页会话/);
  const scheduleCard = time => findNode(nodes.get("board"), n => n.className?.split(" ").includes("wb-slot") && n.children[0]?.children[0]?.textContent === time);
  assert.equal(scheduleCard("09:10").children[0].children[1].title, "本时段已执行 2 次，最多 3 次（含首次）");
  const oldSlot = board.today.slots.find(s => s.at === "09:10");
  Object.assign(oldSlot, { status: "partial", attempts: 3 });
  context.WBBoard.render(nodes.get("board"), board);
  const partial = scheduleCard("09:10").children[0].children[1];
  assert.equal(partial.textContent, "部分失败");
  assert.equal(partial.title, "本时段已执行 3 次，最多 3 次（含首次）");
  assert.equal(scheduleCard("21:00").children[0].children[1].textContent, "下一次");
  const switches = all(nodes.get("board"), "wb-switch");
  assert.deepEqual(switches.map(b => [b.attributes["aria-label"], b.attributes["aria-checked"]]), [["国内版定时", "true"], ["国际版定时", "false"]]);
  assert.equal(nodes.get("cn-state").textContent, "· 定时已暂停", "the settings card follows the saved config");
  await switches[1].onclick();
  assert.equal(switches[1].attributes["aria-checked"], "true");
  assert.deepEqual(calls.filter(c => c.path === "/api/config").at(-1).body, { intlEnabled: true }, "the WorkBuddy AI switch submits just its own setting");

  // Local panel account selection + manual action
  assert.deepEqual(nodes.get("accounts").children.map(row => row.children[1].children[0].textContent), ["国内测试", "国内测试二", "国际测试"]);
  assert.equal(nodes.get("accounts").children[2].className, "account intl");
  const checkbox = nodes.get("accounts").children[1].children[0]; checkbox.checked = true; checkbox.onchange();
  await buttons.find(b => b.dataset.action === "activity").onclick();
  assert.deepEqual(calls.find(c => c.path === "/api/run").body, { action: "activity", accounts: ["cn:b"] });

  const zones = nodes.get("tz-pick");
  assert.match(text(zones.firstChild.firstChild), /跟随 Magpie · UTC/);
  const zoneOptions = all(zones, "wb-pick-menu")[0].children.filter(b => b.onclick);
  assert.equal(zoneOptions.length, 6);
  zoneOptions[5].onclick();
  const custom = nodes.get("tz-custom");
  assert.equal(custom.hidden, false);
  custom.value = "Europe/Paris";
  custom.oninput();
  assert.equal(form.elements.timezone.value, "Europe/Paris");
  zoneOptions[2].onclick();
  assert.equal(custom.hidden, true);
  assert.equal(form.elements.timezone.value, "America/Los_Angeles");

  // Settings form deduplication & model choices
  assert.equal(form.elements.intlProxy.value, "http://127.0.0.1:1082", "the international proxy is filled from the saved config");
  form.elements["schedule-daily"].value = "21:00, 09:00, 09:00";
  form.elements["intl-web"].value = "11:00，10:30";
  assert.equal(context.WBBoard.modelChoices([{ id: "hy3", name: "Hy3", rate: 0 }, { id: "gpt-6-luna", name: "GPT-6-Luna", rate: 0.07, tier: { exclusive: true } }, { id: "glm-5.3", name: "glm-5.3", rate: 0.69 }], "gone").map(r => [r.id, r.tag || "", r.note || ""].join("|")).join(" "),
    "auto||优先当前免费的模型 hy3|免费|hy3 gpt-6-luna|Pro|gpt-6-luna glm-5.3|×0.69| gone||");
  form.elements["intl-model"] = nodes.get("intl-model-pick").children[0];
  const menu = all(nodes.get("intl-model-pick"), "wb-pick-menu")[0], option = menu?.children.find(b => text(b).includes("kimi-k3"));
  option.onclick();
  assert.equal(form.elements["intl-model"].value, "kimi-k3", "picking from the menu sets the form's value");
  form.elements["intl-model"].value = "hy3";
  form.elements.intlProxy.value = "127.0.0.1:1082";
  await form.onsubmit({ preventDefault() {}, currentTarget: form });
  assert.match(nodes.get("saved").textContent, /^国际版代理需要/);
  form.elements.intlProxy.value = "direct";
  assert.equal(form.elements.intlWeb.checked, true, "the switch shows the saved setting");
  form.elements.intlWeb.checked = false;
  form.elements.campaignApp.checked = true;
  await form.onsubmit({ preventDefault() {}, currentTarget: form });
  const saved = calls.filter(c => c.path === "/api/config").at(-1).body;
  assert.equal(saved.timezone, "America/Los_Angeles");
  assert.ok(!Object.hasOwn(saved, "intlCheckin"));
  assert.deepEqual([saved.schedules.daily, saved.schedules.sweep, saved.intlSchedules.web, saved.intlSchedules.daily, saved.intlWebModel, saved.intlWeb, saved.campaignApp, saved.intlProxy], [["09:00", "21:00"], ["10:01", "22:11"], ["10:30", "11:00"], ["09:01", "21:01"], "hy3", false, true, "direct"]);
  assert.ok(!("proxy" in saved) && !("enabled" in saved) && !("pausedAccounts" in saved), "unrelated settings can change while the form is open");
  assert.equal(nodes.get("saved").textContent, "已保存", "the save result sits beside the button");
  failConfig = true;
  await form.onsubmit({ preventDefault() {}, currentTarget: form });
  assert.match(nodes.get("saved").textContent, /^保存失败：配置无效/, "a failed save stays beside the button, not above the fold");

  // Back to board list view: enterprise login hides check-in and locked unlockAt renders properly.
  findNode(nodes.get("board"), n => n.dataset?.tab === "board").onclick();
  button(nodes.get("board"), "列表").onclick();
  assert.doesNotMatch(text(nodes.get("board")), /企业号：|没签上/);
  const unlockAt = new Date(2026, 10, 13).getTime();
  board.accounts.find(a => a.id === "cn:a").tasks.open.push({ title: "创建 1 个定时任务", state: "locked", unlockAt });
  context.WBBoard.render(nodes.get("board"), board, unlockAt - 1000);
  assert.match(text(nodes.get("board")), /创建 1 个定时任务 11\/13 00:00 解锁/);
  context.WBBoard.render(nodes.get("board"), board, unlockAt);
  assert.match(text(nodes.get("board")), /创建 1 个定时任务 未解锁/);

  const manualOnly = structuredClone(board);
  const manualAccount = manualOnly.accounts.find(a => a.id === "cn:a");
  manualAccount.tasks.open = [];
  manualAccount.buddy = { affordable: 0, maxOpen: 5 };
  context.WBBoard.goTab("tasks");
  context.WBBoard.render(nodes.get("board"), manualOnly);
  const taskBadge = () => findNode(nodes.get("board"), n => n.dataset?.tab === "tasks").lastChild;
  assert.equal(taskBadge().textContent, "1 待办", "unclaimed compensation counts without automatic growth tasks");
  assert.match(text(nodes.get("board")), /没有可自动执行的任务[\s\S]*0 项待办[\s\S]*官方补偿 1[\s\S]*国内测试 官方补偿 \+500 积分/);
  assert.match(text(nodes.get("board")), /国内测试 1\/3 已领 · 0 项待办[\s\S]*全部完成/, "accounts stay visible when every growth task is done");
  manualAccount.compensation.claimed = true;
  context.WBBoard.render(nodes.get("board"), manualOnly);
  assert.equal(taskBadge().hidden, true, "optional boxes and other realms do not raise manual todo badges");
  assert.match(text(nodes.get("board")), /官方补偿 暂无待领取/);
  assert.doesNotMatch(text(nodes.get("board")), /国内测试 官方补偿 \+500 积分/);
  assert.match(text(nodes.get("board")), /Buddy 盲盒[\s\S]*能量 30 · 没有可开盲盒/);
  assert.equal(findNode(nodes.get("board"), n => n.textContent === "打开全部" && n.className?.includes("wb-task-row-action")).disabled, true, "no boxes keeps a disabled open-all");
  assert.equal(findNode(nodes.get("board"), n => n.textContent === "开盲盒" && n.className === "wb-task-row-action").disabled, true, "no boxes keeps a disabled per-account action");
  assert.equal(findNode(nodes.get("board"), n => n.textContent === "全部领取" && n.className?.includes("wb-task-row-action")).disabled, true, "nothing claimable keeps a disabled bulk claim");
  assert.equal(findNode(nodes.get("board"), n => n.textContent === "领取" && n.className?.includes("wb-task-row-action")).disabled, true, "claimed compensation keeps a disabled row claim");
  manualAccount.errors.tasks = "ECONNREFUSED";
  context.WBBoard.render(nodes.get("board"), manualOnly);
  assert.match(text(nodes.get("board")), /任务读取失败：国内测试[\s\S]*检查网络和代理/);
  delete manualAccount.errors.tasks;
  for (const account of manualOnly.accounts) account.limits = [];
  manualAccount.balance.balance = 120.25;
  context.WBBoard.goTab("board");
  context.WBBoard.render(nodes.get("board"), manualOnly);
  assert.match(text(nodes.get("board")), /未记录到额度耗尽或排队/);
  assert.doesNotMatch(text(nodes.get("board")), /网关健康|全部可用/);
  button(nodes.get("board"), "小组件").onclick();
  const widgetTotal = findNode(nodes.get("board"), n => n.className?.includes("wb-w-realm"));
  assert.equal(text(widgetTotal).replace(/\s+/g, " ").trim(), "国内版 120.25", "widget subtotals also exclude enterprise allowance and keep fractions");

  const multi = structuredClone(board);
  for (const a of multi.accounts.filter(a => !a.enterprise)) {
    multi.accounts.push({ ...a, id: a.id + "-backup", name: a.name + "备用",
      ledger: { ...a.ledger, earned: { day: receiptDay, total: 5, modules: { other: 5 } } } });
  }
  context.WBBoard.setMode("list");
  context.WBBoard.render(nodes.get("board"), multi);
  calls.length = 0;
  const card = realm => findNode(nodes.get("board"), n => n.dataset?.earnedRealm === realm);
  const fold = realm => card(realm).children.find(n => n.tag === "button" && n.className?.includes("wb-earned-row"));
  const details = realm => findNode(card(realm), n => n.id === fold(realm).getAttribute("aria-controls"));
  const content = findNode(nodes.get("board"), n => n.className === "wb-page").lastChild;
  content.querySelector = selector => {
    const [, realm, target] = /^\[data-earned-realm="([^"]+)"\] (.*)$/.exec(selector) || [];
    if (target === ".wb-earned-row") return fold(realm);
    const module = /^\[data-earned-module="([^"]+)"\]$/.exec(target)?.[1];
    if (module) return findNode(card(realm), n => n.dataset?.earnedModule === module);
  };
  const selectedTravel = () => findNode(card("cn"), n => n.dataset?.earnedModule === "travel");
  assert.equal(fold("cn").getAttribute("aria-expanded"), "true");
  assert.doesNotMatch(text(card("cn")), /选择模块/);
  assert.equal(fold("cn").type, "button");
  assert.match(text(fold("cn")), /今日获得\s+\+115/);
  assert.doesNotMatch(text(fold("cn")), /个人账号|清除筛选|收起/);
  assert.match(text(details("cn")), /不含企业额度/);
  assert.equal(details("cn").hidden, false);
  selectedTravel().onclick();
  assert.equal(selectedTravel().getAttribute("aria-pressed"), "true");
  fold("cn").onclick();
  assert.equal(fold("cn").getAttribute("aria-expanded"), "false");
  assert.equal(details("cn").hidden, true);
  assert.equal(context.document.activeElement, fold("cn"));
  assert.equal(fold("intl").getAttribute("aria-expanded"), "true");
  assert.match(text(card("cn")), /今日获得\s+\+115/);
  assert.ok(!findNode(card("cn"), n => n.className === "wb-earned-mods"));
  const cnGroup = findNode(nodes.get("board"), n => n.className === "wb-group" && n.getAttribute("aria-label") === "国内版");
  assert.deepEqual(all(cnGroup, "wb-acct").map(r => text(findNode(r, n => n.className?.startsWith("wb-earned-value"))).trim()), ["+110", "+5", "—"]);
  fold("cn").onclick();
  assert.equal(selectedTravel().getAttribute("aria-pressed"), "false");
  assert.equal(fold("cn").getAttribute("aria-expanded"), "true");
  assert.deepEqual(calls, []);
});

test("magpie page wires board tabs, task actions, schedule pill and settings", async () => {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.value = ""; this.dataset = {}; this.style = {}; this.classList = { toggle(c, force) { this._on = force; }, add() {}, remove() {} }; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(k, v) { (this.attributes ||= {})[k] = v; }
    getAttribute(k) { return this.attributes?.[k] ?? null; }
    removeAttribute() {}
    querySelectorAll() { return []; }
    remove() {}
    focus() {}
    get firstChild() { return this.children[0]; }
    get lastChild() { return this.children.at(-1); }
  }
  const nodes = new Map(), requests = [], syncRequests = [];
  for (const id of ["state", "note", "request-status", "request-title", "request-hint", "request-check", "request-records", "board", "jobs", "panel", "cn-state", "intl-state", "sched-pill", "intl-model-pick", "tz-pick", "tz-custom", "settings", "settings-form", "open-settings", "close-settings", "save-settings", "save-status", "wb-nav-toggle", "plugin-version"]) nodes.set(id, new Element("div"));
  const repoAddress = Object.assign(new Element("input"), {
    value: "https://github.com/sabercomo/magpie-workbuddy-plus",
    select() { this.selected = true; }
  });
  const repoButton = Object.assign(new Element("button"), { dataset: { action: "open-github" } });
  const repoFallback = Object.assign(new Element("div"), { hidden: true });
  nodes.set("github-fallback", repoFallback);
  nodes.set("github-address", repoAddress);
  for (const id of ["sync-settings", "sync-role-hint", "sync-account-row", "sync-accounts", "sync-select-all", "sync-pick-summary", "sync-pick-count", "sync-result", "sync-result-title", "sync-result-hint", "sync-result-time",
    "sync-snapshot", "sync-actions", "sync-now", "sync-switch-master", "sync-switch-hint", "sync-clear", "sync-clear-hint",
    "sync-clear-confirm-panel", "sync-clear-cancel", "sync-clear-confirm", "sync-device-row", "sync-device-hint", "sync-devices"]) nodes.set(id, new Element("div"));
  const syncSection = nodes.get("sync-settings"), syncRoles = ["off", "master", "follower"].map(value => Object.assign(new Element("input"), { value }));
  syncSection.querySelectorAll = () => syncRoles;
  syncSection.addEventListener = (event, fn) => { syncSection[event] = fn; };
  for (const role of syncRoles) role.click = () => { for (const input of syncRoles) input.checked = input === role; syncSection.change(); };
  nodes.get("sync-accounts").querySelectorAll = selector => nodes.get("sync-accounts").children
    .flatMap(label => label.children.filter(child => child.type === "checkbox" && (selector !== "input:checked" || child.checked)));
  const form = nodes.get("settings-form");
  form.elements = Object.fromEntries(["daily", "tasks", "sweep", "night", "intl-daily", "intl-web", "intl-model", "intl-web-on", "campaign-app", "skill-share", "buddy-auto", "spread", "timezone", "proxy", "intlProxy"].map(k => [k, new Element("input")]));
  form.reportValidity = () => true;
  const bodyEl = new Element("body"), head = new Element("head");
  head.append = script => {
    script.isConnected = true;
    head.children.push(script);
    script.remove = () => {
      script.isConnected = false;
      head.children.splice(head.children.indexOf(script), 1);
    };
  };
  let releaseSave, expireSave, restoredOptions = {}, uncertainSave = false, navigations = 0;
  const pollTimers = [];
  const history = { state: {}, replaceState(state) { this.state = state; } };
  const localStorage = { getItem() { throw new DOMException("opaque iframe", "SecurityError"); }, setItem() { throw new DOMException("opaque iframe", "SecurityError"); } };
  const location = {
    href: "http://magpie.test/plugins/fixture/index.html?existing=kept&wb-build=abc123",
    get search() { return new URL(this.href).search; },
    get hash() { return new URL(this.href).hash; },
    replace(href) {
      if (href.split("#")[0] !== this.href.split("#")[0]) navigations++;
      this.href = href;
    },
    reload() { navigations++; }
  };
  const context = vm.createContext({
    history, localStorage, location, URL, URLSearchParams,
    WBPLUS: {
      version, panel: "http://127.0.0.1:4389", build: "abc123", generated: new Date().toISOString(), at: Date.now(), enabled: true, intlEnabled: true,
      schedules: structuredClone(defaults.schedules), intlSchedules: structuredClone(defaults.intlSchedules),
      settings: { timezone: "Asia/Shanghai", spread: 10, proxy: "", intlProxy: "http://127.0.0.1:1082", intlWebModel: "auto", intlWeb: true, campaignApp: false, skillShare: true },
      intl: { accounts: 0 }, today: { timezone: "Asia/Shanghai", next: { kind: "tasks", at: "21:10", status: "upcoming" }, slots: [{ kind: "tasks", at: "21:10", status: "upcoming" }] },
      accounts: [{ id: "cn:a", name: "主力号", expires: 0, errors: {}, balance: { balance: 100, size: 200, packages: [] }, tasks: { total: 2, claimed: 1, credit: 50, open: [{ code: "skill_1", title: "技能任务", state: "claimable", current: 1, target: 1, credit: 50 }] }, travel: { state: "arrived", location: "大理", reward: 30 } }],
      jobs: []
    },
    crypto,
    magpie: { options: { get: async () => restoredOptions, set: async opts => { if (opts.request) requests.push(opts.request); if (opts.syncRequest) syncRequests.push(opts.syncRequest); if (uncertainSave) throw new Error("fixture write reply lost"); } } },
    document: { head, body: bodyEl, getElementById: id => nodes.get(id), createElement: tag => new Element(tag), createElementNS: (ns, tag) => new Element(tag), querySelectorAll: selector => selector === "[data-action]" ? [repoButton] : [], querySelector: () => null, addEventListener() {} },
    setInterval() {}, setTimeout(fn, ms) { if (ms === 3000) releaseSave = fn; if (ms === 30000) expireSave = fn; if (ms === 1000 || ms === 15000) pollTimers.push({ fn, ms }); }, clearTimeout() {}, console: { error() {} }
  });
  const view = context.WBPLUS, saveButton = nodes.get("save-settings");
  context.WBPLUS = { ...view, at: 0, version: undefined, settings: undefined, intlSchedules: undefined };
  context.globalThis = context;
  for (const file of ["../page/board.js", "../page/requests.js", "../page/app.js"]) vm.runInContext(readFileSync(new URL(file, import.meta.url), "utf8"), context);
  assert.match(nodes.get("note").textContent, /后台是旧版本.*重启电脑/);
  assert.equal(nodes.get("plugin-version").hidden, true);
  assert.equal(saveButton.disabled, true);
  await saveButton.onclick({ currentTarget: saveButton });
  await assert.rejects(vm.runInContext('ask("config", { config: { concurrency: 2 } })', context), /后台是旧版本/);
  assert.equal(requests.length, 0, "the old snapshot must not submit a settings or board configuration request");
  const firstPoll = pollTimers.shift();
  assert.equal(firstPoll?.ms, 1000, "cold sidebar checks for an available snapshot without waiting 15 seconds");
  firstPoll.fn();
  assert.deepEqual(pollTimers, [], "a pending poll does not queue a second read");
  head.lastChild.onerror();
  const retryPoll = pollTimers.shift();
  assert.equal(retryPoll?.ms, 1000, "file not published yet: keep waiting in the startup window");
  retryPoll.fn();
  context.WBPLUS = view;
  head.lastChild.onload();
  assert.equal(pollTimers.shift()?.ms, 15000, "successful first data returns to steady-state polling");
  assert.equal(navigations, 0);
  assert.equal(requests.length, 0, "startup polling never sends a host request");
  context.location.protocol = "https:";
  context.location.hostname = "magpie.example.test";
  await repoButton.onclick();
  assert.equal(requests.length, 0, "the web UI must not ask the Docker host to open a browser");
  assert.equal(repoFallback.hidden, false);
  assert.equal(repoAddress.selected, true, "clipboard denial still leaves a selected, copyable address");
  const copied = [];
  context.navigator = { clipboard: { writeText: async text => { copied.push(text); } } };
  await repoButton.onclick();
  assert.deepEqual(copied, [repoAddress.value]);
  assert.equal(repoFallback.hidden, true);
  assert.equal(requests.length, 0);
  context.location.hostname = "wails.localhost";
  await repoButton.onclick();
  assert.deepEqual(requests.map(r => r.action), ["open-github"], "the desktop WebView keeps the native opener");
  const githubRequest = requests.shift();
  context.WBPLUS = { ...view, request: { id: githubRequest.id, action: "open-github", ok: false, error: "无法打开浏览器" } };
  vm.runInContext("paint()", context);
  assert.equal(repoFallback.hidden, false, "native opener failure also leaves a copyable address");
  repoFallback.hidden = true;
  delete context.location.protocol;
  delete context.location.hostname;
  for (const patch of [{ schedules: { daily: [] } }, { intlSchedules: { daily: "09:00", web: [] } }]) {
    context.WBPLUS = { ...view, ...patch };
    vm.runInContext("paint()", context);
    assert.match(nodes.get("note").textContent, /后台是旧版本/);
    assert.equal(saveButton.disabled, true);
    await saveButton.onclick();
    assert.equal(requests.length, 0);
  }
  context.WBPLUS = { ...view, today: { slots: {} } };
  context.WBBoard.goTab("schedule");
  assert.doesNotThrow(() => vm.runInContext("paint()", context));
  assert.match(nodes.get("note").textContent, /无法显示后台数据.*刷新/);
  assert.equal(saveButton.disabled, true);
  context.WBPLUS = view;
  vm.runInContext("paint()", context);
  assert.equal(nodes.get("plugin-version").hidden, false);
  assert.equal(nodes.get("plugin-version").textContent, `v${view.version}`, "the sidebar uses the running version in the snapshot");
  assert.equal(saveButton.disabled, false);
  assert.equal(nodes.get("note").hidden, true);
  for (const file of ["../page/index.html", "../public/index.html"]) {
    assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), "utf8"), /intl-checkin|intlCheckin|国际版签到/);
  }
  assert.doesNotThrow(() => vm.runInContext("fill(globalThis.WBPLUS)", context));
  assert.equal(vm.runInContext('Object.hasOwn(readSettings(syncForm), "intlCheckin")', context), false);

  assert.equal(nodes.get("sched-pill").textContent, "定时运行中 · 下次 21:10");
  for (const file of ["../page/index.html", "../public/index.html"]) assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), "utf8"), /打开本机面板|使用说明|仅本机访问|后台自动更新|<footer\b/);
  nodes.get("sched-pill").onclick();
  assert.equal(bodyEl.dataset.wbTab, "schedule");

  const findNode = (node, pred) => typeof node === "string" ? undefined : pred(node) ? node : (node.children || []).map(c => findNode(c, pred)).find(Boolean);
  assert.match(readFileSync(new URL("../page/index.html", import.meta.url), "utf8"), /class="wb-header-brand"[^>]*>\s*<button[^>]*id="wb-nav-toggle"/);
  const navToggle = nodes.get("wb-nav-toggle");
  navToggle.onclick();
  assert.equal(navToggle.getAttribute("aria-pressed"), "true");
  findNode(nodes.get("board"), n => n.className === "wb-nav wb-side-nav").children.find(n => n.dataset.tab === "tasks").onclick();
  navToggle.onclick();
  assert.equal(bodyEl.dataset.wbTab, "tasks");
  const acknowledge = () => {
    view.request = { id: requests.at(-1).id, action: requests.at(-1).action, ok: true };
    vm.runInContext("paint()", context);
  };
  await findNode(nodes.get("board"), n => n.textContent === "补领奖励" && n.className === "wb-task-sweep").onclick();
  assert.equal(requests.at(-1).action, "sweep");
  assert.equal(navigations, 1, "confirmed write opens the HTML entry");
  const reopenedURL = new URL(location.href);
  assert.equal(reopenedURL.pathname, "/plugins/fixture/index.html");
  assert.equal(reopenedURL.searchParams.get("existing"), "kept");
  assert.equal(reopenedURL.hash, "#wb-tab=tasks", "reload must carry the tab without Web Storage or history state");
  assert.equal(history.state.wbPending.id, requests.at(-1).id, "tab persistence must not erase the receipt marker");
  const count = requests.length;
  await assert.rejects(vm.runInContext('ask("all")', context), /确认/);
  assert.equal(requests.length, count);
  nodes.get("request-check").onclick();
  assert.match(nodes.get("request-hint").textContent, /正在检查后台状态/);
  context.document.head.lastChild.onerror();
  assert.match(nodes.get("request-hint").textContent, /无法读取最新快照/);
  for (const check of [() => nodes.get("request-check").onclick(), () => vm.runInContext("reload()", context)]) {
    check(); context.WBPLUS = { ...view, build: "new" }; context.document.head.lastChild.onload();
    assert.equal(navigations, 1, "snapshot inspection cannot wake a host with a pending request");
  }
  assert.match(nodes.get("request-hint").textContent, /已检查，暂未收到这次任务的回执/);
  context.WBPLUS = view;
  nodes.get("request-records").onclick();
  assert.equal(bodyEl.dataset.wbTab, "schedule");
  assert.equal(findNode(nodes.get("board"), n => n.dataset?.workTab === "runs").getAttribute("aria-pressed"), "true");
  assert.equal(requests.length, count, "both inspection controls are read-only");
  context.WBBoard.goTab("tasks");
  acknowledge();
  nodes.get("request-check").onclick();
  context.WBPLUS = { ...view, build: "new" }; context.document.head.lastChild.onload();
  assert.equal(navigations, 1, "manual inspection never navigates, even after the receipt");
  vm.runInContext("reload()", context);
  context.WBPLUS = { ...view, build: "new" }; context.document.head.lastChild.onload();
  assert.equal(navigations, 2, "an idle page can still load an upgraded build on its regular poll");
  context.WBPLUS = view;
  await findNode(nodes.get("board"), n => n.textContent === "领奖并出发" && n.className === "wb-task-run claim").onclick();
  assert.equal(requests.at(-1).action, "travel");
  assert.equal(requests.at(-1).accounts.join(","), "cn:a");
  acknowledge();

  // Exercise page/app.js through the options fixture, including request receipts.
  const savedAccounts = view.accounts;
  const buddyRows = [
    ["idle", "idle", {}], ["first", "none", {}], ["unknown", "unknown", {}],
    ["missing", undefined, {}], ["failed", "idle", { travel: "HTTP 502" }],
    ["quota", "idle", { buddy: "HTTP 502" }], ["traveling", "traveling", {}], ["arrived", "arrived", {}]
  ].map(([name, state, errors]) => ({ ...savedAccounts[0], id: `cn:buddy-${name}`, name: `fixture-${name}`,
    travel: state ? { state } : undefined, errors, buddy: { affordable: name === "first" ? 1 : 3, maxOpen: 2 } }));
  view.accounts = buddyRows;
  vm.runInContext("paint()", context);
  const buddyCard = () => findNode(nodes.get("board"), n => n.dataset?.card === "buddy");
  const buddyRow = name => findNode(buddyCard(), n => n.className === "wb-task-panel-row" &&
    findNode(n, child => child.className === "wb-task-row-name" && child.textContent === name));
  const buddyButton = (root, label) => findNode(root, n => n.tag === "button" && n.textContent === label);
  for (const row of buddyRows.slice(2)) {
    const renderedRow = buddyRow(row.name);
    assert.ok(renderedRow, "ineligible accounts remain visible");
    assert.equal(findNode(renderedRow, n => n.tag === "button" && /^开 \d+ 个$/.test(n.textContent)), undefined);
    if (!row.errors.buddy) assert.equal(buddyButton(renderedRow, "开盲盒").disabled, true);
  }
  assert.equal(requests.filter(r => r.action === "buddy").length, 0, "rendering blocked accounts submits no work");
  for (const [name, label] of [["idle", "开 2 个"], ["first", "开 1 个"]]) {
    await buddyButton(buddyRow(`fixture-${name}`), label).onclick();
    acknowledge();
  }
  await buddyButton(buddyCard(), "打开全部 · 3 个").onclick();
  acknowledge();
  assert.deepEqual(requests.filter(r => r.action === "buddy").map(r => Array.from(r.accounts)), [
    ["cn:buddy-idle"], ["cn:buddy-first"], ["cn:buddy-idle", "cn:buddy-first"]
  ]);
  delete buddyRows[4].errors.travel;
  vm.runInContext("paint()", context);
  await buddyButton(buddyRow("fixture-failed"), "开 2 个").onclick();
  acknowledge();
  await buddyButton(buddyCard(), "打开全部 · 5 个").onclick();
  acknowledge();
  assert.deepEqual(requests.filter(r => r.action === "buddy").slice(-2).map(r => Array.from(r.accounts)), [
    ["cn:buddy-failed"], ["cn:buddy-idle", "cn:buddy-first", "cn:buddy-failed"]
  ]);
  view.accounts = savedAccounts;
  vm.runInContext("paint()", context);

  // The App conversation setting is saved by Magpie's page too.
  nodes.get("open-settings").onclick();
  assert.equal(form.elements["campaign-app"].checked, false);
  form.elements["campaign-app"].checked = true;
  assert.equal(form.elements.intlProxy.value, "http://127.0.0.1:1082", "the international proxy is filled from the saved config");
  form.elements.intlProxy.value = "direct";
  const zonePicker = nodes.get("tz-pick").firstChild;
  const options = zonePicker.lastChild.children.filter(b => b.onclick);
  assert.equal(options[1].getAttribute("aria-selected"), "true");
  options[0].onclick();
  assert.equal(form.elements.timezone.value, "magpie");
  const button = nodes.get("save-settings");
  assert.match(readFileSync(new URL("../page/index.html", import.meta.url), "utf8"), /<button type="button" id="save-settings">/);
  await button.onclick({ currentTarget: button });
  const savedPage = requests.filter(r => r.action === "config").at(-1);
  assert.deepEqual(JSON.parse(JSON.stringify(savedPage.config)), { campaignApp: true, intlProxy: "direct", timezone: "magpie" }, "the Magpie form only sends settings changed since it was filled");
  assert.equal(nodes.get("settings").hidden, false, "a successful submission must not close Settings");
  assert.match(nodes.get("save-status").textContent, /等待后台保存/);
  vm.runInContext("paint()", context);
  assert.equal(form.elements.intlProxy.value, "direct", "a stale snapshot must not roll back the draft");
  view.settings = { ...view.settings, ...savedPage.config };
  acknowledge();
  assert.equal(nodes.get("settings").hidden, false, "the receipt must not close Settings");
  assert.equal(nodes.get("save-status").textContent, "已保存设置。");
  assert.equal(button.disabled, true, "the save button is disabled while saving");

  // A malformed international proxy is rejected locally too.
  form.elements.intlProxy.value = "127.0.0.1:1082";
  releaseSave();
  await button.onclick({ currentTarget: button });
  assert.match(nodes.get("save-status").textContent, /^国际版代理需要/);
  assert.equal(button.disabled, false, "a rejected proxy does not disable the button");
  assert.equal(requests.filter(r => r.action === "config").length, 1, "nothing is sent for an invalid proxy");
  form.elements.intlProxy.value = "direct";

  // A malformed time keeps the settings open and says so beside the button.
  form.elements.daily.value = "9:00";
  await button.onclick({ currentTarget: button });
  assert.equal(nodes.get("save-status").textContent, "时间「9:00」不对，应为 HH:MM，例如 09:00");
  assert.equal(nodes.get("save-status").classList._on, true);
  assert.equal(button.disabled, false, "a rejected save does not disable the button");
  assert.equal(requests.filter(r => r.action === "config").length, 1, "nothing is sent for an invalid time");

  form.elements.daily.value = defaults.schedules.daily.join(", ");
  form.elements.spread.value = 15;
  await button.onclick();
  const rejected = requests.at(-1);
  assert.equal(rejected.config.spread, 15);
  view.request = { id: rejected.id, action: "config", ok: false, error: "测试：未保存" };
  vm.runInContext("paint()", context);
  assert.equal(nodes.get("settings").hidden, false);
  assert.match(nodes.get("save-status").textContent, /保存失败.*未保存/);
  assert.equal(Number(form.elements.spread.value), 15, "the failed save preserves the draft");
  releaseSave();
  await button.onclick();
  assert.equal(requests.at(-1).config.spread, 15, "the same changes can be retried after rejection");
  view.settings = { ...view.settings, ...requests.at(-1).config };
  acknowledge();
  releaseSave();

  expireSave = undefined;
  form.elements.spread.value = 17;
  const savesBefore = requests.filter(r => r.action === "config").length;
  await button.onclick();
  releaseSave();
  assert.equal(button.disabled, true, "an unconfirmed save stays locked");
  await button.onclick();
  assert.equal(requests.filter(r => r.action === "config").length, savesBefore + 1);
  assert.equal(typeof expireSave, "function", "missing settings receipts must have a deadline");
  expireSave();
  assert.match(nodes.get("save-status").textContent, /未确认.*保存/);
  assert.equal(Number(form.elements.spread.value), 17);
  assert.equal(button.disabled, true, "an unresolved write must not be superseded after the UI timeout");
  const delayed = requests.at(-1);
  form.elements.spread.value = 18;
  nodes.get("settings-form").oninput();
  await button.onclick();
  assert.equal(requests.filter(r => r.action === "config").length, savesBefore + 1);
  nodes.get("intl-model-pick").firstChild.open = true;
  view.settings = { ...view.settings, ...delayed.config, skillShare: false, intlWebModel: "fixture-concurrent-model" };
  acknowledge();
  assert.equal(nodes.get("save-status").textContent, "已保存设置。", "a late receipt still settles an unconfirmed save");
  assert.equal(Number(form.elements.spread.value), 18, "a late receipt does not overwrite newer edits");
  assert.equal(form.elements["skill-share"].checked, false, "a different writer's change appears on untouched controls");
  assert.equal(form.elements["intl-model"].value, "fixture-concurrent-model", "an open picker uses the actual saved baseline");
  assert.equal(nodes.get("intl-model-pick").firstChild.open, true, "refresh does not close the picker");
  await button.onclick();
  assert.equal(requests.filter(r => r.action === "config").length, savesBefore + 2);
  assert.deepEqual(JSON.parse(JSON.stringify(requests.at(-1).config)), { spread: 18 });
  view.settings = { ...view.settings, ...requests.at(-1).config };
  acknowledge();
  releaseSave();

  uncertainSave = true;
  form.elements.spread.value = 19;
  await button.onclick();
  uncertainSave = false;
  assert.match(nodes.get("save-status").textContent, /未确认.*保存/);
  assert.doesNotMatch(nodes.get("save-status").textContent, /提交失败/, "a lost reply is not proof of write failure");
  const ambiguous = requests.at(-1);
  view.settings = { ...view.settings, ...ambiguous.config };
  acknowledge();
  assert.equal(nodes.get("save-status").textContent, "已保存设置。");
  releaseSave();

  const now = Date.now(), target = "3895cb43-f6c8-4081-89ae-01cf236350aa";
  const master = { name: "设备 102A4DEC", role: "master", local: false, online: true, seen: now - 120_000 };
  view.sync = {
    actions: { clear: true, now: true },
    target, role: "follower", code: "received", count: 1, at: now, picks: [], applied: 12,
    choices: [{ id: "cn:a", name: "本地测试", realm: "cn", kind: "personal" },
      { id: "enterprise:cn:opaque", name: "企业测试", realm: "cn", kind: "enterprise" },
      { id: "api:intl:opaque", name: "密钥 AABBCC", realm: "intl", kind: "api" }],
    snapshot: { ...master, until: now + 480_000, generation: 12 },
    devices: [master, { name: "设备 3895CB43", role: "follower", local: true, online: true, seen: now, generation: 12 },
      { name: "设备 A9608AE4", role: "follower", local: false, online: false, seen: now - 3 * 3600_000, generation: 11 }]
  };
  vm.runInContext("paint()", context);
  assert.equal(nodes.get("sync-account-row").hidden, true);
  assert.equal(nodes.get("sync-device-row").hidden, false);
  assert.equal(nodes.get("sync-actions").hidden, false);
  assert.equal(nodes.get("sync-switch-master").hidden, false);
  const oldPageSync = view.sync;
  view.sync = { ...view.sync, actions: undefined };
  vm.runInContext("paint()", context);
  assert.equal(nodes.get("sync-now").hidden, true, "an older service does not get the new sync-now control");
  view.sync = oldPageSync;
  vm.runInContext("paint()", context);
  assert.equal(nodes.get("sync-now").hidden, false);
  assert.match(nodes.get("sync-snapshot").textContent, /当前主机是设备 102A4DEC.*本机已应用第 12 代/);
  const [, local, stale] = nodes.get("sync-devices").children;
  assert.match(local.children[0].children[1].textContent, /本机.*第 12 代/);
  assert.equal(stale.children[1].children[0].textContent, "离线");
  assert.equal(stale.children[1].children[1].textContent, "3 小时前");
  nodes.get("sync-switch-master").onclick();
  assert.equal(syncRequests.length, 0, "switching the draft never writes or takes over a lease");
  assert.equal(nodes.get("sync-account-row").hidden, false);
  const labels = nodes.get("sync-accounts").children;
  assert.equal(labels[1].children[1].children[0].textContent.trim(), "企业");
  assert.equal(labels[2].children[1].children[0].textContent.trim(), "API Key");
  assert.ok(labels.every(label => !label.children[0].checked), "new shareable credentials are never preselected");
  const selectAll = nodes.get("sync-select-all"), pickCount = nodes.get("sync-pick-count");
  const checked = () => labels.map(label => label.children[0].checked);
  assert.equal(selectAll.textContent, "全选");
  selectAll.onclick();
  assert.deepEqual(checked(), [true, true, true]);
  assert.equal(selectAll.textContent, "取消全选");
  assert.match(pickCount.textContent, /3 \/ 3/);
  selectAll.onclick();
  assert.deepEqual(checked(), [false, false, false]);
  assert.equal(selectAll.textContent, "全选");
  await button.onclick();
  assert.equal(syncRequests.length, 0, "an empty master draft is not saved or sent as a clear request");
  assert.match(nodes.get("save-status").textContent, /至少选择一个/);
  selectAll.onclick();
  labels[0].children[0].checked = false;
  syncSection.change();
  assert.equal(selectAll.textContent, "全选");
  assert.match(pickCount.textContent, /2 \/ 3/);
  selectAll.onclick();
  assert.equal(syncRequests.length, 0, "batch selection only changes the draft");
  vm.runInContext("paint()", context);
  assert.equal(syncRoles[1].checked, true, "refresh keeps the draft role");
  assert.equal(selectAll.textContent, "取消全选", "refresh keeps the draft account selection");
  await button.onclick();
  assert.equal(syncRequests.length, 1);
  const { role, picks, target: machine } = syncRequests[0];
  assert.deepEqual(JSON.parse(JSON.stringify({ role, picks, machine })), { role: "master", picks: view.sync.choices.map(choice => choice.id), machine: target });

  // The save acknowledgement turns the draft into the saved master state.
  view.sync = { ...view.sync, role: "master", picks: [...picks], code: "published", count: 3, reply: { id: syncRequests[0].id, error: "" } };
  vm.runInContext("paint()", context);
  assert.equal(nodes.get("save-status").textContent, "已保存账号同步设置。");
  assert.equal(nodes.get("sync-account-row").hidden, false);
  assert.equal(nodes.get("sync-clear").hidden, false);
  assert.equal(nodes.get("sync-clear").disabled, false);
  assert.equal(nodes.get("sync-now").disabled, false);

  // Clearing needs a second click and sends the explicit empty selection.
  nodes.get("sync-clear").onclick();
  assert.equal(nodes.get("sync-clear-confirm-panel").hidden, false);
  nodes.get("sync-clear-cancel").onclick();
  assert.equal(nodes.get("sync-clear-confirm-panel").hidden, true);
  nodes.get("sync-clear").onclick();
  await nodes.get("sync-clear-confirm").onclick();
  assert.equal(syncRequests.length, 2);
  const clearing = syncRequests[1];
  assert.deepEqual(JSON.parse(JSON.stringify({ role: clearing.role, picks: clearing.picks, clear: clearing.clear, target: clearing.target })),
    { role: "master", picks: [], clear: true, target });
  assert.equal(nodes.get("sync-clear").disabled, true);
  assert.equal(nodes.get("sync-now").disabled, true);

  // The clear acknowledgement hides the action and explains the empty state.
  view.sync = { ...view.sync, picks: [], code: "cleared", count: 0, reply: { id: clearing.id, error: "" }, at: now };
  vm.runInContext("paint()", context);
  assert.equal(nodes.get("save-status").textContent, "已清除共享账号。请保持同步开启，直到所有设备都同步过。");
  assert.equal(nodes.get("sync-result-title").textContent, "已清除共享");
  assert.equal(nodes.get("sync-clear").hidden, true);
  assert.equal(nodes.get("sync-clear-hint").hidden, false);
  assert.match(nodes.get("sync-clear-hint").textContent, /共享账号已清空/);
  assert.equal(nodes.get("sync-now").disabled, false);

  // The status button asks for one force poll without resending a role.
  await nodes.get("sync-now").onclick();
  assert.equal(syncRequests.length, 3);
  const polling = syncRequests[2];
  assert.equal(polling.now, true);
  assert.equal(polling.role, undefined);
  assert.equal(polling.picks, undefined);
  assert.equal(polling.target, target);
  assert.equal(nodes.get("sync-now").textContent, "同步中…");
  assert.equal(nodes.get("sync-now").disabled, true);
  view.sync = { ...view.sync, reply: { id: polling.id, error: "" } };
  vm.runInContext("paint()", context);
  assert.equal(nodes.get("save-status").textContent, "已提交立即同步。");
  assert.equal(nodes.get("sync-now").textContent, "立即同步");
  assert.equal(nodes.get("sync-now").disabled, false);

  view.sync = { ...view.sync, choices: [] };
  vm.runInContext("paint()", context);
  assert.equal(selectAll.hidden, true);
  assert.equal(nodes.get("sync-pick-summary").hidden, true);
  // Reopen the actual app script in an opaque frame, not just its board renderer.
  const loadAgain = (overrides = {}) => {
    const frame = vm.createContext({
      ...context, location, localStorage, history: { state: {}, replaceState() {} },
      WBPLUS: view, setTimeout() {}, setInterval() {}, ...overrides
    });
    frame.globalThis = frame;
    for (const file of ["../page/board.js", "../page/requests.js", "../page/app.js"]) {
      vm.runInContext(readFileSync(new URL(file, import.meta.url), "utf8"), frame);
    }
    return frame;
  };
  location.href = location.href.split("#")[0] + "#existing-anchor";
  const result = loadAgain();
  result.WBBoard.goTab("board");
  assert.equal(location.hash, "#existing-anchor&wb-tab=board", "switching tabs preserves the original fragment");
  result.WBBoard.goTab("does-not-exist");
  assert.equal(location.hash, "#existing-anchor&wb-tab=board", "invalid tabs cannot overwrite the marker");
  result.WBBoard.goTab("tasks");
  loadAgain();
  assert.equal(bodyEl.dataset.wbTab, "tasks", "actual app startup restores the newest tab even without storage");
  assert.equal(location.hash, "#existing-anchor&wb-tab=tasks");
  const previousWrites = requests.length;
  restoredOptions = { request: { id: "fixture-later-action", action: "refresh", at: Date.now() },
    wbConfigReceipt: { id: "fixture-settings-reload", at: Date.now() } };
  const pendingFrame = loadAgain();
  await setImmediate();
  assert.equal(button.disabled, true, "a new frame discovers the pending save without replay");
  nodes.get("open-settings").onclick();
  const beforeSave = Number(form.elements.spread.value);
  form.elements.spread.value = beforeSave + 2;
  nodes.get("settings-form").oninput();
  view.settings = { ...view.settings, spread: beforeSave + 1 };
  view.request = { id: restoredOptions.wbConfigReceipt.id, ok: true, action: "config" };
  vm.runInContext("paint()", pendingFrame);
  assert.equal(button.disabled, false);
  assert.equal(nodes.get("save-status").textContent, "已保存设置。");
  assert.equal(Number(form.elements.spread.value), beforeSave + 2, "the recovered ACK does not erase newer edits");
  assert.equal(requests.length, previousWrites);
  form.elements.spread.value = beforeSave;
  await button.onclick();
  assert.equal(requests.at(-1).config.spread, beforeSave, "a deliberate reversal compares with the confirmed snapshot");

  let clock = Date.now();
  class FrameDate extends Date { static now() { return clock; } }
  restoredOptions = { wbConfigReceipt: { id: "fixture-settings-expired", at: clock } };
  view.request = undefined;
  view.generated = new Date(clock).toISOString();
  const expiryFrame = loadAgain({ Date: FrameDate });
  await setImmediate();
  assert.equal(button.disabled, true);
  clock += 600_001;
  vm.runInContext("paint()", expiryFrame);
  assert.equal(button.disabled, true, "a pre-expiry snapshot does not unlock a retry");
  const optionsRead = Promise.withResolvers();
  const reopenWrites = requests.length;
  const reopenedExpiry = loadAgain({ Date: FrameDate, magpie: { ...context.magpie,
    options: { ...context.magpie.options, get: () => optionsRead.promise }
  } });
  assert.equal(button.disabled, true, "Save is not available before the host restore");
  await button.onclick();
  assert.equal(requests.length, reopenWrites, "an early click does not submit");
  optionsRead.resolve(restoredOptions);
  await setImmediate();
  assert.equal(button.disabled, true, "a new frame also cannot save against a pre-expiry snapshot");
  view.generated = new Date(clock).toISOString();
  vm.runInContext("paint()", reopenedExpiry);
  assert.equal(button.disabled, false, "the same frame can retry once a fresh snapshot follows expiry");
  assert.match(nodes.get("save-status").textContent, /可以重试/);

});

test("the page shows why it cannot reach the service, holds its controls, and recovers by itself", async () => {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.value = ""; this.dataset = {}; this.style = {}; this.classList = { toggle(c, force) { this._on = force; } }; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(k, v) { (this.attributes ||= {})[k] = v; }
    getAttribute(k) { return this.attributes?.[k] ?? null; }
    removeAttribute() {}
    querySelectorAll() { return []; }
    remove() {}
    focus() {}
    get firstChild() { return this.children[0]; }
    get lastChild() { return this.children.at(-1); }
  }
  // One stub per id the real page has, so a missing node never fails this test for the wrong reason.
  const nodes = new Map(), requests = [];
  const markup = readFileSync(new URL("../page/index.html", import.meta.url), "utf8");
  for (const [, id] of markup.matchAll(/\bid="([A-Za-z0-9-]+)"/g)) nodes.set(id, new Element(id === "settings-form" ? "form" : "div"));
  for (const id of ["settings", "request-status", "note", "github-fallback"]) nodes.get(id).hidden = true;
  // The two header menus (a summary cannot be disabled) and the settings button.
  const controls = ["run-menu", "add-menu", "open-settings"].map(id => Object.assign(new Element(id === "open-settings" ? "button" : "details"), { id }));
  const form = nodes.get("settings-form");
  form.elements = new Proxy({}, { get: () => ({ value: "", checked: false, readOnly: false }) });
  form.reportValidity = () => true;
  for (const id of ["settings-form", "sync-settings", "sync-accounts"]) Object.assign(nodes.get(id), { querySelectorAll: () => [], addEventListener() {} });
  nodes.get("settings-form").querySelector = () => null;
  const bodyEl = Object.assign(new Element("body"), { dataset: {} }), head = new Element("head");
  const context = vm.createContext({
    location: { reload() {} },
    WBPLUS: { version, panel: "http://127.0.0.1:4389", build: "abc123", generated: new Date().toISOString(), at: Date.now(), enabled: true, intlEnabled: true,
      schedules: structuredClone(defaults.schedules), intlSchedules: structuredClone(defaults.intlSchedules),
      settings: { timezone: "Asia/Shanghai", spread: 10, proxy: "", intlProxy: "", intlWebModel: "auto", intlWeb: true, campaignApp: false, skillShare: true },
      intl: { accounts: 0 }, today: { timezone: "Asia/Shanghai", next: null, slots: [] }, accounts: [], jobs: [] },
    crypto,
    magpie: { options: { get: async () => ({}), set: async opts => { if (opts.request) requests.push(opts.request); } } },
    document: { head, body: bodyEl, getElementById: id => nodes.get(id), createElement: tag => new Element(tag), createElementNS: (ns, tag) => new Element(tag), querySelectorAll: selector => selector === ".header-actions details, .header-actions button" ? controls : [], querySelector: () => null, addEventListener() {} },
    setInterval() {}, setTimeout(fn, ms) { if (ms === 3000) releaseSave = fn; }, clearTimeout() {}, console: { error() {} }
  });
  const healthy = context.WBPLUS;
  context.globalThis = context;
  for (const file of ["page/board.js", "page/requests.js", "page/app.js"]) vm.runInContext(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), context);
  vm.runInContext("paint()", context);
  assert.match(nodes.get("state").textContent, /^余额更新于 /);
  assert.deepEqual(controls.map(c => c.inert), [false, false, false], "a reachable service leaves the controls usable");
  assert.equal(nodes.get("note").hidden, true);

  // The plugin wrote this because the service did not answer.
  const notice = "后台无响应：访问 http://127.0.0.1:3439 超时，请查看 service.log。若端口仍在监听且本机 TCP 测试失败，请检查 Windows 防火墙或终端安全软件对 magpie-bun.exe 的规则。";
  context.WBPLUS = { generated: new Date().toISOString(), fault: { state: "后台无响应", notice, blocked: "后台没有响应，暂时不能操作", severity: "bad", at: new Date().toISOString() } };
  vm.runInContext("paint()", context);
  const note = nodes.get("note");
  assert.equal(nodes.get("state").textContent, "后台无响应");
  assert.equal(note.hidden, false, "the reason is on the page, not only in Magpie's log");
  assert.equal(note.textContent, notice, "the plugin's wording is shown as it is");
  assert.equal(note.className, "note bad");
  assert.deepEqual(controls.map(c => c.inert), [true, true, true], "both menus and settings cannot be opened");
  assert.equal(nodes.get("save-settings").disabled, true);
  assert.equal(nodes.get("plugin-version").hidden, true, "no service version is claimed");
  assert.equal(requests.length, 0, "showing a fault sends nothing to Magpie");

  // Nothing has reached the page yet: name the state, without guessing a cause.
  context.WBPLUS = undefined;
  vm.runInContext("paint()", context);
  assert.equal(nodes.get("state").textContent, "后台还没有启动");
  assert.equal(note.hidden, true, "no reason is known, so none is invented");
  assert.deepEqual(controls.map(c => c.inert), [true, true, true]);
  await assert.rejects(vm.runInContext('ask("all")', context), /后台还没有启动/);
  assert.equal(requests.length, 0, "a press on a held control reaches Magpie as no request");

  // An older service will not step aside. It is still a service, and Settings is how the port is changed: the header stays usable.
  context.WBPLUS = { generated: new Date().toISOString(), handoff: "old" };
  vm.runInContext("paint()", context);
  assert.equal(nodes.get("state").textContent, "后台尚未完成升级");
  assert.deepEqual(controls.map(c => c.inert), [false, false, false], "the header controls are not held for an old service");
  assert.match(note.textContent, /后台是旧版本/, "the page's own notice for an old service stays");
  assert.equal(nodes.get("note").className, "note bad");

  // The service answers again and its next board replaces the fault: nothing for the user to dismiss.
  context.WBPLUS = healthy;
  vm.runInContext("paint()", context);
  await setImmediate(); // The options bridge must finish initial recovery before Save is available.
  assert.match(nodes.get("state").textContent, /^余额更新于 /);
  assert.deepEqual(controls.map(c => c.inert), [false, false, false]);
  assert.equal(nodes.get("save-settings").disabled, false);
});

test("neither Plus settings panel owns the Magpie automatic update switch", () => {
  for (const page of ["../page/", "../public/"]) {
    const html = readFileSync(new URL(page + "index.html", import.meta.url), "utf8");
    const script = readFileSync(new URL(page + "app.js", import.meta.url), "utf8");
    assert.doesNotMatch(html, /name="autoUpdate"|>自动更新<|plugin-update-title/);
    assert.doesNotMatch(script, /autoUpdate/);
  }
});

test("both panels skip redundant DOM rebuilds when snapshot data is unchanged and rerender on real or deadline changes", async () => {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.value = ""; this.dataset = {}; this.style = {}; this.classList = { toggle() {} }; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(k, v) { (this.attributes ||= {})[k] = v; }
    getAttribute(k) { return this.attributes?.[k] ?? null; }
    removeAttribute() {}
    querySelectorAll() { return []; }
    querySelector() { return null; }
    addEventListener() {}
    remove() {}
    focus() {}
    get firstChild() { return this.children[0]; }
    get lastChild() { return this.children.at(-1); }
  }
  const baseNow = Date.parse("2026-12-07T07:00:00Z");
  let clock = baseNow;
  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  }
  const makeView = (overrides = {}) => ({
    version, panel: "http://127.0.0.1:4389", build: "b1", generated: new Date(clock).toISOString(), at: baseNow,
    enabled: true, intlEnabled: false,
    schedules: structuredClone(defaults.schedules), intlSchedules: structuredClone(defaults.intlSchedules),
    settings: { timezone: "Asia/Shanghai", spread: 10, proxy: "", intlProxy: "", intlWebModel: "auto", intlWeb: true, campaignApp: false, skillShare: true, buddyAuto: false },
    sync: { role: "master", paused: false, target: "00000000-0000-0000-0000-000000000001", picks: [], devices: [{ name: "设备 A", role: "follower", online: true, seen: baseNow }] },
    intl: { accounts: 0 }, today: { timezone: "Asia/Shanghai", next: null, slots: [] },
    accounts: [{ id: "cn:u1", name: "User 1", realm: "cn", enterprise: false, enabled: true, paused: false, expires: baseNow + 60_000, balance: { balance: 10, size: 10, packages: [] }, travel: { state: "traveling", location: "Park", departAt: baseNow - 60_000, arriveAt: baseNow + 120_000 }, errors: {}, health: { state: "normal", failures: 0, cooldownUntil: 0, next: null } }],
    jobs: [], ...overrides
  });

  // 1. Magpie sandbox page (page/app.js)
  const pageNodes = new Map();
  for (const [, id] of readFileSync(new URL("../page/index.html", import.meta.url), "utf8").matchAll(/\bid="([A-Za-z0-9-]+)"/g)) {
    pageNodes.set(id, new Element(id === "settings-form" ? "form" : "div"));
  }
  for (const id of ["settings", "request-status", "note", "github-fallback"]) pageNodes.get(id).hidden = true;
  pageNodes.get("settings-form").elements = new Proxy({}, { get: () => ({ value: "", checked: false, readOnly: false }) });
  pageNodes.get("settings-form").reportValidity = () => true;
  const navigations = [];
  const pageCtx = vm.createContext({
    Date: FakeDate, URL, location: { href: "wails://localhost/page/index.html?_o=fixture&wb-build=b1#wb-tab=schedule", hash: "#wb-tab=schedule", protocol: "wails:", hostname: "localhost",
      reload() { navigations.push("same URL"); }, replace(url) { navigations.push(url); } },
    WBPLUS: makeView(), crypto,
    magpie: { options: { get: async () => ({}), set: async () => {} } },
    document: { head: new Element("head"), body: new Element("body"), getElementById: id => pageNodes.get(id), createElement: tag => new Element(tag), createElementNS: (ns, tag) => new Element(tag), querySelectorAll: () => [], querySelector: () => null, addEventListener() {} },
    setInterval() {}, setTimeout() {}, clearTimeout() {}, console
  });
  pageCtx.globalThis = pageCtx;
  vm.runInContext(readFileSync(new URL("../page/board.js", import.meta.url), "utf8"), pageCtx);
  let pageRenders = 0;
  const origPageRender = pageCtx.WBBoard.render;
  pageCtx.WBBoard.render = (...args) => { pageRenders++; return origPageRender(...args); };
  for (const file of ["../page/requests.js", "../page/app.js"]) vm.runInContext(readFileSync(new URL(file, import.meta.url), "utf8"), pageCtx);
  assert.equal(pageRenders, 1);

  // Changing generated, build, pageReceipts, or follower heartbeat timestamp does not rebuild the board.
  clock += 15_000;
  pageCtx.WBPLUS = makeView({
    build: "b2", pageReceipts: [{ id: "r1", ok: true }],
    sync: { role: "master", paused: false, target: "00000000-0000-0000-0000-000000000001", picks: [], devices: [{ name: "设备 A", role: "follower", online: true, seen: clock }] }
  });
  vm.runInContext("paint()", pageCtx);
  assert.equal(pageRenders, 1);

  // Sync paused state, usage-history receipt, deadline crossing, and balance change all trigger rerenders.
  pageCtx.WBPLUS = makeView({ sync: { role: "master", paused: true, target: "00000000-0000-0000-0000-000000000001", picks: [], devices: [] } });
  vm.runInContext("paint()", pageCtx);
  assert.equal(pageRenders, 2);

  pageCtx.WBPLUS = makeView({ sync: { role: "master", paused: true, target: "00000000-0000-0000-0000-000000000001", picks: [], devices: [] }, request: { id: "u1", action: "usage-history", ok: false, error: "bad" } });
  vm.runInContext("paint()", pageCtx);
  assert.equal(pageRenders, 3);

  clock = baseNow + 60_000; // account expires deadline reached
  vm.runInContext("paint()", pageCtx);
  assert.equal(pageRenders, 4);

  pageCtx.WBPLUS.accounts[0].balance.balance = 25;
  vm.runInContext("paint()", pageCtx);
  assert.equal(pageRenders, 5);

  // The open Magpie frame has old code, even when a new snapshot arrives.
  // Don't navigate while a manual status check forbids upgrades.
  await setImmediate();
  for (const allowUpgrade of [false, true]) {
    vm.runInContext(`reload(${allowUpgrade})`, pageCtx);
    const node = pageCtx.document.head.lastChild;
    node.isConnected = true;
    pageCtx.WBPLUS = makeView({ build: "0123456789ab" });
    node.onload();
    assert.deepEqual(navigations, allowUpgrade ? [
      "wails://localhost/page/index.html?_o=fixture&wb-build=0123456789ab#wb-tab=schedule"
    ] : [], "only an allowed upgrade navigates to the new build URL without dropping the tab");
  }

  // 2. Local panel (public/app.js)
  clock = baseNow;
  const pubNodes = new Map();
  for (const [, id] of readFileSync(new URL("../public/index.html", import.meta.url), "utf8").matchAll(/\bid="([A-Za-z0-9-]+)"/g)) {
    pubNodes.set(id, new Element(id === "config-form" ? "form" : "div"));
  }
  const submitBtn = new Element("button");
  pubNodes.get("config-form").querySelector = () => submitBtn;
  pubNodes.get("config-form").elements = new Proxy({}, { get: () => ({ value: "", checked: false, readOnly: false }) });
  let accountRebuilds = 0;
  const accountsHost = pubNodes.get("accounts");
  const origReplace = accountsHost.replaceChildren.bind(accountsHost);
  accountsHost.replaceChildren = (...args) => { accountRebuilds++; return origReplace(...args); };
  let pubStatus = { version, config: { ...defaults, proxy: "", intlProxy: "" }, syncPaused: false, intlSchedules: structuredClone(defaults.intlSchedules), intlModels: [], accounts: [{ id: "cn:u1", name: "User 1", realm: "cn", enterprise: false, enabled: true }], jobs: [] };
  let pubBoard = makeView();
  const polls = new Map();
  const pubCtx = vm.createContext({
    Date: FakeDate,
    document: { body: new Element("body"), getElementById: id => pubNodes.get(id), createElement: tag => new Element(tag), createElementNS: (ns, tag) => new Element(tag), querySelectorAll: () => [], querySelector: () => null, addEventListener() {} },
    fetch: async path => ({ ok: true, json: async () => structuredClone(path === "/api/status" ? pubStatus : { ...pubBoard, generated: new Date(clock).toISOString() }) }),
    setInterval(fn, ms) { polls.set(ms, fn); }, console
  });
  pubCtx.globalThis = pubCtx;
  vm.runInContext(readFileSync(new URL("../page/board.js", import.meta.url), "utf8"), pubCtx);
  let pubRenders = 0;
  const origPubRender = pubCtx.WBBoard.render;
  pubCtx.WBBoard.render = (...args) => { pubRenders++; return origPubRender(...args); };
  vm.runInContext(readFileSync(new URL("../public/app.js", import.meta.url), "utf8"), pubCtx);
  await setImmediate();
  assert.equal(pubRenders, 1);
  assert.equal(accountRebuilds, 1);

  clock += 15_000;
  await polls.get(4000)();
  await polls.get(15000)();
  assert.equal(accountRebuilds, 1, "unchanged /api/status skips rebuilding the #accounts list");
  assert.equal(pubRenders, 1, "unchanged /api/board with only a newer generated stamp skips WBBoard.render");

  pubStatus.accounts[0].enabled = false;
  await polls.get(4000)();
  assert.equal(accountRebuilds, 2);

  pubBoard.accounts[0].balance.balance = 42;
  await polls.get(15000)();
  assert.equal(pubRenders, 2);

  const loginHint = "登录可能已失效，请到 Magpie官方插件检查";
  const textOf = node => typeof node === "string" ? node : [node.textContent, ...node.children.map(textOf)].join(" ");
  const find = (node, klass) => node?.className === klass ? node : node?.children?.map(child => find(child, klass)).find(Boolean);
  for (const [context, nodes, repaint] of [
    [pageCtx, pageNodes, async view => { pageCtx.WBPLUS = view; vm.runInContext("paint()", pageCtx); }],
    [pubCtx, pubNodes, async view => { pubBoard = view; await polls.get(15000)(); }]
  ]) {
    const cn = makeView().accounts[0], host = nodes.get("board");
    const off = { ...cn, checkin: { outcome: "off" } };
    context.WBBoard.goTab("board");
    await repaint(makeView({ accounts: [off, { ...off, id: "cn:u2", name: "User 2" }] }));
    assert.match(textOf(find(host, "wb-who")), /自动签到未开启/);
    assert.match(textOf(find(host, "wb-col-r")), /请在 Magpie 官方 WorkBuddy 插件中开启「每日签到」。/);
    assert.match(textOf(find(host, "wb-alert-preview")), /国内版自动签到未开启 · 请在 Magpie 官方 WorkBuddy 插件中开启「每日签到」。/);
    assert.equal(find(host, "wb-alert-more-body").children.length, 1);
    assert.doesNotMatch(textOf(host), /会在当天自动签到|设置 › 用量 › 插件/);
    await repaint(makeView({ accounts: [{ ...cn, checkin: { outcome: "excluded" } }] }));
    assert.match(textOf(find(host, "wb-alert-preview")), /User 1：自动签到未开启.*Magpie 官方 WorkBuddy 插件/);
    assert.doesNotMatch(textOf(host), /国内版自动签到未开启/);
    await repaint(makeView({ accounts: [{ ...cn, checkin: { outcome: "waiting" } }] }));
    assert.match(textOf(find(host, "wb-who")), /未签到/);
    assert.doesNotMatch(textOf(host), /自动签到未开启/);

    const ai = { ...off, id: "intl:u1", name: "AI", realm: "intl" };
    await repaint(makeView({ accounts: [off, ai, { ...ai, id: "intl:u2" }] }));
    const alerts = find(host, "wb-alert-more-body");
    assert.equal(alerts.children.length, 2, "one switch reminder per provider");
    assert.match(textOf(alerts), /国际版自动签到未开启.*请在 Magpie 官方插件中开启「WorkBuddy AI · 每日签到」。/);
    await repaint(makeView({ accounts: [{ ...ai, checkin: { outcome: "claimed", credit: 100 } }] }));
    assert.match(textOf(find(host, "wb-who")), /已签到 \+100/);
    assert.doesNotMatch(textOf(host), /自动签到未开启|定时会签到/);

    const view = makeView();
    const account = view.accounts[0], balance = account.balance;
    account.health = { state: "failed", failures: 3 };
    account.checkin = { outcome: "failed" };
    delete account.balance;
    const boardText = () => textOf(nodes.get("board"));
    const moneyText = () => textOf(find(nodes.get("board"), "wb-money")).trim();
    const healthText = () => find(nodes.get("board"), "wb-account-health-cell").children.at(-1).textContent;
    const note = copy => {
      context.WBBoard.goTab("board");
      assert.equal(moneyText(), copy);
      assert.ok(boardText().includes("签到失败"), "the separate check-in outcome remains visible");
      context.WBBoard.goTab("accounts");
      assert.equal(healthText(), copy);
    };
    account.errors = { balance: "/billing/meter/get-user-resource: HTTP 401，Unauthorized" };
    await repaint(view);
    note(loginHint);
    for (const [reason, copy] of [
      ["server_rejected", "服务器拒绝续期，请到 Magpie官方插件重新登录"],
      ["network_failed", "网络失败"],
      ["save_failed", "续期成功，但新登录未保存，请检查 Magpie"]
    ]) {
      account.renewalIssue = reason;
      await repaint(view);
      note(copy);
    }
    account.balance = balance;
    await repaint(view);
    context.WBBoard.goTab("board");
    assert.equal(moneyText(), `${balance.balance} / ${balance.size}`);
    assert.ok(!moneyText().includes("未保存"), "a renewal diagnostic does not replace an available balance");
    delete account.balance;
    delete account.renewalIssue;
    account.errors = { balance: "/billing/meter/get-user-resource: HTTP 429，限流", usage: "/usage: HTTP 401，Unauthorized" };
    await repaint(view);
    assert.equal(moneyText(), "积分读取失败", "a 401 from another read does not explain the balance failure");
    account.errors = { balance: "/billing/meter/get-user-resource: HTTP 429，限流" };
    await repaint(view);
    assert.equal(moneyText(), "积分读取失败");
    context.WBBoard.goTab("accounts");
    assert.notEqual(healthText(), loginHint, "rate limiting is not a sign-in failure");
    account.errors = {};
    await repaint(view);
    assert.notEqual(healthText(), loginHint, "historical task failures do not keep the login warning after recovery");
  }

  // Exercise the shared control and both actual request bridges.
  const pageWrites = [], panelWrites = [];
  pageCtx.magpie.options.set = async options => { if (options.request) pageWrites.push(structuredClone(options.request)); };
  const originalFetch = pubCtx.fetch;
  pubCtx.fetch = async (path, init) => {
    if (path !== "/api/relogin") return originalFetch(path, init);
    const body = JSON.parse(init.body); panelWrites.push(body);
    return { ok: true, json: async () => ({ status: "waiting", realm: body.realm, account: body.account, accountName: "Same", enterprise: true, noOpen: body.noOpen, started: new Date(clock).toISOString() }) };
  };
  const walk = (node, predicate) => {
    if (!node || typeof node === "string") return;
    if (predicate(node)) return node;
    return node.children?.map(child => walk(child, predicate)).find(Boolean);
  };
  for (const [context, nodes, repaint, sandbox] of [
    [pageCtx, pageNodes, async view => { pageCtx.WBPLUS = view; vm.runInContext("paint()", pageCtx); }, true],
    [pubCtx, pubNodes, async view => { pubBoard = view; await polls.get(15000)(); }, false]
  ]) {
    const noOpen = !sandbox; // Use the official flow in Magpie and exercise the fallback in the panel.
    const view = makeView(), person = view.accounts[0];
    Object.assign(person, { name: "Same", expires: clock - 1, reloginTarget: "a".repeat(64) });
    const enterprise = { ...person, id: "cn:u1:enterprise:fixture", enterprise: true, expires: clock + 60_000, balance: undefined,
      errors: { balance: "/billing/meter: HTTP 401，Unauthorized" }, reloginTarget: "b".repeat(64) };
    const old = { ...person, id: "cn:old", reloginTarget: undefined };
    const healthy = { ...person, id: "cn:healthy", expires: clock + 60_000, health: { state: "normal" }, errors: { usage: "/usage: HTTP 401，Unauthorized" } };
    const network = { ...healthy, id: "cn:network", balance: undefined, errors: { balance: "fetch failed" }, renewalIssue: "network_failed" };
    const paused = { ...healthy, id: "cn:paused", paused: true, health: { state: "paused" }, errors: {} };
    view.accounts.push(enterprise, old, healthy, network, paused);
    await repaint(view); context.WBBoard.setMode("list"); context.WBBoard.goTab("board");
    const root = nodes.get("board");
    const boardRow = id => walk(root, node => node.className === "wb-acct" && node.children[1]?.id === `wb-detail-${id.replace(/[^\w-]/g, "_")}`);
    const boardOpen = id => walk(boardRow(id), node => node.className === "wb-account-detail-action wb-relogin-open");
    for (const account of [old, healthy, network, paused]) assert.equal(boardOpen(account.id), undefined);
    assert.ok(boardOpen(person.id), "the board shows re-login when credentials expire");
    const notice = walk(boardRow(enterprise.id), node => node.className === "wb-board-login-line");
    assert.match(textOf(notice), /登录可能已失效.*重新登录/);
    const rowToggle = walk(boardRow(enterprise.id), node => node.className === "wb-board-row-toggle");
    assert.equal(rowToggle.getAttribute("aria-expanded"), "false");
    boardOpen(enterprise.id).onclick();
    const menu = walk(boardRow(enterprise.id), node => node.className === "wb-relogin-choices");
    const assertChoices = menu => {
      assert.deepEqual(menu.children.map(option => option.textContent), ["通过 WorkBuddy 插件登录", "手动打开登录地址"]);
      assert.deepEqual(menu.children.map(option => option.children.map(child => child.textContent)), [["推荐"], []]);
    };
    assertChoices(menu);
    assert.equal(walk(boardRow(enterprise.id), node => node.className === "wb-board-row-toggle").getAttribute("aria-expanded"), "false");
    boardOpen(enterprise.id).onclick();
    walk(boardRow(enterprise.id), node => node.className === "wb-board-row-toggle").onclick();
    assert.equal(boardRow(enterprise.id).children[1].className, "wb-detail open", "clicking the row still expands account details");

    context.WBBoard.goTab("accounts");
    const row = id => walk(root, node => node.dataset?.account === id);
    const open = id => walk(row(id), node => node.className === "wb-account-detail-action wb-relogin-open");
    assert.equal(open(old.id), undefined, "old backend without a selector offers no re-login");
    assert.equal(open(healthy.id), undefined, "a healthy account with an unrelated read error offers no re-login");
    assert.equal(open(network.id), undefined, "a network failure does not imply a signed-out account");
    assert.equal(open(paused.id), undefined, "pausing tasks does not sign the account out");
    assert.ok(open(person.id), "expired credentials need re-login");
    assert.ok(open(enterprise.id), "a current balance 401 needs re-login even before the recorded expiration");
    open(enterprise.id).onclick();
    const accountMenu = walk(row(enterprise.id), node => node.className === "wb-relogin-choices");
    assertChoices(accountMenu);
    const choice = accountMenu.children[noOpen ? 1 : 0];
    assert.ok(choice); await choice.onclick();
    const payload = sandbox ? pageWrites.at(-1) : panelWrites.at(-1);
    assert.equal(payload.realm, "cn"); assert.equal(payload.account, enterprise.reloginTarget); assert.equal(payload.noOpen, noOpen);
    if (sandbox) assert.equal(payload.action, "relogin");
    const waiting = { status: "waiting", realm: "cn", account: enterprise.reloginTarget, accountName: enterprise.name, enterprise: true, noOpen, started: new Date(clock).toISOString(), url: "https://example.test/fixture" };
    const receipt = sandbox ? { request: { id: payload.id, action: "relogin", ok: true } } : {};
    await repaint({ ...view, signin: waiting, ...receipt });
    assert.equal(open(person.id).disabled, true); assert.equal(open(enterprise.id).disabled, true);
    assert.ok(textOf(root).includes("Same（企业账号）"));
    assert.ok(textOf(root).includes("https://example.test/fixture"));
    const failed = { ...waiting, status: "failed", url: undefined, finished: new Date(clock).toISOString(), message: "浏览器登录了其他账号" };
    await repaint({ ...view, signin: failed, ...receipt });
    assert.match(textOf(root), /重新登录未完成.*其他账号/);
    const failureBanner = () => walk(root, node => node.className === "wb-signin failed");
    const zero = { balance: 0, size: 0, packages: [] };
    const failureView = (changes, signin = failed, extra = {}) => ({ ...view, ...extra, signin,
      accounts: view.accounts.map(a => a.id === enterprise.id ? { ...a, ...changes } : a), ...receipt });
    for (const [label, changes, signin] of [
      ["HTTP 503", { errors: { balance: "/billing/meter: HTTP 503，Unavailable" } }, failed],
      ["transport failure", { errors: { balance: "fetch failed" } }, failed],
      ["missing balance", { errors: {} }, failed],
      ["balance with an error", { balance: zero, errors: { balance: "fetch failed" } }, { ...failed, recovered: true }],
      ["old healthy balance", { balance: zero, errors: {} }, failed],
      ["other read 401", { balance: zero, errors: { usage: "/usage: HTTP 401，Unauthorized" } }, { ...failed, recovered: true }],
      ["expired credentials", { balance: zero, errors: {}, expires: clock - 1 }, { ...failed, recovered: true }],
      ["pending verification", { balance: zero, errors: {}, loginSync: "unverified" }, { ...failed, recovered: true }]
    ]) {
      await repaint(failureView(changes, signin, { at: clock + 1 }));
      assert.ok(failureBanner(), `a failed sign-in stays visible on ${label} (${sandbox ? "Magpie" : "local"})`);
    }
    await repaint(failureView({ balance: zero, errors: {} }, { ...failed, recovered: true }));
    assert.equal(failureBanner(), undefined, "verified zero credits are a valid recovery");
    await repaint({ ...view, signin: failed, ...receipt });
    const failedBanner = failureBanner();
    const closeSignin = walk(failedBanner, node => node.className === "wb-signin-close");
    assert.equal(closeSignin.getAttribute("aria-label"), "关闭登录提示");
    closeSignin.onclick();
    assert.equal(walk(root, node => node.className === "wb-signin failed"), undefined, "a failed sign-in banner can be dismissed");
    assert.equal(open(enterprise.id).disabled, false);
    await repaint(failureView({ errors: { balance: "fetch failed" } }, failed, { at: clock + 2 }));
    assert.equal(failureBanner(), undefined, "dismissal survives another snapshot of the same attempt");
    const repeated = { ...failed, started: new Date(clock + 1).toISOString(), finished: new Date(clock + 2).toISOString() };
    await repaint(failureView({ balance: zero, errors: {} }, repeated));
    assert.ok(failureBanner(), "a new failed attempt is not hidden by the previous dismissal or stale balance");
    const recovered = { ...view, signin: { ...failed, finished: new Date(clock + 1).toISOString(), recovered: true }, accounts: view.accounts.map(a => a.id === enterprise.id ? { ...a, errors: {}, balance: { balance: 12, size: 25, packages: [] } } : a), ...receipt };
    await repaint(recovered);
    assert.equal(walk(root, node => node.className === "wb-signin failed"), undefined, "a failed banner disappears after the account recovers outside Plus");
    const done = { ...waiting, status: "done", url: undefined, finished: new Date(clock).toISOString() };
    for (const sync of ["checking", "unverified"]) {
      await repaint({ ...view, signin: { ...done, sync }, accounts: view.accounts.map(a => a.id === enterprise.id ? { ...a, loginSync: sync } : a), ...receipt });
      assert.equal(open(enterprise.id).disabled, true, "saved credentials with a stale snapshot cannot start another login");
      assert.equal(open(person.id).disabled, false, "verification only locks the selected account");
      assert.match(textOf(row(enterprise.id)), /正在同步|待核验/);
      context.WBBoard.goTab("board");
      assert.equal(boardOpen(enterprise.id).disabled, true);
      context.WBBoard.goTab("accounts");
    }
    await repaint({ ...view, signin: { ...done, sync: "rejected" }, ...receipt });
    assert.equal(open(enterprise.id).disabled, false, "a fresh 401 allows retry");
    await repaint({ ...view, signin: { ...done, sync: "verified" }, accounts: view.accounts.map(a => a.id === enterprise.id ? { ...a, errors: {}, balance: { balance: 12, size: 25, packages: [] } } : a), ...receipt });
    assert.match(textOf(root), /登录状态已恢复，看板已更新/);
    assert.equal(open(enterprise.id), undefined, "recovery removes the re-login control on the next snapshot");
    context.WBBoard.goTab("board");
    assert.equal(boardOpen(enterprise.id), undefined, "recovery also removes the board action");
  }
  assert.equal(pageWrites.length, 1);
  assert.equal(panelWrites.length, 1);
});

test("shared usage panel identifies retained legacy gains but never presents them as current totals", () => {
  const context = vm.createContext({ document: { addEventListener() {}, createElement(tag) {
    return { tag, children: [], dataset: {}, addEventListener() {}, style: { setProperty() {} }, attrs: {}, textContent: "",
      append(...nodes) { this.children.push(...nodes); }, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; } };
  } } });
  vm.runInContext(readFileSync(new URL("../page/usage.js", import.meta.url), "utf8"), context);
  const one = { id: "cn:one", realm: "cn", name: "Fixture one" };
  const two = { id: "cn:two", realm: "cn", name: "Fixture two" };
  const d = "2026-12-15", now = Date.parse(d + "T01:00:00Z");
  const view = { usageHistory: {
    [one.id]: { days: { [d]: { credit: 3, legacyGained: 15500, count: 1 } } },
    [two.id]: { days: { [d]: { credit: 4, gained: 500, count: 1 } } }
  } };
  const all = node => [node, ...(node?.children || []).flatMap(all)];
  const root = context.WBUsage.render([one, two], view, now);
  const kpis = all(root)
    .filter(n => n?.className?.split(" ").includes("ua-kpi"));
  const text = node => all(node).map(n => typeof n === "string" ? n : n?.textContent || "").join(" ").replace(/\s+/g, " ");
  assert.match(text(kpis[1]), /已核实入账.*\+500.*1 条入账待核实/);
  assert.doesNotMatch(text(kpis[1]), /15,?500|16,?000/);
  const audit = node => all(node).find(n => n.className === "ua-audit");
  const detail = audit(root);
  assert.equal(detail.open, false);
  assert.match(text(detail.children[0]), /历史入账核对.*1 条待核实/);
  assert.equal(detail.children.length, 1, "build long histories only on demand");
  detail.open = true;
  detail.ontoggle();
  assert.match(text(detail), /Fixture one.*15,500.*待核实 · 明细不足/);
  assert.doesNotMatch(text(detail), /Fixture two/);
  view.usageHistory[two.id].days[d].gainReview = { original: 15500, status: "points" };
  const changed = audit(context.WBUsage.render([one, two], view, now));
  assert.equal(changed.open, true);
  assert.match(text(changed), /1 条已核实.*1 条待核实.*已剔除 15,000 资源点/);
  changed.open = false;
  changed.ontoggle();
  const pending = context.WBUsage.render([one], view, now);
  assert.equal(audit(pending).open, false);
  assert.match(text(pending), /已核实入账.*—.*1 条入账待核实/);
  assert.doesNotMatch(text(pending), /已核实入账 0 积分/);
  assert.ok(!audit(context.WBUsage.render([{ ...one, enterprise: true }], view, now)));
  assert.match(text(kpis[2]), /净变化.*—/);
});
