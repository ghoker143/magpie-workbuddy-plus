import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { accounts, calendar, checkins, initialize, intlSchedules, loadState, MagpieAccountSwitchError, magpieDir, magpieTimezone, maskProxy, plan, proxyFor, publicAccount, publicConfig, readJSON, settle, validateConfig, version, workbuddyRenewalIssues, writeJSON } from "./storage.mjs";
import { WorkBuddyClient } from "./client.mjs";
import { actions, perform } from "./engine.mjs";
import { checkin, collect, usageSince, usageWindow, writePage } from "./board.mjs";
import { billingTimezone, dayRange, missingWindows, UsageHistory } from "./usage-history.mjs";
import { ledger } from "./history.mjs";
import { routingRefusals } from "./limits.mjs";
import { chinaModels, enterpriseModels, intlModels } from "./models.mjs";
import { dropped } from "./network.mjs";
import { syncChoices, syncView } from "./sync/view.mjs";

class PageRejection extends Error {} // Validation before a job is created, never an execution error.

// Magpie settles both providers by Beijing day, independently of task schedules.
const checkinTimezone = "Asia/Shanghai";
const NETWORK_FAILURES = 3, NETWORK_PAUSE_MS = 10 * 60_000;
const HISTORY_MAX_AGE = 15 * 60_000, MODELS_MAX_AGE = 30 * 60_000;
const PAGE_REQUEST_MAX_AGE = 10 * 60_000;
// A clock-zone change can expose the same wall-clock slot under a new local
// date. Keep the same slot from running twice in one short daily cycle, while
// leaving the 23-hour spring-forward day eligible for its next occurrence.
const SLOT_DEDUP_WINDOW = 22 * 60 * 60_000;
const CAMPAIGN_CLOSED_MAX_AGE = 10 * 60_000;
const repositoryURL = "https://github.com/sabercomo/magpie-workbuddy-plus";

export function repositoryCommand(platform = process.platform) {
  if (platform === "darwin") return ["/usr/bin/open", repositoryURL];
  if (platform === "win32") return ["rundll32.exe", "url.dll,FileProtocolHandler", repositoryURL];
  return ["xdg-open", repositoryURL];
}

const actionNames = { all: "全部任务", activity: "连登活跃", tasks: "成长任务", sweep: "补领奖励", task: "单项任务", travel: "猫猫旅行", buddy: "Buddy 盲盒", compensation: "官方补偿", bonus: "连登福利", night: "夜猫子", web: "网页会话", inspect: "状态查询" };
const logChannel = action => action === "web" ? "chat" : action === "inspect" ? "system" : "task";
const visibleJob = job => !(job.actions?.length === 1 && job.actions[0] === "keepalive");
const retryable = status => ["failed", "partial", "deferred", "interrupted"].includes(status);

function networkRoute(config, realm) {
  let proxy = proxyFor(config, realm);
  if (!proxy) return realm === "intl" ? "direct:intl" : "direct:cn";
  // Equivalent URLs share the route, but the key must never expose proxy credentials.
  try { proxy = new URL(proxy).href; } catch {}
  return `proxy:${createHash("sha256").update(proxy).digest("hex")}`;
}

// Stable, token-free selector: Plus display IDs may change when a personal
// account and an enterprise account share a UID. Never resolve by name.
const reloginTarget = (config, a) => createHash("sha256").update(JSON.stringify([config.magpieDir, a.realm, a.key, a.auth.uid, a.auth.enterpriseId || ""])).digest("hex");
const loginGeneration = a => createHash("sha256").update(JSON.stringify([a.auth.access, a.auth.refresh, a.auth.expires, a.auth.refreshExpiresAt])).digest("hex");
export function magpieDataDir(bin, query = spawnSync) {
  const result = query(bin, ["data", "where"], { encoding: "utf8", timeout: 3000, windowsHide: true, maxBuffer: 65536 });
  return result.status === 0 ? /^files: (.+)\r?$/m.exec(result.stdout || "")?.[1].trim() : undefined;
}

const boardSource = (config, a) => [config.magpieDir, a.id, a.key, a.auth.enterpriseId, a.auth.domain];
const usageScope = (config, a) => JSON.stringify(boardSource(config, a));
function recentUsage(first, other, oldestDay) {
  const rows = new Map([...other, ...first].map(r => [r.rid, r]));
  return [...rows.values()].filter(r => r.when.slice(0, 10) >= oldestDay).sort((a, b) => b.at - a.at).slice(0, 50);
}
function usageView(sample) {
  if (!sample.summary) return;
  return { ...sample.summary, recent: sample.recent.map(({ rid, when, ...row }) => row), ...(sample.synced ? { synced: new Date(sample.synced).toISOString() } : {}) };
}

// A LaunchAgent's PATH is only the system's, so the usual install places
// (Magpie's own ~/.local/bin link, Homebrew, the app) are looked in too. On
// Windows the command is magpie.com (the console build beside magpie.exe),
// which the installer puts in %LOCALAPPDATA%\Programs\Magpie or its registered InstallLocation.
export function magpieBin(env = process.env, platform = process.platform, query = spawnSync) {
  const win = platform === "win32";
  const names = win ? ["magpie.com", "magpie.exe"] : ["magpie"];
  const dirs = (env.PATH || "").split(win ? ";" : delimiter).filter(Boolean);
  if (win) {
    const data = env.WORKBUDDY_PLUS_HOST_CONFIG;
    if (data && basename(data).toLowerCase() === "data") {
      // A portable copy keeps its data beside the downloaded executable.
      dirs.unshift(dirname(data));
      names.push("magpie-windows-amd64.exe", "magpie-windows-arm64.exe", "magpie-cli-windows-amd64.exe", "magpie-cli-windows-arm64.exe");
    }
    if (env.LOCALAPPDATA) dirs.push(join(env.LOCALAPPDATA, "Programs", "Magpie"));
  } else dirs.push(join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/Applications/magpie.app/Contents/MacOS");
  const places = [env.WORKBUDDY_PLUS_MAGPIE_BIN, ...dirs.flatMap(d => names.map(name => join(d, name))), ...(platform === "linux" ? ["/magpie"] : [])];
  const found = places.find(f => f && existsSync(f));
  if (found || !win) return found || "";
  const { stdout } = query("reg.exe", ["query", "HKCU\\Software\\magpie", "/v", "InstallLocation"], { encoding: "utf8", windowsHide: true });
  const installed = /^\s*InstallLocation[ \t]+REG_SZ[ \t]+([^\r\n]+)/im.exec(stdout || "")?.[1].trim();
  return installed && names.map(name => join(installed, name)).find(f => existsSync(f)) || "";
}

// Magpie's routing trace records the official plugin's quota refusals. Read
// today's and yesterday's traces so a model it was refused for shows here too;
// a later success from the same account clears that model.
const routingTraceCache = new Map();

export function routingLimits(config, list, now = Date.now(), read = readFileSync) {
  const byWho = new Map(list.map(a => [`${a.realm === "intl" ? "workbuddy-ai" : "workbuddy"}@${a.name.toLowerCase()}`, a.id]));
  const dir = join(config.magpieDir, "routing");
  let names;
  try { names = readdirSync(dir); } catch { return {}; }
  const days = [calendar(new Date(now - 86400_000), config.timezone).day, calendar(new Date(now), config.timezone).day];
  const events = [], active = new Set();
  for (const name of names) {
    if (!days.some(d => name.startsWith(d) && /^(?:\.\d+)?\.jsonl(?:\.gz)?$/.test(name.slice(d.length)))) continue;
    const file = join(dir, name);
    active.add(file);
    try {
      const info = statSync(file, { bigint: true });
      const signature = `${info.ino}\0${info.size}\0${info.mtimeNs}\0${info.ctimeNs}`;
      let parsed = routingTraceCache.get(file);
      if (parsed?.signature !== signature) {
        const body = read(file);
        const text = name.endsWith(".gz") ? gunzipSync(body).toString("utf8") : body.toString("utf8");
        const refusals = [];
        for (const line of text.split("\n")) {
          if (!line.includes('"tries"')) continue;
          try {
            const event = JSON.parse(line);
            if (!Array.isArray(event?.tries)) continue;
            const found = routingRefusals(event);
            if (found.length) refusals.push({ time: Date.parse(event.time) || 0, found });
          } catch {}
        }
        parsed = { signature, refusals };
        if (routingTraceCache.size >= 64) routingTraceCache.clear();
        routingTraceCache.set(file, parsed);
      }
      events.push(...parsed.refusals);
    } catch { routingTraceCache.delete(file); }
  }
  for (const file of routingTraceCache.keys()) {
    if (dirname(file) === dir && !active.has(file)) routingTraceCache.delete(file);
  }
  events.sort((a, b) => a.time - b.time);
  const found = {};
  for (const event of events) for (const r of event.found) {
    const id = byWho.get(`${r.provider}@${r.account.toLowerCase()}`);
    if (!id) continue;
    const mine = found[id] ||= {};
    if (r.ok) { mine[r.model] = { clear: true, at: r.at || 0 }; continue; }
    if (r.until > now) mine[r.model] = { checked: r.at || now, resets: r.until };
  }
  return found;
}

// A slot runs at a moment within ±spread minutes of its set time, different
// each day and on each install, so installs don't all reach WorkBuddy at
// 09:00 on the dot. The night task keeps to its 23:00–08:00 window.
export function shifted(day, kind, at, spread, salt) {
  if (!(spread > 0)) return at;
  const [h, m] = at.split(":").map(Number), n = parseInt(createHash("sha256").update(`${salt}:${day}:${kind}:${at}`).digest("hex").slice(0, 8), 16);
  let minutes = h * 60 + m + (n % (2 * spread + 1)) - spread;
  const [low, high] = kind === "night" ? (at >= "23:00" ? [23 * 60, 1439] : [0, 8 * 60 - 1]) : [0, 1439];
  minutes = Math.min(high, Math.max(low, minutes));
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

// A job mixes account/action results, and a growth-task round can itself mix
// completed tasks with failures. Keep both levels in the row's status and counts.
const intentionalSkip = result => result.skipped && result.skipReason !== "switch-unreadable";

export function jobOutcome(results, aborted = false) {
  const counts = { succeeded: 0, failed: 0, limited: 0, total: 0 };
  for (const result of results) {
    if (intentionalSkip(result)) { counts.skipped = (counts.skipped || 0) + 1; counts.total++; continue; }
    const add = result.counts || {
      succeeded: result.ok ? 1 : 0,
      failed: result.ok ? 0 : 1,
      limited: result.ok ? 0 : Number(!!result.limited),
      total: 1
    };
    for (const key of Object.keys(counts)) counts[key] += Number(add[key]) || 0;
  }
  const status = aborted ? "cancelled"
    : !counts.failed ? (counts.skipped && !counts.succeeded ? "skipped" : "succeeded")
    : counts.succeeded ? "partial"
    : counts.limited === counts.failed ? "deferred"
    : "failed";
  return { status, counts };
}

export class Runner {
  // pace: the wait between accounts in a scheduled run, 5–45 s.
  constructor(dir, clientOptions = {}, { pageFile, panel = "", hostConfig = process.env.WORKBUDDY_PLUS_HOST_CONFIG, spawner = spawn, magpie = magpieBin, magpieData = magpieDataDir, pace = () => 5000 + Math.random() * 40_000 } = {}) {
    this.pace = pace;
    this.panel = panel;
    initialize(dir);
    this.spawner = spawner;
    this.magpie = magpie;
    this.magpieData = magpieData;
    this.signin = null;
    this.signinRun = null;
    // A saved login is not a verified login until a current-generation read completes.
    this.reloginChecks = new Map();
    this.failedReloginRead = null;
    this.dir = dir;
    this.clientOptions = clientOptions;
    this.hostConfig = hostConfig;
    this.pageFile = pageFile;
    this.repoRequests = new Map();
    this.board = { at: 0, accounts: [] };
    this.boardStale = true;
    this.usageSamples = new Map();
    this.usageHistory = new UsageHistory(dir);
    this.modelSnapshot = null;
    this.state = loadState(dir);
    delete this.state.network; // The old global pause has no attributable route.
    delete this.state.usage; // Restart seeds deductions from fresh reads, not an old login slot.
    this.state.pageReceipts ??= this.state.pageRequest ? [this.state.pageRequest] : [];
    this.controllers = new Map();
    this.active = 0;
    this.waiters = [];
    this.taskCache = new Map();
    this.campaignClosures = new Map();
    for (const job of this.state.jobs) if (["running", "queued"].includes(job.status)) {
      job.status = "interrupted";
      job.finished = new Date().toISOString();
      for (const row of job.queue || []) if (["queued", "running"].includes(row.status)) row.status = "interrupted";
      job.logs.push({ at: job.finished, message: "服务重启中断了执行；定时任务会在重试窗口补跑" });
    }
    const jobs = new Map(this.state.jobs.map(job => [job.id, job]));
    for (const slot of Object.values(this.state.slots)) {
      if (!slot) continue;
      const job = jobs.get(slot.job);
      if (job) { slot.status = job.status; slot.finished = job.finished; }
    }
    this.save();
  }
  config({ resolveZone = true } = {}) {
    const config = readJSON(join(this.dir, "config.json"));
    if (this.hostConfig && !process.env.WORKBUDDY_PLUS_MAGPIE_DIR && config.magpieDir === magpieDir) config.magpieDir = this.hostConfig;
    if (resolveZone && config.timezone === "magpie") config.timezone = magpieTimezone(config.magpieDir);
    return settle(config);
  }
  updateConfig(changes) {
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) throw new Error("设置应为对象");
    const file = join(this.dir, "config.json"), current = settle(readJSON(file));
    const config = validateConfig({ ...current, ...changes }, current);
    writeJSON(file, config);
    this.wake();
    return publicConfig(config);
  }
  // Minutes a slot may move either way; settings from before it have 10.
  spread(config = this.config()) { return Number.isInteger(config.spread) ? config.spread : 10; }
  // The install's own seed for its slot moments, kept with its state.
  salt() { if (!this.state.salt) { this.state.salt = randomUUID(); this.save(); } return this.state.salt; }
  recentSlot(kind, at, now) {
    let found;
    const suffix = `:${kind}:${at}`;
    for (const [key, record] of Object.entries(this.state.slots)) {
      if (!key.endsWith(suffix) || !record) continue;
      const job = this.state.jobs.find(item => item.id === record.job);
      const when = Date.parse(record.finished || job?.finished || job?.created || "");
      if (!Number.isFinite(when) || now - when < 0 || now - when > SLOT_DEDUP_WINDOW) continue;
      if (!found || when > found.when) found = { key, record, when };
    }
    return found;
  }
  save() { writeJSON(join(this.dir, "state.json"), this.state); }
  list(config = this.config()) { return accounts(config, this.dir); }
  status() {
    const config = this.config({ resolveZone: false });
    return { version, magpieTimezone: magpieTimezone(config.magpieDir), config: publicConfig(config), syncPaused: syncView(config.magpieDir)?.paused === true, intlSchedules: intlSchedules(config), intlModels: (this.board.models?.intl?.models || []).map(({ id, name, rate, promo, tier }) => ({ id, name, rate, promo, tier })), accounts: this.list(config).map(a => ({ ...publicAccount(a), reloginTarget: reloginTarget(config, a) })), jobs: this.state.jobs.filter(visibleJob), daily: this.state.daily, slots: this.state.slots };
  }
  // Do not swap the service out while a job or official sign-in is in flight.
  working() { return !!this.signinRun || !!this.usageBackfill || this.controllers.size > 0 || this.state.jobs.some(j => ["running", "queued"].includes(j.status)); }
  recoveryDay(day, timezone) {
    return this.state.recoveredAt > 0 && day === calendar(new Date(this.state.recoveredAt), timezone).day;
  }
  observeCampaign(account, code, closed) {
    let activities = this.campaignClosures.get(account);
    if (closed) {
      if (!activities) this.campaignClosures.set(account, activities = new Map());
      activities.set(code, Date.now() + CAMPAIGN_CLOSED_MAX_AGE);
    } else if (activities) {
      activities.delete(code);
      if (!activities.size) this.campaignClosures.delete(account);
    }
  }
  networkPause(config, realm, now = Date.now()) {
    const state = this.state.networkByRoute?.[networkRoute(config, realm)];
    return state?.pausedUntil > now ? state : null;
  }
  networkNotice(config, now) {
    const groups = new Map();
    for (const [realm, label] of [["cn", "国内版"], ["intl", "国际版"]]) {
      const pause = this.networkPause(config, realm, now);
      if (pause) groups.set(pause, [...(groups.get(pause) || []), label]);
    }
    if (!groups.size) return null;
    const latest = [...groups.keys()].reduce((a, b) => a.pausedUntil >= b.pausedUntil ? a : b);
    const message = [...groups].map(([pause, labels]) => {
      const time = groups.size > 1 ? `暂停至 ${calendar(new Date(pause.pausedUntil), config.timezone).time}；` : "";
      return `${labels.join("、")}：${time}${pause.last?.message || "手动执行仍可用"}`;
    }).join("；");
    return { until: latest.pausedUntil, at: latest.last?.at, message };
  }
  // Magpie can change switches or claim rewards between board refreshes.
  boardView() {
    const config = this.config({ resolveZone: false }), preference = config.timezone;
    const hostZone = magpieTimezone(config.magpieDir);
    if (preference === "magpie") config.timezone = hostZone;
    const found = checkins(config), at = new Date(), now = +at, { day } = calendar(at, config.timezone);
    const checkinDay = calendar(at, checkinTimezone).day;
    let usageHistory = {}, logins = [], loginsKnown = false;
    try {
      logins = this.list(config); loginsKnown = true;
      usageHistory = this.usageHistory.public(config, logins.filter(a => !a.magpieOff));
    } catch {}
    const renewals = workbuddyRenewalIssues(config, logins);
    const sync = syncView(config.magpieDir, now), syncPaused = sync?.paused === true;
    const schedulePaused = syncPaused || this.recoveryDay(day, config.timezone);
    const today = this.today(config, at, syncPaused);
    if (sync?.target) {
      try { sync.choices = syncChoices(readJSON(join(config.magpieDir, "plugin-auth.json")), sync.target); } catch { sync.choices = []; }
    }
    const onDay = value => value && calendar(new Date(value), config.timezone).day === day;
    const jobs = [], prizeReminders = [], pastPrizeJobs = [];
    const magpieOff = new Set(logins.filter(a => a.magpieOff).map(a => a.id));
    const rows = this.board.accounts.filter(a => !magpieOff.has(a.id));
    const personal = new Set(rows.filter(a => !a.enterprise).map(a => a.id));
    // Only expose the recovery decision, never the credential generation.
    const evidence = this.failedReloginRead;
    const recovered = evidence && evidence.signin === this.signin && logins.some(login =>
      !login.magpieOff && reloginTarget(config, login) === this.signin.account && loginGeneration(login) === evidence.generation);
    const signin = recovered ? { ...this.signin, recovered: true } : this.signin;
    for (const job of this.state.jobs) {
      if (!visibleJob(job)) continue;
      const isToday = onDay(job.created) || onDay(job.started) || onDay(job.finished);
      const prior = prizeReminders.length;
      for (const entry of job.logs) {
        if ((entry.action !== "bonus" && entry.action !== "all") || !personal.has(entry.account)) continue;
        // Match the persisted v0.7.8 draw log so existing wins still surface.
        const win = entry.message.match(/^成长抽奖 \d+\/\d+：(.+)（实物奖，请到成长中心填写收件信息）$/s);
        if (win) prizeReminders.push({ job: job.id, account: entry.account, at: entry.at, prize: win[1] });
      }
      if (!isToday && prior === prizeReminders.length) continue;
      const outcome = job.results?.length ? jobOutcome(job.results, job.status === "cancelled") : { status: job.status, counts: job.counts };
      (isToday ? jobs : pastPrizeJobs).push({ id: job.id, actions: job.actions, ...(job.task ? { task: job.task } : {}), status: ["queued", "running", "interrupted"].includes(job.status) ? job.status : outcome.status, accounts: job.accounts, queue: job.queue, retries: job.retries, retryOf: job.retryOf, attempt: job.attempt, counts: outcome.counts, trigger: job.trigger, created: job.created, started: job.started, finished: job.finished, logs: job.logs });
    }
    return {
      version, magpieTimezone: hostZone, generated: at.toISOString(), panel: this.panel, at: this.board.at, refreshing: !!this.boarding, enabled: config.enabled && !schedulePaused, intlEnabled: config.intlEnabled && !schedulePaused, schedules: config.schedules, intlSchedules: intlSchedules(config), sync,
      // What Magpie's page shows in its settings, for installs whose local panel can't be reached (Docker).
      settings: { navOrder: config.navOrder, timezone: preference, spread: this.spread(config), proxy: maskProxy(config.proxy), intlProxy: maskProxy(config.intlProxy || ""), intlWebModel: config.intlWebModel || "auto", intlWeb: config.intlWeb !== false, campaignApp: config.campaignApp === true, skillShare: config.skillShare, buddyAuto: config.buddyAuto === true, concurrency: config.concurrency, tasksCacheTtl: config.tasksCacheTtl, progressCacheHours: config.progressCacheHours },
      usageHistory, usageBackfill: this.usageBackfillState ?? (this.usageHistory.readOnly ? { storage: true } : null),
      accounts: rows.map(({ key, reloginTarget: selected, ...a }) => {
        const row = this.withLedger(a, key, found, checkinDay, now);
        const live = selected && logins.find(login => login.id === a.id && login.key === key && reloginTarget(config, login) === selected);
        const loginSync = (live || !loginsKnown) && this.reloginChecks.get(selected);
        // A successful portal read can still list tasks whose writes were refused as closed.
        const closed = this.campaignClosures.get(a.id);
        const restricted = this.state.restricted?.[a.id], webPaused = this.state.webPaused?.[a.id];
        return {
          ...row,
          ...(live ? { reloginTarget: reloginTarget(config, live) } : {}),
          ...(loginSync ? { loginSync, expires: live?.auth.expires ?? a.expires } : {}),
          ...(closed && row.campaigns ? { campaigns: row.campaigns.filter(c => !(closed.get(c.code) > now)) } : {}),
          enabled: !config.disabledAccounts.includes(a.id),
          health: this.accountHealth(loginSync && live ? { ...a, expires: live.auth.expires } : a, config, day, today, now),
          ...(renewals.has(a.id) ? { renewalIssue: renewals.get(a.id) } : {}),
          paused: (config.pausedAccounts || []).includes(a.id),
          ...(restricted?.day === day ? { restricted: { at: restricted.at, message: restricted.message } } : {}),
          ...(webPaused?.day === day ? { webPaused: { at: webPaused.at, message: webPaused.message } } : {})
        };
      }), models: this.board.models || null,
      intl: { enabled: config.intlEnabled && !schedulePaused, web: config.intlWeb !== false, accounts: rows.filter(a => a.realm === "intl").length }, request: this.state.pageRequest || null, pageReceipts: this.state.pageReceipts, today, signin,
      networkPaused: this.networkNotice(config, now),
      jobs, prizeReminders, pastPrizeJobs
    };
  }
  accountHealth(account, config, day, today = this.today(config), now = Date.now()) {
    const rounds = this.state.jobs.filter(job => job.results?.some(r => r.account === account.id)).map(job => ({ job, results: job.results.filter(r => r.account === account.id) }));
    const successful = rounds.find(r => r.results.some(result => result.ok));
    let failures = 0;
    for (const round of rounds) { if (round.results.every(r => r.ok)) break; failures++; }
    const latest = rounds[0], limited = latest?.results.some(r => r.limited), limits = this.state.limits?.[account.id] || {};
    const expires = account.expires;
    const state = config.disabledAccounts.includes(account.id) ? "disabled" : config.pausedAccounts.includes(account.id) ? "paused"
      : expires && expires <= now ? "expired" : this.state.restricted?.[account.id]?.day === day ? "restricted"
      : limited ? "limited" : Object.values(limits).some(l => l.resets > now) ? "quota" : failures >= 3 ? "failed" : failures ? "attention" : "normal";
    const active = this.state.jobs.flatMap(j => j.queue || []).find(r => r.account === account.id && r.status === "running");
    const next = today.slots.find(s => s.kind.startsWith("intl-") === (account.realm === "intl") && s.status === "upcoming" && !s.paused);
    const pause = this.networkPause(config, account.realm, now);
    return { state, failures, lastSuccess: successful?.results.find(r => r.ok)?.at || successful?.job.finished || successful?.job.started || null, cooldownUntil: Math.max(active?.retryAt || 0, pause?.pausedUntil || 0), next: !account.enterprise && !["disabled", "paused", "restricted"].includes(state) && next ? next.runAt : null };
  }
  // Magpie may load the plugin from a folder other than the one this service
  // runs from (a GitHub install beside the LaunchAgent copy); its page reads
  // only its own folder, so the snapshot goes there too.
  addPageTarget(file) {
    const dir = typeof file === "string" && isAbsolute(file) && basename(file) === "data.js" ? dirname(file) : "";
    let name = "";
    try { name = readJSON(join(dir, "..", "package.json")).name; } catch {}
    if (!dir || basename(dir) !== "page" || name !== "magpie-workbuddy-plus" || !["index.html", "board.js"].every(f => existsSync(join(dir, f)))) throw new Error("不是 WorkBuddy Plus 的页面目录");
    if (file !== this.pageFile) this.state.pageTargets = [file, ...(this.state.pageTargets || []).filter(f => f !== file)].slice(0, 4);
    this.save();
    if (!this.publish().includes(file)) throw new Error("当前页面快照写入失败");
    return { targets: [this.pageFile, ...(this.state.pageTargets || [])].filter(Boolean) };
  }
  // Both entry points delegate all authentication and saving to Magpie.
  // A distinct relogin action prevents old backends silently adding accounts.
  relogin(realm, account, noOpen = true) {
    if (!["cn", "intl"].includes(realm)) throw new PageRejection("未知的登录版本");
    if (typeof account !== "string" || !/^[a-f0-9]{64}$/.test(account)) throw new PageRejection("请选择有效的重登账号");
    return this.login(realm, { account, noOpen });
  }
  setReloginCheck(account, state) {
    if (state === "checking" || state === "unverified") this.reloginChecks.set(account, state);
    else this.reloginChecks.delete(account);
    if (this.signin?.status === "done" && this.signin.account === account) this.signin = { ...this.signin, sync: state };
  }
  login(realm = "cn", { account, noOpen = account !== undefined } = {}) {
    if (!["cn", "intl"].includes(realm)) throw new PageRejection("未知的登录版本");
    if (typeof noOpen !== "boolean") throw new PageRejection("无效的浏览器选择");
    if (this.signinRun) {
      const active = this.signinRun;
      if (active.realm === realm && active.account === account && active.noOpen === noOpen) return this.signin;
      throw new PageRejection("已有其他登录正在进行，请先完成它");
    }
    const bin = this.magpie();
    if (!bin) throw new PageRejection("找不到 magpie 命令，请在 Magpie 的供应商页登录 WorkBuddy");
    const provider = realm === "intl" ? "workbuddy-ai" : "workbuddy";
    let target, before;
    if (account !== undefined) {
      const config = this.config();
      try { target = this.list(config).find(a => a.realm === realm && reloginTarget(config, a) === account); }
      catch { throw new PageRejection("无法读取 Magpie 账号列表，请在供应商页检查"); }
      if (!target || target.magpieOff) throw new PageRejection("账号不存在、已被 Magpie 停用或版本不匹配，请刷新账号列表");
      if (this.reloginChecks.has(account)) throw new PageRejection("新登录凭据已保存，请先刷新看板核验登录状态，或到 Magpie 供应商页检查");
      // The same slot name can exist in a second profile. Check the CLI's
      // actual directory before invoking a login, including portable installs.
      try {
        if (realpathSync(this.magpieData(bin)) !== realpathSync(config.magpieDir)) throw new Error();
      } catch { throw new PageRejection("无法确认 Magpie 登录目录，请更新 Magpie 或在供应商页重登"); }
      before = loginGeneration(target);
    }
    const run = { realm, account, noOpen };
    const details = target ? { account, accountName: target.name, enterprise: target.enterprise, noOpen } : {};
    const started = new Date().toISOString();
    const output = { stdout: "", stderr: "" };
    let confirmed = false;
    const args = ["plugin", "login", provider, "1"];
    if (target) args.push("--account", target.key);
    if (noOpen) args.push("--no-open");
    const child = this.spawner(bin, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.signinRun = run;
    let fault;
    // Pipe chunks are not lines. Keep unfinished lines separately from the
    // diagnostic tail, and never publish a URL before its line is complete.
    const pending = { stdout: "", stderr: "" }, discarding = { stdout: false, stderr: false };
    const maxLine = 64 * 1024;
    for (const stream of ["stdout", "stderr"]) {
      child[stream]?.setEncoding?.("utf8");
      child[stream]?.on("data", data => {
        if (this.signinRun !== run || this.signin?.status !== "waiting") return;
        output[stream] = (output[stream] + data).replace(/\x1b\[[0-9;]*m/g, "").slice(-4000);
        if (stream === "stdout" && !confirmed && /^Sign in anyway\? \[y\/N\] *$/m.test(output.stdout)) {
          confirmed = true;
          child.stdin.end("y\n");
        }
        if (this.signin.url) return;
        const lines = (pending[stream] + data).split("\n");
        pending[stream] = lines.pop();
        // An oversized unterminated line is discarded in its entirety, not
        // treated as a fresh URL when more of that line arrives.
        if (discarding[stream] && lines.length) {
          lines.shift();
          discarding[stream] = false;
        }
        if (pending[stream].length > maxLine) {
          pending[stream] = "";
          discarding[stream] = true;
        }
        for (const line of lines) {
          if (line.length > maxLine) continue;
          const url = line.replace(/\x1b\[[0-9;]*m/g, "").match(/https:\/\/\S+/)?.[0];
          if (url) { this.signin.url = url; this.publish(); break; }
        }
      });
    }
    child.on("error", e => { fault ||= e.message; });
    child.stdin?.on("error", e => { if (e.code !== "EPIPE") fault ||= e.message; });
    child.once("close", code => {
      if (this.signinRun !== run) return;
      const text = output.stdout + "\n" + output.stderr;
      let ok = code === 0 && !fault;
      let message = ok ? "" : fault || text.trim().split("\n").filter(Boolean).at(-1) || `magpie 退出码 ${code}`;
      if (target) {
        // An upstream error can mean another account was actually renewed.
        // Never report the selected account as recovered from that exit.
        if (!ok) message = /the sign-in went to/i.test(text)
          ? "浏览器登录了其他账号，目标账号未确认恢复。请在无痕窗口打开新的登录地址。"
          : "Magpie 重登未完成，请检查官方供应商页（需支持 --account 和 --no-open）。";
        else {
          // Some accounts share a display name. A zero exit alone cannot
          // establish that the intended enterprise/personal slot changed.
          try {
            const config = this.config();
            const latest = this.list(config).find(a => reloginTarget(config, a) === account);
            if (!latest || loginGeneration(latest) === before) throw new Error();
          } catch { ok = false; message = "Magpie 已结束登录，但目标账号的新凭据尚未确认，请核对官方供应商页。"; }
        }
      }
      this.signinRun = null;
      this.signin = { status: ok ? "done" : "failed", realm, started, ...details, finished: new Date().toISOString(), ...(message ? { message } : {}) };
      if (ok && target) this.setReloginCheck(account, "checking");
      if (ok || target) {
        // The previous board round may have captured the old credentials.
        // Refresh after it, even on targeted failure, without enabling jobs.
        const refresh = () => {
          this.boardStale = true; this.modelSnapshot = null;
          try { return Promise.resolve(this.refreshBoard()); } catch (e) { return Promise.reject(e); }
        };
        const reading = this.boarding;
        (reading ? Promise.resolve(reading).then(refresh, refresh) : refresh()).catch(e => {
          if (ok && target && this.reloginChecks.get(account) === "checking") {
            this.setReloginCheck(account, "unverified"); this.publish();
          }
          console.error(e);
        });
      }
      this.publish();
    });
    this.failedReloginRead = null;
    this.signin = { status: "waiting", realm, started, ...details };
    this.publish();
    return this.signin;
  }

  // Today's slots in time order, each with the job tick() gave it, if any,
  // and runAt, the moment it runs today.
  today(config = this.config(), now = new Date(), syncPaused = syncView(config.magpieDir, +now)?.paused === true) {
    const { day, time } = calendar(now, config.timezone);
    const paused = syncPaused || this.recoveryDay(day, config.timezone);
    const slots = plan(config).flatMap(({ kind, times, on }) => times.map(at => {
      const record = this.state.slots[`${day}:${kind}:${at}`], job = record && this.state.jobs.find(j => j.id === record.job), runAt = shifted(day, kind, at, this.spread(config), this.salt());
      // The night task only counts 23:00–08:00; past that window a missed slot is gone.
      const status = job?.status ?? record?.status ?? (runAt > time ? "upcoming" : kind === "night" && time >= "08:00" ? "missed" : "pending");
      return { kind, at, runAt, status, attempts: record?.attempts || 0, ...(on && !paused ? {} : { paused: true }) };
    })).sort((a, b) => a.at.localeCompare(b.at) || a.kind.localeCompare(b.kind));
    return { timezone: config.timezone, spread: this.spread(config), slots, next: slots.find(s => s.status === "upcoming" && !s.paused) || null };
  }
  publish() {
    const view = this.boardView(), targets = this.state.pageTargets || [];
    const written = [], removed = [];
    for (const [index, file] of [...new Set([this.pageFile, ...targets].filter(Boolean))].entries()) {
      try {
        // Don't recreate removed installs. Keep temporarily inaccessible targets for the next publish.
        if (file !== this.pageFile && !statSync(join(dirname(file), "index.html"), { throwIfNoEntry: false })) {
          removed.push(file);
          continue;
        }
        writePage(file, view);
        written.push(file);
      } catch (e) {
        if (!e.syscall || !e.code) throw e;
        console.warn(`[workbuddy-plus] 快照目标 ${index + 1} 写入失败：${e.code}`);
      }
    }
    if (removed.length) { this.state.pageTargets = targets.filter(f => !removed.includes(f)); this.save(); }
    return written;
  }
  // Polling follows Magpie's effective slot switch, not Plus' task pause.
  pollAccount(config, account) {
    return this.list(config).find(a => a.id === account.id && a.key === account.key && !a.magpieOff);
  }
  pollGuard(config, account, round) {
    const guard = { stopped: false, beforeSend: () => {
      if (!guard.stopped) {
        try {
          if (round?.switchError) throw round.switchError;
          if (this.pollAccount(config, account)) return;
        } catch (e) {
          if (round && e instanceof MagpieAccountSwitchError) round.switchError = e;
        }
        guard.stopped = true;
      }
      throw new Error("账号已停用或无法读取 Magpie 账号开关");
    } };
    return guard;
  }
  async refreshModels(config, round = {}) {
    const list = this.list(config).filter(a => !a.magpieOff);
    const mine = list.find(a => a.realm === "cn" && !a.enterprise), firm = list.find(a => a.realm === "cn" && a.enterprise), abroad = list.find(a => a.realm === "intl");
    const now = Date.now();
    const scope = JSON.stringify([firm, mine, abroad].map(a => a && [...boardSource(config, a), a.name, a.auth.expires, a.auth.expires > 0 && a.auth.expires <= now]));
    const saved = this.modelSnapshot;
    if (saved?.scope === scope && now < saved.until) return saved.models;
    const models = { at: now };
    const client = (account, beforeSend) => new WorkBuddyClient(account, config, { gap: 300, ...this.clientOptions, beforeSend });
    const sources = [
      ["ent", firm, (a, check) => enterpriseModels(client(a, check))],
      ["cn", mine, (a, check) => chinaModels(client(a, check))],
      ["intl", abroad, (a, beforeSend) => intlModels(a, { proxy: proxyFor(config, "intl"), ...(this.clientOptions.fetcher ? { fetcher: this.clientOptions.fetcher } : {}), beforeSend })]
    ];
    let interrupted = false;
    for (const [kind, account, read] of sources) {
      if (!account) continue;
      const guard = this.pollGuard(config, account, round);
      try { guard.beforeSend(); models[kind] = await read(account, guard.beforeSend); }
      catch (e) { if (!guard.stopped) models[kind] = { error: e.message.slice(0, 160) }; }
      if (round.switchError) throw round.switchError;
      if (guard.stopped) interrupted = true;
    }
    // A final in-flight response may finish after the switch changes. Do not
    // publish its catalog or cache an interrupted read for a later re-enable.
    for (const [kind, account] of sources) {
      if (account && !this.pollAccount(config, account)) { delete models[kind]; interrupted = true; }
    }
    const offers = Object.values(models).flatMap(r => r.models || []).map(m => m.promo?.until).filter(t => t > now);
    this.modelSnapshot = interrupted ? null : { scope, models, until: Math.min(now + MODELS_MAX_AGE, ...offers) };
    if (interrupted) this.boardStale = true;
    return models;
  }
  refreshBoard(maxAge = 0, ids) {
    if (ids !== undefined && (!Array.isArray(ids) || ids.some(id => typeof id !== "string"))) throw new Error("账号列表无效");
    const keepBoard = e => {
      if (!(e instanceof MagpieAccountSwitchError)) throw e;
      // An unknown switch is not permission to poll. Keep the last known
      // snapshot without advancing its age; the next refresh must try again.
      this.boardStale = true;
      this.modelSnapshot = null;
      for (const [account, state] of this.reloginChecks) if (state === "checking") this.setReloginCheck(account, "unverified");
      return this.board;
    };
    const config = this.config();
    let list;
    try { list = this.list(config); }
    catch (e) {
      const previous = keepBoard(e);
      this.publish();
      return this.boarding || Promise.resolve(previous);
    }
    const active = list.filter(a => !a.magpieOff);
    if (ids?.some(id => !active.some(a => a.id === id))) throw new Error("账号列表无效");
    if (this.boarding) return this.boarding;
    // Show Magpie login additions, removals and expiry changes at the next
    // beat rather than waiting for the cached board to expire.
    const fingerprint = (id, key, expires) => JSON.stringify([id, key, expires]);
    const shown = this.board.accounts.map(a => fingerprint(a.id, a.key, a.expires)).sort().join();
    const current = active.map(a => fingerprint(a.id, a.key, a.auth.expires)).sort().join();
    if (!this.boardStale && current === shown && Date.now() - this.board.at < maxAge) return Promise.resolve(this.board);
    this.boardStale = false;
    const round = {};
    // A round started before a failed attempt must not verify its recovery,
    // even if its snapshot gets a newer timestamp when the round completes.
    const failedSignin = this.signin?.status === "failed" ? this.signin : null;
    this.boarding = (async () => {
      const scopes = new Map(active.map(a => [a.id, usageScope(config, a)]));
      const samples = new Map([...this.usageSamples].filter(([id, sample]) => scopes.get(id) === sample.scope));
      const rows = ids?.length ? this.board.accounts.filter(row => !ids.includes(row.id) && samples.has(row.id)) : [];
      for (const [id, activities] of this.campaignClosures) {
        for (const [code, until] of activities) if (until <= Date.now()) activities.delete(code);
        if (!activities.size || !list.some(a => a.id === id)) this.campaignClosures.delete(id);
      }
      // What each account's model limits were found to be, kept across refreshes and restarts.
      const memory = this.state.limits ||= {};
      for (const k of Object.keys(memory)) if (!list.some(a => a.id === k)) delete memory[k];
      const fromRouting = routingLimits(config, list);
      for (const [id, found] of Object.entries(fromRouting)) {
        const mine = memory[id] ||= {};
        for (const [model, entry] of Object.entries(found)) {
          if (entry.clear) {
            if (mine[model] && entry.at >= (mine[model].checked || 0)) delete mine[model];
          } else if (!mine[model] || entry.checked >= (mine[model].checked || 0)) mine[model] = entry;
        }
      }
      const targets = active.filter(a => !ids?.length || ids.includes(a.id));
      const checking = new Set(targets.map(a => reloginTarget(config, a)).filter(account => this.reloginChecks.has(account)));
      for (const account of checking) this.setReloginCheck(account, "checking");
      const collected = new Array(targets.length);
      const limit = Math.max(1, Math.min(3, Number(config.concurrency) || 1, targets.length || 1));
      let cursor = 0;
      await Promise.all(Array.from({ length: limit }, async () => {
        while (cursor < targets.length) {
          const index = cursor++, account = targets[index];
          const guard = this.pollGuard(config, account, round);
          try { guard.beforeSend(); } catch { this.boardStale = true; continue; }
          const generation = loginGeneration(account);
          const at = Date.now(), day = calendar(new Date(at), config.timezone).day;
          const saved = samples.get(account.id), history = saved?.day !== day || at - saved.at >= HISTORY_MAX_AGE;
          const row = await collect(account, new WorkBuddyClient(account, config, { gap: 300, ...this.clientOptions, taskCache: this.taskCache, beforeSend: guard.beforeSend }), config, memory[account.id] ||= {}, undefined, { history, usageIds: true });
          // Preserve completed reads in the archive but do not cache a partial board row.
          this.usageHistory.observe(config, account, { days: row.usage?.archiveDays, grants: row.balance?.archiveGrants, stamp: at });
          if (row.balance) delete row.balance.archiveGrants;
          if (guard.stopped) { this.boardStale = true; continue; }
          // The long cache is display-only, used on a failed read. Execution never
          // trusts it for accepting or claiming tasks.
          const snapshots = this.state.taskSnapshots ||= {};
          if (row.tasks) snapshots[account.id] = { at: Date.now(), tasks: row.tasks };
          else if (row.errors.tasks && snapshots[account.id] && Date.now() - snapshots[account.id].at < config.progressCacheHours * 3600_000) {
            row.tasks = { ...snapshots[account.id].tasks, cachedAt: snapshots[account.id].at };
          }
          collected[index] = { row, key: account.key, selected: reloginTarget(config, account), generation, saved, history, at, day };
        }
      }));
      this.flushUsageHistory();
      for (const id of Object.keys(this.state.taskSnapshots || {})) if (!list.some(a => a.id === id)) delete this.state.taskSnapshots[id];
      this.save();
      if (round.switchError) throw round.switchError;
      const models = await this.refreshModels(config, round);
      const latest = new Map(this.list(config).filter(a => !a.magpieOff).map(a => [a.id, a]));
      // Commit the summaries with the board. A heartbeat that finished while
      // these reads were in flight already added its deductions to saved.recent.
      for (const { row, key, selected, saved, history, at, day } of collected.filter(Boolean)) {
        const sample = saved || { scope: scopes.get(row.id), recent: [] };
        if (history) {
          sample.at = at;
          sample.error = row.errors.usage;
          if (row.usage) {
            const { recent, archiveDays, ...summary } = row.usage;
            sample.summary = summary;
            sample.recent = recentUsage(recent, sample.recent, summary.days[0].date);
          } else if (saved?.day !== day) delete sample.summary;
          sample.day = day;
        }
        row.usage = usageView(sample);
        if (sample.error) row.errors.usage = sample.error;
        samples.set(row.id, sample);
        rows.push({ ...row, key, reloginTarget: selected });
      }
      this.usageSamples = new Map([...samples].filter(([id, sample]) => latest.has(id) && sample.scope === usageScope(config, latest.get(id))));
      const visibleRows = rows.filter(row => latest.get(row.id)?.key === row.key);
      if (visibleRows.length !== rows.length) this.boardStale = true;
      this.board = { at: Date.now(), accounts: visibleRows, models };
      for (const { row, selected, generation } of collected.filter(Boolean)) {
        const live = latest.get(row.id);
        // An old round can have a newer board timestamp. Compare credential generations instead.
        // Never publish the hashes or use them as account selectors.
        const current = live && reloginTarget(config, live) === selected && loginGeneration(live) === generation;
        if (failedSignin && this.signin === failedSignin && failedSignin.account === selected) {
          const recovered = current && row.balance && !row.errors.balance
            && !(row.expires > 0 && row.expires <= Date.now())
            && !Object.values(row.errors).some(message => /^(?:[^:\n]+: )?HTTP 401(?:[，,]|$)/.test(String(message)));
          this.failedReloginRead = recovered ? { signin: failedSignin, generation } : null;
        }
        if (!this.reloginChecks.has(selected) || !current) continue;
        const signedOut = (row.expires > 0 && row.expires <= Date.now()) || (!row.balance && /^(?:[^:\n]+: )?HTTP 401(?:[，,]|$)/.test(row.errors.balance));
        this.setReloginCheck(selected, signedOut ? "rejected" : row.balance && !row.errors.balance ? "verified" : "unverified");
      }
      return this.board;
    })().catch(keepBoard).finally(() => {
      this.boarding = null;
      for (const [account, state] of this.reloginChecks) if (state === "checking") this.setReloginCheck(account, "unverified");
      this.publish();
    });
    this.publish();
    return this.boarding;
  }
  flushUsageHistory() {
    try { this.usageHistory.flush(); }
    catch { this.usageHistory.readOnly = true; }
  }
  requestUsageHistory({ from, to, accounts: ids }) {
    const config = this.config(), today = calendar(new Date(), billingTimezone).day;
    const days = dayRange(from, to);
    if (to >= today) throw new PageRejection("历史回填只读取已结束的日期");
    const logins = this.list().filter(a => !a.magpieOff);
    if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string" || !logins.some(a => a.id === id)))
      throw new PageRejection("账号列表无效");
    if (this.usageBackfill) throw new PageRejection("正在补读历史用量");
    const wanted = logins.filter(a => ids.includes(a.id));
    const key = JSON.stringify([from, to, [...new Set(ids)].sort(), config.magpieDir]);
    if (this.usageBackfillKey === key && Date.now() - (this.usageBackfillAt || 0) < 60_000)
      throw new PageRejection("刚检查过这个区间，请稍后再试");
    this.usageBackfillKey = key;
    this.usageBackfillAt = Date.now();
    this.usageBackfillState = { busy: true };
    const signal = AbortSignal.timeout(120_000);
    this.usageBackfill = (async () => {
      let failed = false;
      for (const login of wanted) {
        if (signal.aborted) { failed = true; break; }
        const guard = this.pollGuard(config, login);
        const client = new WorkBuddyClient(login, config, { ...this.clientOptions, gap: 300, signal, beforeSend: guard.beforeSend });
        try {
          for (const dates of missingWindows(this.usageHistory.read(config, login), days)) {
            const data = await usageWindow(client, dates, { enterprise: login.enterprise, historical: true });
            this.usageHistory.observe(config, login, { days: data.archiveDays, source: "backfill" });
            this.flushUsageHistory();
          }
        } catch { failed = true; }
      }
      this.usageBackfillState = { busy: false, failed, storage: this.usageHistory.readOnly };
    })().finally(() => { this.usageBackfill = null; this.publish(); });
    this.usageBackfill.catch(() => {});
    return this.usageBackfillState;
  }
  // The minute-by-minute read that keeps deductions fresh between the heavier
  // full refreshes. It pulls only the requests since each account's cursor,
  // merges them into the board's recent list without replacing the summary
  // — no re-reading balances, travel, tasks or the seven-day paging. A 429 or
  // a refused read parks that account for a few minutes instead of retrying.
  async heartbeat() {
    if (this.boarding) return this.board; // a full refresh is already reading; skip this beat
    const config = this.config(), board = this.board;
    if (!board?.accounts?.length) return board;
    // The board carries no credentials, so the reads run over the real logins;
    // each is matched back to its board row by id to fold the result on.
    let logins;
    try { logins = this.list(); } catch { return board; }
    const skipped = this.state.usageSkip ||= {};
    const oldest = calendar(new Date(Date.now() - 6 * 86400_000), billingTimezone).day;
    const results = await Promise.all(logins.map(async login => {
      const k = String(login.key || login.id), sample = this.usageSamples.get(login.id);
      if (login.enabled === false || sample?.scope !== usageScope(config, login) || Date.now() < (skipped[k] || 0)) return;
      // A cursor older than an hour, or none at all, starts a fresh window.
      const since = sample.lastAt && Date.now() - sample.synced < 3600_000 ? sample.lastAt : "";
      const guard = this.pollGuard(config, login);
      try {
        const { rows } = await usageSince(new WorkBuddyClient(login, config, { gap: 300, ...this.clientOptions, beforeSend: guard.beforeSend }), billingTimezone, since);
        delete skipped[k];
        return { id: login.id, sample, rows, at: Date.now() };
      } catch (e) {
        if (guard.stopped) return;
        // 429 (or any refusal) parks the account; one stuck login shouldn't
        // keep hammering upstream or drag the rest of the beat down.
        if (/\b429\b|too many|频繁|限流/i.test(String(e?.message || e))) skipped[k] = Date.now() + 5 * 60_000;
        else skipped[k] = Date.now() + 60_000;
      }
    }));
    // Discard a superseded poll before it can update either the board or its usage cache.
    if (this.board !== board) return this.board;
    const accounts = new Map(board.accounts.map(a => [a.id, a]));
    let touched = false;
    for (const result of results) {
      if (!result) continue;
      const { id, sample, rows, at } = result;
      sample.synced = at;
      if (rows.length) sample.lastAt = rows[0].when;
      if (!rows.length && !sample.recent.length) continue;
      sample.recent = recentUsage(rows, sample.recent, oldest);
      const a = accounts.get(id);
      if (!a || !sample.summary) continue;
      a.usage = usageView(sample);
      touched = true;
    }
    if (touched) { this.board = { ...board, at: board.at }; this.publish(); }
    return this.board;
  }
  // Keep Magpie check-in records scoped to the provider and login. Raw grants stay here.
  withLedger({ balance, checkinUpstream, streak, ...a }, key, found, checkinDay, now = Date.now()) {
    const { tierCredits, ...streakView } = streak || {};
    const shown = balance ? (({ grants, archiveGrants, ...rest }) => rest)(balance) : balance;
    const row = { ...a, balance: shown, ...(streak ? { streak: streakView } : {}) };
    if (a.enterprise) return row;
    const provider = a.realm === "intl" ? "workbuddy-ai" : "workbuddy";
    row.checkin = checkin(found, key, checkinDay, checkinUpstream, checkinTimezone, provider);
    if (balance?.grants) {
      const signed = found.records[`${provider}|${key}`];
      const checkinGrant = signed?.outcome === "claimed" ? { at: Date.parse(signed.claimed || signed.at), credit: Number(signed.credit) } : null;
      const logs = this.state.jobs.flatMap(job => job.accounts.includes(a.id) ? job.logs.filter(l => l.account === a.id) : []);
      row.ledger = ledger(balance, a.usage, logs, checkinGrant, now, 7, a.realm, tierCredits);
    }
    return row;
  }
  rememberPageReceipt(note) {
    const cutoff = Date.parse(note.at) - PAGE_REQUEST_MAX_AGE;
    // Keep a short history for the sidebar and retain every receipt still eligible for replay.
    this.state.pageReceipts = [note, ...this.state.pageReceipts].filter((receipt, i) => i < 100 || Date.parse(receipt.at) >= cutoff);
    this.state.pageRequest = note;
  }
  async openRepository(note) {
    try {
      // The browser may open only this bundled URL, not data from the page request.
      const [file, ...args] = repositoryCommand();
      await new Promise((resolve, reject) => {
        const child = this.spawner(file, args, { stdio: "ignore", windowsHide: true, signal: AbortSignal.timeout(3500) });
        child.once("error", reject);
        child.once("exit", code => code === 0 ? resolve() : reject(new Error("browser opener failed")));
      });
      note.ok = true;
    } catch { note.error = "无法打开浏览器"; }
    return this.finishPageRequest(note);
  }
  finishPageRequest(note) {
    if (!note.job) {
      this.rememberPageReceipt(note);
      this.save();
    }
    this.publish();
    return note;
  }
  // Hosts may deliver overlapping generations of saved options.
  pageRequest(request) {
    if (!request?.id) return this.state.pageRequest;
    const id = String(request.id), previous = this.state.pageReceipts.find(receipt => receipt.id === id);
    if (previous) {
      this.publish();
      return previous;
    }
    if (this.repoRequests.has(id)) return this.repoRequests.get(id);
    const note = { id, action: request.action, at: new Date().toISOString(), ok: false };
    try {
      if (!(Date.now() - Number(request.at) < PAGE_REQUEST_MAX_AGE)) throw new PageRejection("页面请求已过期");
      if (Number(request.at) < this.state.recoveredAt) throw new Error("旧请求的执行结果无法确认；本次没有重发");
      if (request.action === "open-github") {
        const opening = this.openRepository(note).finally(() => this.repoRequests.delete(id));
        this.repoRequests.set(id, opening);
        return opening;
      }
      if (request.action === "usage-history") this.requestUsageHistory(request);
      else if (request.action === "refresh") { this.boardStale = true; this.refreshBoard(0, request.accounts).catch(e => console.error(e)); }
      else if (request.action === "relogin") this.relogin(request.realm, request.account, request.noOpen);
      else if (["login", "login-intl"].includes(request.action)) this.login(request.action === "login-intl" ? "intl" : "cn");
      else if (["pause", "resume"].includes(request.action)) this.updateConfig({ enabled: request.action === "resume" });
      else if (request.action === "config") {
        // The sidebar can edit these settings. Account and schedule switches
        // have their own actions, and the host configuration path stays local.
        const given = request.config || {}, changes = {};
        if (Object.hasOwn(given, "navOrder")) changes.navOrder = given.navOrder;
        for (const key of ["schedules", "intlSchedules", "intlWebModel"]) if (given[key]) changes[key] = given[key];
        for (const key of ["intlWeb", "campaignApp", "skillShare", "buddyAuto"]) if (typeof given[key] === "boolean") changes[key] = given[key];
        for (const key of ["timezone", "proxy", "intlProxy", "concurrency", "tasksCacheTtl", "progressCacheHours", "spread"]) if (given[key] !== undefined) changes[key] = given[key];
        this.updateConfig(changes);
      }
      else if (request.action === "retry") note.job = this.retry(request.job, note).id;
      else if (request.action === "cancel") this.cancel(request.job);
      else if (["pause-tasks", "resume-tasks"].includes(request.action)) {
        const ids = request.accounts;
        if (!Array.isArray(ids) || !ids.length || ids.some(id => !this.list().some(a => a.id === id))) throw new Error("账号不存在");
        const list = new Set(this.config().pausedAccounts);
        for (const id of ids) { if (request.action === "pause-tasks") list.add(id); else list.delete(id); }
        this.updateConfig({ pausedAccounts: [...list] });
      }
      else if (["intl-on", "intl-off"].includes(request.action)) this.updateConfig({ intlEnabled: request.action === "intl-on" });
      else note.job = this.submit([request.action], request.accounts, "page", { task: request.task, pageReceipt: note }).id;
      note.ok = true;
    } catch (e) { note.error = e.message; if (e instanceof PageRejection) note.beforeDispatch = true; }
    return this.finishPageRequest(note);
  }
  busy(ids) {
    return this.state.jobs.some(job => ["queued", "running"].includes(job.status) && job.accounts.some(a => ids.includes(a)));
  }
  submit(requestedActions, ids, trigger = "manual", { task, retryOf, accountActions, pageReceipt, slot } = {}) {
    if (!Array.isArray(requestedActions) || !requestedActions.length || requestedActions.some(a => !actions.includes(a))) throw new PageRejection("无效的操作");
    if (requestedActions.includes("task") && (typeof task !== "string" || !/^[A-Za-z0-9_.-]{1,80}$/.test(task))) throw new PageRejection("无效的任务");
    const single = requestedActions.includes("task") ? task : undefined;
    if (requestedActions.includes("buddy") && Array.isArray(ids) && ids.length === 0) throw new PageRejection("没有选择可开盲盒的账号");
    const list = this.list().filter(a => a.enabled);
    const selected = ids?.length ? list.filter(a => ids.includes(a.id)) : list;
    if (!selected.length || (ids?.length && selected.length !== new Set(ids).size)) throw new PageRejection("所选账号不存在或已停用");
    if (this.busy(selected.map(a => a.id))) throw new PageRejection("所选账号已有任务正在执行或排队");
    const job = { id: randomUUID(), actions: requestedActions, ...(single ? { task: single } : {}), accounts: selected.map(a => a.id), trigger, status: "queued", created: new Date().toISOString(), logs: [], results: [], retries: [], ...(retryOf ? { retryOf } : {}), queue: selected.map(a => ({ account: a.id, actions: accountActions?.[a.id] || requestedActions, status: "queued", completed: 0, total: (accountActions?.[a.id] || requestedActions).length })) };
    const { jobs, pageRequest, pageReceipts } = this.state;
    this.state.jobs = [job, ...jobs].filter((j, i) => i < 100 || ["queued", "running"].includes(j.status));
    if (slot) {
      job.day = slot.day;
      job.attempt = (slot.previous?.attempts || 0) + 1;
      this.state.slots[slot.key] = { job: job.id, attempts: job.attempt, status: job.status };
    }
    if (pageReceipt) this.rememberPageReceipt({ ...pageReceipt, job: job.id, ok: true });
    try { this.save(); }
    catch (error) {
      Object.assign(this.state, { jobs, pageRequest, pageReceipts });
      if (slot?.previous) this.state.slots[slot.key] = slot.previous;
      else if (slot) delete this.state.slots[slot.key];
      throw error;
    }
    this.run(job, selected, slot?.key).catch(e => {
      // A persistence/programming failure must remain visible to the process
      // supervisor; normal per-action upstream errors are recorded by run().
      console.error(e);
      process.exit(1);
    });
    return job;
  }
  // One FIFO controls all jobs. Changing the limit affects free slots without
  // interrupting accounts already running; each account's actions stay serial.
  wake() {
    const limit = this.config().concurrency;
    while (this.active < limit && this.waiters.length) {
      const next = this.waiters.shift();
      next.signal.removeEventListener("abort", next.abort);
      this.active++;
      next.resolve(true);
    }
  }
  acquire(signal) {
    if (signal.aborted) return Promise.resolve(false);
    return new Promise(resolve => {
      const entry = { signal, resolve, abort: () => {
        this.waiters.splice(this.waiters.indexOf(entry), 1);
        resolve(false);
      } };
      signal.addEventListener("abort", entry.abort, { once: true });
      this.waiters.push(entry);
      this.wake();
    });
  }
  retry(id, pageReceipt) {
    const previous = this.state.jobs.find(j => j.id === id);
    if (!previous || !retryable(previous.status)) throw new PageRejection("没有需要重试的操作");
    const accountActions = {};
    for (const account of previous.accounts) {
      const failures = previous.results.filter(r => r.account === account && !r.ok && !intentionalSkip(r)).map(r => r.action);
      const pending = previous.queue?.find(r => r.account === account);
      if (pending && ["interrupted", "queued"].includes(pending.status)) failures.push(...pending.actions.filter(action => !previous.results.some(r => r.account === account && r.action === action && r.ok)));
      if (failures.length || previous.status === "interrupted") accountActions[account] = [...new Set(failures.length ? failures : previous.actions)];
    }
    const ids = Object.keys(accountActions);
    if (!ids.length) throw new PageRejection("没有需要重试的操作");
    return this.submit([...new Set(Object.values(accountActions).flat())], ids, "manual", { task: previous.task, retryOf: previous.id, accountActions, pageReceipt });
  }
  async run(job, list, slotKey) {
    const controller = new AbortController(), stoppedRoutes = new Set();
    const scheduled = job.trigger.startsWith("schedule:");
    this.controllers.set(job.id, controller);
    const pending = [];
    for (const [index, snapshot] of list.entries()) {
      if (index && scheduled && this.spread() > 0) {
        try { await delay(this.pace(), undefined, { signal: controller.signal }); }
        catch (e) { if (!controller.signal.aborted) throw e; break; }
      }
      if (controller.signal.aborted || (scheduled && stoppedRoutes.size && stoppedRoutes.has(networkRoute(this.config(), snapshot.realm)))) break;
      pending.push(this.runAccount(job, snapshot, controller, stoppedRoutes));
    }
    await Promise.all(pending);
    for (const row of job.queue) if (row.status === "queued") row.status = controller.signal.aborted ? "cancelled" : "interrupted";
    const outcome = jobOutcome(job.results, controller.signal.aborted);
    job.status = outcome.status;
    job.counts = outcome.counts;
    job.finished = new Date().toISOString();
    const slot = this.state.slots[slotKey];
    if (slot?.job === job.id) { slot.status = job.status; slot.finished = job.finished; }
    this.controllers.delete(job.id);
    this.boardStale = true;
    this.save();
    this.publish();
  }
  async runAccount(job, snapshot, controller, stoppedRoutes) {
    const row = job.queue.find(r => r.account === snapshot.id);
    const acquired = await this.acquire(controller.signal);
    if (!acquired) { row.status = "cancelled"; return; }
    const recordSkip = (action, message, skipReason, result) => {
      const at = new Date().toISOString();
      row.status = "skipped";
      row.message = message;
      row.finished = at;
      job.logs.push({ at, account: snapshot.id, message, channel: logChannel(action), level: "info", action });
      job.logs = job.logs.slice(-500);
      job.results.push({ ...result, account: snapshot.id, action, ok: false, skipped: true, skipReason, error: message, at });
    };
    try {
      if (controller.signal.aborted) { row.status = "cancelled"; return; }
      const config = this.config();
      const route = networkRoute(config, snapshot.realm);
      if (stoppedRoutes.has(route)) { row.status = "interrupted"; return; }
      const scheduled = job.trigger.startsWith("schedule:");
      if (scheduled && syncView(config.magpieDir)?.paused) { row.status = "interrupted"; return; }
      let account;
      try { account = this.list(config).find(a => a.id === snapshot.id); }
      catch (e) {
        if (!(e instanceof MagpieAccountSwitchError)) throw e;
        recordSkip(row.actions[0], e.message, "switch-unreadable");
        return;
      }
      if (!account || !account.enabled) {
        recordSkip(row.actions[0], "账号已停用或登录已变更，跳过本次操作", "disabled");
        return;
      }
      if (account.paused) { row.status = "paused"; return; }
      if (this.state.taskSnapshots) delete this.state.taskSnapshots[account.id];
      row.status = "running";
      row.started = new Date().toISOString();
      job.status = "running";
      job.started ||= row.started;
      // Real refusals during this run are remembered for the board.
      const remembered = (this.state.limits ||= {})[account.id] ||= {};
      // Latch the first observed stop for this account's current round. Do not
      // cancel in-flight requests or let re-enabling resume the old operation.
      const guard = { error: null, reason: "disabled", beforeSend: () => {
        if (guard.error) throw guard.error;
        let latest;
        try {
          const current = this.config();
          if (current.magpieDir === config.magpieDir) latest = this.list(current).find(a => a.id === account.id && a.key === account.key);
        } catch {
          guard.reason = "switch-unreadable";
          throw guard.error = new Error("无法读取 Magpie 账号开关，停止后续操作");
        }
        if (!latest?.enabled) throw guard.error = new Error("账号已停用或登录已变更，停止后续操作");
        return latest;
      } };
      const client = new WorkBuddyClient(account, config, { ...this.clientOptions, signal: controller.signal, limits: remembered, taskCache: this.taskCache, beforeSend: guard.beforeSend, onRetry: event => {
        job.retries.push({ ...event, account: account.id, action: row.action });
        job.retries = job.retries.slice(-500);
        row.retryAt = event.waitMs ? Date.parse(event.at) + event.waitMs : 0;
        this.save(); this.publish();
      } });
      const appendLog = (message, level = "info") => {
        row.message = message;
        job.logs.push({ at: new Date().toISOString(), account: account.id, message, channel: logChannel(row.action), level, action: row.action });
        job.logs = job.logs.slice(-500);
      };
      const log = (message, level = "info") => {
        appendLog(message, level);
        this.save(); this.publish();
      };
      // WorkBuddy AI's model list picks the web conversation's model.
      const context = { account, config, state: this.state, trigger: job.trigger, task: job.task, log, checkpoint: () => this.save(), signal: controller.signal, ...(account.realm === "intl" ? { models: this.board.models?.intl } : {}) };
      context.observeCampaign = (code, closed) => this.observeCampaign(account.id, code, closed);
      for (const [index, action] of row.actions.entries()) {
        if (controller.signal.aborted) break;
        if (scheduled && syncView(config.magpieDir)?.paused) { row.status = "paused"; appendLog("账号同步已暂停定时，跳过后续操作"); break; }
        let latest;
        try { latest = guard.beforeSend(); }
        catch (e) { recordSkip(action, e.message, guard.reason); break; }
        if (latest.paused) { row.status = "paused"; appendLog("任务已暂停，跳过后续操作"); break; }
        row.action = action; row.retryAt = 0;
        log(`开始${actionNames[action]}`);
        const result = { account: account.id, action, ok: false };
        const responses = client.networkResponses;
        let stop = false;
        try {
          result.data = await perform(action, client, context);
          // A completed web turn can only latch a stop in its remote cleanup.
          // Preserve the completed turn, but keep the guard latched for later actions.
          const completedWeb = action === "web" ? result.data : action === "all" ? result.data?.web : null;
          if (guard.error && completedWeb?.cleanup?.stop !== false) throw guard.error;
          result.ok = true;
          if (job.trigger === "manual" && this.state.restricted?.[account.id]) {
            delete this.state.restricted[account.id];
            appendLog("账号限制标记已清除");
          }
          const network = this.state.networkByRoute?.[route];
          if (network && client.networkResponses > responses) {
            delete this.state.networkByRoute[route];
            if (network.pausedUntil) appendLog("网络/代理已恢复，自动任务暂停已解除");
          }
        } catch (e) {
          if (controller.signal.aborted) break;
          if (guard.error) {
            recordSkip(action, guard.error.message, guard.reason, result);
            break;
          }
          result.error = e.message;
          result.limited = !!e.limited;
          if (e.partial) { result.partial = true; result.counts = e.counts; }
          if (dropped(e)) {
            result.network = true;
            const routes = this.state.networkByRoute ||= {};
            const network = routes[route] ||= { failures: 0 };
            network.failures = (network.failures || 0) + 1;
            network.last = { at: new Date().toISOString(), message: e.message.slice(0, 240), ...(e.diagnostic ? { diagnostic: String(e.diagnostic).slice(0, 240) } : {}) };
            if (network.failures >= NETWORK_FAILURES) {
              network.pausedUntil = Date.now() + NETWORK_PAUSE_MS;
              network.failures = 0;
              appendLog(`网络/代理连续失败 ${NETWORK_FAILURES} 次，自动任务暂停到 ${calendar(new Date(network.pausedUntil), config.timezone).time}；手动执行仍可`, "error");
            } else {
              appendLog(`${actionNames[action]}网络/代理失败（${network.failures}/${NETWORK_FAILURES}）：${e.message}${e.diagnostic ? `（${e.diagnostic}）` : ""}`, "error");
            }
            stop = true;
            stoppedRoutes.add(route);
          } else if (e.restricted) {
            result.restricted = true;
            this.state.restricted ||= {};
            this.state.restricted[account.id] = { day: job.day || calendar(new Date(job.started), config.timezone).day, at: new Date().toISOString(), message: e.message.slice(0, 240) };
            appendLog(`${actionNames[action]}被上游限制：${e.message}；今天暂停这个账号的自动任务`, "error");
            stop = true;
          } else appendLog(`${action} ${e.partial ? "部分失败" : e.limited ? "被限流" : "失败"}：${e.message}`, "error");
        }
        result.at = new Date().toISOString();
        job.results.push(result);
        row.completed++;
        if (result.ok) appendLog(`${actionNames[action]}已完成`);
        if (stop) break;
        if (index + 1 < row.actions.length && !controller.signal.aborted) { this.save(); this.publish(); }
      }
      if (!["paused", "skipped"].includes(row.status)) row.status = controller.signal.aborted ? "cancelled" : row.completed < row.total ? "interrupted" : jobOutcome(job.results.filter(r => r.account === account.id)).status;
      row.finished = new Date().toISOString();
      row.retryAt = 0;
    } finally {
      this.active--;
      this.save(); this.publish();
      this.wake();
    }
  }
  cancel(id) {
    const controller = this.controllers.get(id);
    if (!controller) throw new Error("该执行记录未在运行");
    controller.abort(new Error("用户停止了执行"));
  }
  tick(now = new Date()) {
    const config = this.config();
    if (syncView(config.magpieDir, +now)?.paused) return;
    const { day, time } = calendar(now, config.timezone);
    if (this.recoveryDay(day, config.timezone)) return;
    const current = new Set([networkRoute(config, "cn"), networkRoute(config, "intl")]);
    let changed = false;
    for (const [route, network] of Object.entries(this.state.networkByRoute || {})) {
      if (network.pausedUntil && network.pausedUntil <= +now) { delete network.pausedUntil; changed = true; }
      if (!current.has(route) && !network.pausedUntil) { delete this.state.networkByRoute[route]; changed = true; }
    }
    if (changed) this.save();
    // Each build keeps its own slots for personal accounts.
    for (const { kind, times, realm, actions: group, on } of plan(config)) {
      if (!on || this.networkPause(config, realm, +now)) continue;
      const ids = this.list().filter(a => a.enabled && !a.paused && !a.enterprise && a.realm === realm && this.state.restricted?.[a.id]?.day !== day).map(a => a.id);
      if (!ids.length || this.busy(ids)) continue;
      for (const slot of times) {
        if (shifted(day, kind, slot, this.spread(config), this.salt()) > time) continue;
        // A late wake-up at noon cannot make the 01:00 night event count.
        if (kind === "night" && time >= "08:00" && time < "23:00") continue;
        let slotDay = day, key = `${day}:${kind}:${slot}`, previous = this.state.slots[key];
        // When the effective timezone changes, the same wall-clock slot can
        // acquire a new local date. Reuse a recent record instead of running
        // a successful slot twice. A retryable record keeps its original key
        // so the normal retry limit and cooldown still apply.
        if (!previous) {
          const recent = this.recentSlot(kind, slot, +now);
          if (recent) {
            previous = recent.record;
            key = recent.key;
            slotDay = key.slice(0, 10);
          }
        }
        if (previous) {
          // With no outcome in a legacy record, don't assume it failed and replay it.
          if (!retryable(previous.status) || previous.attempts >= 3 || now - new Date(previous.finished) < 15 * 60_000) continue;
        }
        this.submit(group, ids, `schedule:${kind}:${slot}`, { retryOf: previous?.job, slot: { key, day: slotDay, previous } });
        // Retain a week of slot/event deduplication, rather than an unbounded ledger.
        const cutoff = calendar(new Date(now - 7 * 86400_000), config.timezone).day;
        for (const k of Object.keys(this.state.slots)) if (k.slice(0, 10) < cutoff) delete this.state.slots[k];
        for (const k of Object.keys(this.state.reports)) if (k.slice(-10) < cutoff) delete this.state.reports[k];
        this.save();
        break;
      }
    }
  }
}
