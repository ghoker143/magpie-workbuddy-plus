// Magpie's page is sandboxed with no network: it reads data.js, which the
// background service rewrites, and asks for work by saving a request into
// the plugin's options (see index.mjs).
const $ = id => document.getElementById(id);
const names = { "usage-history": "历史用量", "open-github": "打开 GitHub", all: "执行所有任务", "pause-tasks": "暂停任务", "resume-tasks": "恢复任务", activity: "连登活跃", tasks: "成长任务", sweep: "补领奖励", task: "执行单任务", travel: "猫猫旅行", buddy: "开盲盒", compensation: "领取补偿", bonus: "连登福利", night: "夜猫子", inspect: "查询状态", web: "国际版网页会话", refresh: "刷新余额", login: "添加国内版账号", "login-intl": "添加国际版账号", relogin: "重新登录", pause: "暂停国内版定时", resume: "开启国内版定时", "intl-on": "开启国际版定时", "intl-off": "暂停国际版定时", retry: "重试失败任务", cancel: "停止执行", config: "保存设置" };
let pending = null, pendingAt; // Non-task settings and maintenance requests.
let requestStatus, requestCheck, snapshotFailed = false, controlsLocked = false;
function receiptFor(id) {
  const view = globalThis.WBPLUS;
  return view?.request?.id === id ? view.request : view?.pageReceipts?.find(receipt => receipt.id === id);
}
// An opaque Magpie frame can lose both Storage and history state on a
// reload. Remember the current tab in a same-document fragment when it
// changes, so no stale URL marker can override a later tab choice.
const tabMarker = /(?:^#|&)wb-tab=([a-z-]+)$/;
function rememberTab(tab) {
  const url = new URL(location.href);
  const oldFragment = url.hash.replace(tabMarker, "");
  const hash = (oldFragment ? oldFragment + "&" : "#") + "wb-tab=" + tab;
  if (url.hash === hash) return;
  url.hash = hash;
  try { location.replace(url.href); }
  catch (e) { if (e.name !== "SecurityError") throw e; }
}
const requests = WBRequests({
  history: globalThis.history,
  wake: () => location.reload(),
  options: { get: () => magpie.options.get(), set: options => magpie.options.set(options) },
  receipt: receiptFor,
  settingsSnapshotAt: () => new Date(globalThis.WBPLUS?.generated).getTime(),
  restoreConfig: (id, at) => {
    if (configSave) return;
    const expiry = requests.expiresAt(at);
    if (Date.now() >= expiry && new Date(globalThis.WBPLUS?.generated).getTime() >= expiry) return;
    configSave = { id, at };
    watchConfigReceipt(id);
    paint();
  },
  changed: status => {
    if (requestStatus?.id !== status.id || requestStatus?.phase !== status.phase) requestCheck = undefined;
    requestStatus = status;
    renderRequest();
    if (controlsLocked !== requests.locked()) {
      controlsLocked = requests.locked();
      for (const button of document.querySelectorAll("[data-action]")) button.disabled = controlsLocked;
      paint();
    }
  }
});

function renderRequest() {
  if (!requestStatus) return;
  const { action, phase, detail } = requestStatus;
  const [title, baseHint] = ({
    submitting: ["正在提交…", "正在与 Magpie 交接请求。"],
    awaiting: ["已提交，等待后台接收…", "正在等候这次请求的回执。"],
    unknown: ["执行状态待确认", detail ? `后台返回错误：${detail}。请核对执行记录。` : "任务可能已经开始，请先查看记录，不要重复执行。"],
    expired: ["旧请求已过期，结果待确认", "请先核对原任务的执行记录，再决定是否发起新任务。"],
    accepted: ["后台已接收", "请在执行记录中查看任务进度。"],
    rejected: ["后台已拒绝", `${detail}。本次投递未创建任务。`],
    "not-submitted": ["尚未提交", detail || "读取设置失败，本次没有写入请求。"]
  })[phase];
  const hint = action === "relogin" ? ({
    submitting: "正在与 Magpie 交接登录请求。",
    awaiting: "等待后台接收这次登录请求。",
    unknown: "无法确认是否已启动登录，请查看登录状态或 Magpie 供应商页，不要重复发起。",
    expired: "旧登录请求已过期，请先核对 Magpie 供应商页。",
    accepted: "已交给 Magpie，请查看登录状态；这不代表登录成功。",
    rejected: `${detail}。本次重登未启动。`,
    "not-submitted": baseHint
  })[phase] : baseHint;
  $("request-status").hidden = false;
  $("request-status").dataset.phase = phase;
  $("request-title").textContent = `${names[action] || action}：${title}`;
  const check = requestCheck?.result;
  $("request-check").disabled = check === "checking";
  let message = hint;
  if (check === "checking") message = "正在检查后台状态…";
  else if (check === "failed" || snapshotFailed) message = "暂时无法读取最新快照。显示的是上次状态，请稍后再检查。";
  else if (check === "checked") {
    message = action !== "relogin" && ["awaiting", "unknown"].includes(phase) && !detail
      ? "已检查，暂未收到这次任务的回执。请先查看执行记录。" : `已检查。${hint}`;
  }
  $("request-hint").textContent = message;
}

let syncPending, syncEdited = false, syncChoicesKey, syncClearing = false;
// The snapshot is not the identity of the document that loaded it.
const build = location.href ? new URL(location.href).searchParams.get("wb-build") : null;
const upgradeHint = "后台是旧版本，请重启电脑后重试。独立安装请重新运行新版安装脚本。";
const saveButton = $("save-settings");
let blocked = "", saving = false, settingsRestored = false, configSave, lastBoardKey;
const waitingConfig = () => !!configSave && !configSave.expired;
const saveDisabled = () => !settingsRestored || saving || !!blocked || !!syncPending || waitingConfig();
function watchConfigReceipt(id, uncertain = false) {
  if (configSave?.id !== id) return;
  const unknown = "未确认设置保存结果。请等待回执，或在旧请求过期后刷新侧栏核对。";
  saveNote(uncertain ? unknown : "已提交，等待后台保存…", uncertain);
  if (!uncertain) setTimeout(() => {
    if (configSave?.id === id && !configSave.expired) saveNote(unknown, true);
  }, 30_000);
  // Only a fresh snapshot after expiry establishes the baseline for another
  // save. Never guess which fields an earlier, unresolved write applied.
  setTimeout(() => {
    if (configSave?.id === id && !configSave.expired) saveNote("旧请求已过期。等待后台最新设置后可以重试。", true);
  }, Math.max(0, requests.expiresAt(configSave.at) - Date.now()));
}

function note(text, bad) { $("note").textContent = text; $("note").className = bad ? "note bad" : "note"; $("note").hidden = !text; }
function showGithubAddress() {
  $("github-fallback").hidden = false;
  const address = $("github-address");
  address.focus();
  address.select();
}

async function openGithub() {
  $("github-fallback").hidden = true;
  // Browser-hosted pages cannot open new tabs from Magpie's sandbox.
  // Windows WebView uses the reserved wails.localhost host instead.
  if (!/^https?:$/.test(location.protocol) || location.hostname === "wails.localhost") {
    try { await ask("open-github"); }
    catch { note(""); showGithubAddress(); }
    return;
  }
  try {
    await globalThis.navigator.clipboard.writeText($("github-address").value);
    note("GitHub 地址已复制，请在浏览器中打开。");
  } catch { note(""); showGithubAddress(); }
}
const saveHint = "保存后由 Magpie 重载插件交给后台服务。";
function saveNote(text, bad) {
  const status = $("save-status");
  if (!status) return;
  status.textContent = text || saveHint;
  status.classList.toggle("bad", !!bad);
}

function syncRequestId() {
  // getRandomValues is available even if the host's sandbox is not a secure context.
  const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(........)(....)(....)(....)/, "$1-$2-$3-$4-");
}

function updateSchedPill(view) {
  const pill = $("sched-pill");
  if (!pill) return;
  if (!view?.today?.slots) { pill.hidden = true; return; }
  pill.hidden = false;
  const anyOn = view.enabled !== false || (view.intl?.accounts && view.intlEnabled !== false);
  const next = view.today.next;
  pill.className = anyOn ? "sched-pill" : "sched-pill paused";
  pill.textContent = !anyOn ? "定时已暂停" : next ? `定时运行中 · 下次 ${next.runAt || next.at}` : "定时运行中 · 今日已完成";
}

function paintView(view, status, canSave) {
  WBBoard.showVersion($("plugin-version"), view?.version);
  $("state").textContent = status.state;
  updateSchedPill(view);
  for (const node of document.querySelectorAll(".intl-only")) node.hidden = !view?.intl?.accounts;
  $("cn-state").textContent = view ? `· 定时${view.enabled ? "已开启" : "已暂停"}` : "";
  $("intl-state").textContent = view ? `· 定时${view.intlEnabled ? "已开启" : "已暂停"}` : "";

  const now = Date.now(), boardKey = WBBoard.renderKey(view, now, requests.locked());
  if (!boardKey || boardKey !== lastBoardKey) {
    WBBoard.render($("board"), view, now, {
      requestLocked: requests.locked,
      onSchedule: (intl, on) => ask(intl ? (on ? "intl-on" : "intl-off") : (on ? "resume" : "pause")).catch(e => note(`提交失败：${e.message}`, true)),
      onTask: (account, task) => ask("task", { task, accounts: [account] }),
      onQueue: accounts => ask("tasks", { accounts }),
      onRunAction: (action, accounts) => ask(action, accounts ? { accounts } : {}),
      onRefresh: () => ask("refresh"),
      onUsageHistory: range => ask("usage-history", range),
      onRelogin: canSave ? (realm, account, noOpen) => ask("relogin", { realm, account, noOpen }) : undefined,
      onPauseAccount: (account, paused) => ask(paused ? "pause-tasks" : "resume-tasks", { accounts: [account] }),
      onPauseAccounts: (accounts, paused) => ask(paused ? "pause-tasks" : "resume-tasks", { accounts }),
      onConfig: config => ask("config", { config }).then(() => "已提交，等待后台保存"),
      onRetry: job => ask("retry", { job }),
      onCancel: job => ask("cancel", { job }),
      onOpenSettings: () => settings(true),
      onTabChange: rememberTab
    });
    lastBoardKey = boardKey;
  }

  const saved = configSave && receiptFor(configSave.id);
  if (saved) {
    const open = !$("settings").hidden;
    if (saved.ok && canSave) {
      const baseline = (!configSave.expired && configSave.config) || initialSettings;
      reconcileSettings(view, baseline);
    } else if (!saved.ok && open && configSave.config) edited = true;
    configSave = undefined;
    saveNote(saved.ok ? "已保存设置。" : `保存失败：${saved.error}`, !saved.ok);
  }
  if (!saved && waitingConfig() && canSave) {
    const expiry = requests.expiresAt(configSave.at);
    if (Date.now() >= expiry && new Date(view.generated).getTime() >= expiry) {
      // An old unconfirmed write can no longer be applied. Keep the draft,
      // but use actual settings from a post-expiry snapshot for any retries.
      configSave.expired = true;
      reconcileSettings(view, initialSettings);
      saveNote("尚未确认旧保存结果；已核对后台当前设置，可以重试。", true);
    }
  }
  if (canSave) fill(view);
  else {
    edited = false;
    initialSettings = undefined;
    fillTimes(view, syncForm, true);
  }
  fillSync(view?.sync);
  const done = pending && receiptFor(pending);
  if (done) {
    pending = null;
    if (done.action === "open-github") {
      note("");
      if (!done.ok) showGithubAddress();
    }
    else note(done.ok ? `${names[done.action] || done.action}：已交给后台服务` : `${names[done.action] || done.action}：${done.error}`, !done.ok);
  }
}

function paint() {
  const view = globalThis.WBPLUS, previous = blocked, status = WBBoard.serviceStatus(view);
  requests.receive();
  blocked = status.blocked
    ?? (!view.version || view.handoff === "old" || !view.settings || !WBBoard.hasScheduleFields(view.schedules, view.intlSchedules) ? upgradeHint : "");
  try { paintView(view, status, !blocked); }
  catch (error) {
    console.error("[workbuddy-plus]", error);
    blocked ||= "无法显示后台数据，请刷新后重试。";
  }
  saveButton.disabled = saveDisabled();
  // Only with no service to act on. A summary cannot be disabled, so each menu is made inert as a whole.
  for (const control of document.querySelectorAll(".header-actions details, .header-actions button")) control.inert = status.hold === true;
  if (blocked) {
    // The reason the plugin wrote is shown as it is; it already says what to do next.
    // With no snapshot yet nothing is known, so no warning is raised: the service may just be starting.
    if (status.notice) note(status.notice, status.hint === false);
    else if (view) note(blocked, true);
    else if (previous) note("");
    saveNote(blocked === upgradeHint ? "后台升级后才能保存设置。" : blocked, true);
  } else if (previous) {
    if ($("note").textContent === previous) note("");
    saveNote("");
  }
}

const syncHints = {
  off: "本机不发布或接收账号。定时按原设置运行。",
  master: "本机发布所选账号，其他设备自动接收。",
  follower: "本机接收主机发布的账号，不覆盖本机登录，也不运行 Plus 定时。",
  unavailable: "无法读取本机的同步设置。"
};
const syncSection = $("sync-settings"), syncForm = $("settings-form");
const syncRoles = syncSection?.querySelectorAll('input[name="sync-role"]') || [];
const syncRole = () => [...syncRoles].find(input => input.checked)?.value;
const syncPicks = () => [...($("sync-accounts")?.querySelectorAll("input:checked") || [])].map(input => input.value);
const syncPickInputs = () => [...$("sync-accounts").querySelectorAll('input[type="checkbox"]')];
const syncSelectAll = $("sync-select-all");

function paintSyncPicks() {
  const inputs = syncPickInputs(), count = inputs.filter(input => input.checked).length;
  syncSelectAll.hidden = $("sync-pick-summary").hidden = inputs.length === 0;
  syncSelectAll.textContent = inputs.length && count === inputs.length ? "取消全选" : "全选";
  const status = $("sync-pick-count"), text = `已选 ${count} / ${inputs.length}`;
  if (status.textContent !== text) status.textContent = text;
}

function paintSyncRole(role) {
  $("sync-role-hint").textContent = syncHints[role] || syncHints.unavailable;
  $("sync-account-row").hidden = role !== "master";
  $("sync-actions").hidden = !role || role === "off" || role === "unavailable";
  $("sync-switch-master").hidden = role !== "follower";
  $("sync-switch-hint").hidden = role !== "follower";
}

function paintSyncActions(sync) {
  const role = sync?.role, off = !role || role === "off" || role === "unavailable";
  const supports = sync?.actions || {}, pending = !!syncPending, busy = syncPending?.kind === "now";
  const now = $("sync-now");
  now.hidden = supports.now !== true;
  now.disabled = off || syncEdited || pending || !!blocked || now.hidden;
  now.setAttribute("aria-busy", String(busy));
  now.textContent = busy ? "同步中…" : "立即同步";
  now.title = off ? "先选择主机或从机" : syncEdited ? "先保存账号同步设置" : "按已保存的角色立即同步一次";
  const master = role === "master";
  const canClear = master && supports.clear === true && Array.isArray(sync?.picks) && sync.picks.length > 0;
  const clear = $("sync-clear");
  clear.hidden = !canClear;
  clear.disabled = !canClear || syncEdited || pending || !!blocked;
  const cleared = master && sync?.code === "cleared";
  const hint = $("sync-clear-hint");
  hint.hidden = !(cleared || (canClear && syncEdited));
  hint.textContent = cleared ? "共享账号已清空。重新勾选账号并保存可恢复共享。" : "请先保存账号勾选，再清除共享。";
  $("sync-clear-confirm-panel").hidden = !syncClearing;
  $("sync-actions").hidden = off || (now.hidden && $("sync-switch-master").hidden);
  saveButton.disabled = saveDisabled() || pending;
}

function syncWhen(ms) {
  const label = WBBoard.when(ms);
  return new Date(ms).toDateString() === new Date().toDateString() ? `今天 ${label.split(" ").at(-1)}` : label;
}

function paintSyncDevices(sync) {
  const snapshot = sync.snapshot, devices = sync.devices || [];
  const details = $("sync-snapshot");
  const owner = snapshot?.local ? "本机" : snapshot?.name;
  const lease = snapshot ? snapshot.online ? `当前主机是${owner}，租约至 ${syncWhen(snapshot.until)}。第 ${snapshot.generation} 代快照。`
    : `上次主机是${owner}，租约已到期。第 ${snapshot.generation} 代快照。` : "";
  details.textContent = lease + (sync.applied ? `本机已应用第 ${sync.applied} 代。` : "");
  details.hidden = !details.textContent;
  $("sync-device-row").hidden = !["master", "follower"].includes(sync.role);
  const hint = $("sync-device-hint");
  hint.textContent = sync.heartbeatFailed ? "本机未能上报心跳，其他设备可能看不到本机。"
    : sync.devicesUnavailable || sync.code === "failed" ? "暂时无法读取全部设备状态，本机会重试。"
    : devices.length ? "" : "暂未发现同步设备。";
  hint.hidden = !hint.textContent;
  $("sync-devices").replaceChildren(...devices.map(device => {
    const row = document.createElement("li"), identity = document.createElement("div"), value = document.createElement("div");
    const name = document.createElement("div"), role = document.createElement("small"), online = document.createElement("div");
    row.className = "sync-device";
    name.className = "sync-device-name";
    name.textContent = device.name;
    role.textContent = [device.role === "master" ? "主机" : "从机", device.local ? "本机" : "", device.role === "follower" && device.generation ? `已应用第 ${device.generation} 代` : ""].filter(Boolean).join("，");
    identity.append(name, role);
    value.className = "sync-device-value";
    online.className = "sync-device-state";
    online.dataset.online = String(device.online);
    online.textContent = device.online ? "在线" : "离线";
    value.append(online);
    if (device.seen) {
      const time = document.createElement("time"), minutes = Math.max(0, Math.floor((Date.now() - device.seen) / 60_000));
      time.dateTime = new Date(device.seen).toISOString();
      time.title = `${device.role === "master" ? "最近续租" : "最后心跳"}：${WBBoard.when(device.seen)}`;
      time.textContent = !minutes ? "刚刚" : minutes < 60 ? `${minutes} 分钟前` : minutes < 1440 ? `${Math.floor(minutes / 60)} 小时前` : `${Math.floor(minutes / 1440)} 天前`;
      value.append(time);
    }
    row.append(identity, value);
    return row;
  }));
}

function fillSync(sync) {
  if (!syncSection) return;
  syncSection.hidden = !sync;
  if (!sync) return;
  const ack = sync.reply;
  if (syncPending?.id && ack?.id === syncPending.id) {
    const kind = syncPending.kind || "save";
    syncPending = null;
    syncClearing = false;
    if (kind === "save") { syncEdited = false; edited = false; }
    else if (kind === "clear") syncEdited = false;
    const message = ack.error
      ? kind === "clear" ? "无法清除共享账号，请刷新后重试。"
        : kind === "now" ? "无法立即同步，请刷新后重试。"
          : ack.error === "empty" ? "请至少选择一个要共享的账号。"
            : "无法保存账号同步设置，请刷新账号后重试。"
      : kind === "clear" ? "已清除共享账号。请保持同步开启，直到所有设备都同步过。"
        : kind === "now" ? "已提交立即同步。"
          : "已保存账号同步设置。";
    saveNote(message, !!ack.error);
  }
  for (const input of syncRoles) {
    input.disabled = !sync.target;
    if (!syncEdited) input.checked = input.value === sync.role;
  }
  const list = $("sync-accounts"), choices = sync.choices || [], key = JSON.stringify([choices, sync.picks]);
  if (!syncEdited && syncChoicesKey !== key) {
    syncChoicesKey = key;
    list.replaceChildren(...choices.map(account => {
      const label = document.createElement("label"), input = document.createElement("input"), name = document.createElement("span"), type = document.createElement("small");
      label.className = "sync-account";
      input.type = "checkbox";
      input.value = account.id;
      input.checked = sync.picks.includes(account.id);
      name.textContent = account.name;
      if (account.kind === "enterprise" || account.kind === "api") {
        const kind = document.createElement("small");
        kind.textContent = account.kind === "enterprise" ? " 企业" : " API Key";
        name.append(kind);
      }
      type.textContent = account.realm === "intl" ? "国际版" : "国内版";
      label.append(input, name, type);
      return label;
    }));
    if (!choices.length) {
      const empty = document.createElement("p");
      empty.className = "hint";
      empty.textContent = "没有可共享的账号。请先在 Magpie 登录或添加 WorkBuddy API Key。";
      list.append(empty);
    }
    paintSyncPicks();
  }
  paintSyncRole(syncRole());
  $("sync-switch-master").disabled = !sync.target || !choices.length;
  const code = sync.code;
  const [title, hint, tone] = ({
    off: ["未启用", "", ""],
    unavailable: ["无法读取同步设置", "", "warn"],
    waiting: sync.role === "follower" ? ["等候主机发布", "主机发布后，本机会自动接收账号。", ""] : ["正在等候发布", "", ""],
    published: [`已发布 ${sync.count} 个账号`, "", "ok"],
    received: [`已接收 ${sync.count} 个账号${sync.skipped ? `，跳过 ${sync.skipped} 个` : ""}`, sync.skipped ? "已在本机登录的账号未被覆盖。" : "", sync.skipped ? "warn" : "ok"],
    cleared: sync.role === "follower" ? ["主机已清除共享", "本机已移除由同步导入的账号。", "warn"]
      : ["已清除共享", "从机会在下次同步时移除导入的账号。保持同步开启，直到所有设备都同步过，再关闭同步。", "warn"],
    unconfigured: ["未配置可用的同步存储", "请在 Magpie 的同步设置中检查 GitHub、WebDAV 或 S3 和同步口令。", "warn"],
    missing: ["找不到要共享的账号", "请检查主机登录状态，或重新选择共享账号。", "warn"],
    "other-master": ["已有其他主机", "请先在原主机关闭同步，等候旧主机停止发布后再试。", "warn"],
    failed: ["同步失败", "请检查 Magpie 的同步配置、存储权限与网络；本机会重试。", "warn"]
  })[code] || ["未启用", "", ""];
  $("sync-result").dataset.tone = tone;
  $("sync-result-title").textContent = title;
  $("sync-result-hint").textContent = hint;
  $("sync-result-hint").hidden = !hint;
  const time = $("sync-result-time");
  time.hidden = !sync.at;
  if (sync.at) { time.dateTime = new Date(sync.at).toISOString(); time.textContent = syncWhen(sync.at); }
  paintSyncDevices(sync);
  paintSyncActions(sync);
}
if (syncSection) {
  const editSync = () => {
    syncEdited = true;
    syncClearing = false;
    paintSyncRole(syncRole());
    paintSyncPicks();
    paintSyncActions(globalThis.WBPLUS?.sync);
  };
  syncSection.addEventListener("change", editSync);
  syncSelectAll.onclick = () => {
    const inputs = syncPickInputs();
    if (!inputs.length) return;
    const checked = inputs.some(input => !input.checked);
    for (const input of inputs) input.checked = checked;
    editSync();
  };
  $("sync-switch-master").onclick = () => {
    const master = [...syncRoles].find(input => input.value === "master");
    master.click();
    master.focus();
  };
  $("sync-clear").onclick = () => {
    if (blocked || syncPending || syncEdited) return;
    const sync = globalThis.WBPLUS?.sync;
    if (!sync?.target) return;
    syncClearing = true;
    paintSyncActions(sync);
    $("sync-clear-cancel").focus();
  };
  $("sync-clear-cancel").onclick = () => {
    syncClearing = false;
    paintSyncActions(globalThis.WBPLUS?.sync);
    $("sync-clear").focus();
  };
  $("sync-clear-confirm").onclick = async () => {
    if (blocked || syncPending || syncEdited) return;
    const sync = globalThis.WBPLUS?.sync;
    if (!sync?.target) return;
    const id = syncRequestId(), at = Date.now();
    syncClearing = false;
    syncPending = { id, kind: "clear" };
    saveNote("正在清除共享…");
    paintSyncActions(sync);
    try {
      await sendOptions({ syncRequest: { id, at, target: sync.target, role: "master", picks: [], clear: true } });
    } catch (e) {
      syncPending = null;
      saveNote(`提交失败：${e.message}`, true);
      paintSyncActions(sync);
      return;
    }
    setTimeout(reload, 2000);
    setTimeout(() => {
      if (syncPending?.id === id) {
        syncPending = null;
        saveNote("还没收到 Magpie 的清除结果，可以重试。", true);
        paintSyncActions(globalThis.WBPLUS?.sync);
      }
    }, 120_000);
  };
  $("sync-now").onclick = async () => {
    if (blocked || syncPending || syncEdited) return;
    const sync = globalThis.WBPLUS?.sync;
    if (!sync?.target || !["master", "follower"].includes(sync.role)) return;
    const id = syncRequestId(), at = Date.now();
    syncPending = { id, kind: "now" };
    saveNote("正在请求同步…");
    paintSyncActions(sync);
    try { await sendOptions({ syncRequest: { id, at, target: sync.target, now: true } }); }
    catch (e) {
      syncPending = null;
      saveNote(`提交失败：${e.message}`, true);
      paintSyncActions(sync);
      return;
    }
    setTimeout(reload, 2000);
    setTimeout(() => {
      if (syncPending?.id === id) {
        syncPending = null;
        saveNote("还没收到 Magpie 的同步结果，可以重试。", true);
        paintSyncActions(globalThis.WBPLUS?.sync);
      }
    }, 120_000);
  };
}

const kinds = ["daily", "tasks", "sweep", "night"], intlKinds = ["daily", "web"];
let edited = false, initialSettings;
const navEditor = WBBoard.navigationOrderEditor?.($("nav-order-settings"), () => { edited = true; });
function fillTimes(view, form, readOnly) {
  const fillTime = (name, times) => {
    const input = form.elements[name];
    input.value = Array.isArray(times) ? times.join(", ") : "";
    input.readOnly = readOnly;
  };
  for (const k of kinds) fillTime(k, view?.schedules?.[k]);
  for (const k of intlKinds) fillTime(`intl-${k}`, view?.intlSchedules?.[k]);
}
function snapshotSettings(view) {
  const s = view.settings;
  const times = (keys, plan) => Object.fromEntries(keys.map(k => [k, WBBoard.scheduleTimes((plan?.[k] || []).join(", "))]));
  return {
    schedules: times(kinds, view.schedules), intlSchedules: times(intlKinds, view.intlSchedules),
    ...(navEditor ? { navOrder: WBBoard.navOrder(s.navOrder) } : {}),
    intlCheckin: s.intlCheckin === true, intlWebModel: s.intlWebModel || "auto", intlWeb: s.intlWeb !== false,
    campaignApp: s.campaignApp === true, skillShare: s.skillShare !== false, buddyAuto: s.buddyAuto === true,
    spread: Number(s.spread || 0), timezone: (s.timezone || "").trim(), proxy: (s.proxy || "").trim(),
    ...(syncForm.elements.intlProxy ? { intlProxy: (s.intlProxy || "").trim() } : {})
  };
}

function reconcileSettings(view, baseline) {
  const open = !$("settings").hidden;
  const draft = open && edited && baseline ? WBBoard.settingsChanges(baseline, readSettings(syncForm)) : {};
  fill(view, draft);
  edited = open && Object.keys(draft).length > 0;
}

function fill(view, draft) {
  if (!view?.settings || (!draft && (edited || (waitingConfig() && configSave.config)))) return;
  const form = syncForm, saved = snapshotSettings(view), settings = { ...saved, ...draft };
  fillTimes(settings, form, false);
  navEditor?.load(settings.navOrder);
  const pick = form.elements["intl-model"], wanted = settings.intlWebModel, host = $("intl-model-pick");
  const wasOpen = host.firstChild?.open === true;
  if (!wasOpen || pick.value !== wanted) {
    pick.value = wanted;
    const picker = WBBoard.picker(pick, WBBoard.modelChoices(view.models?.intl?.models, wanted), () => { edited = true; });
    if (wasOpen) picker.open = true;
    host.replaceChildren(picker);
  }
  if (form.elements["intl-checkin"]) form.elements["intl-checkin"].checked = settings.intlCheckin;
  form.elements["intl-web-on"].checked = settings.intlWeb;
  form.elements["campaign-app"].checked = settings.campaignApp;
  form.elements["skill-share"].checked = settings.skillShare;
  form.elements["buddy-auto"].checked = settings.buddyAuto;
  form.elements.spread.value = settings.spread;
  form.elements.timezone.value = settings.timezone;
  form.elements.proxy.value = settings.proxy;
  if (form.elements.intlProxy) form.elements.intlProxy.value = settings.intlProxy;
  initialSettings = saved;
}
$("settings-form").oninput = $("settings-form").onchange = () => { edited = true; };

function settings(open) {
  document.body.classList.toggle("in-settings", open);
  $("settings").hidden = !open;
  if (!open) {
    syncClearing = false;
    $("sync-clear-confirm-panel").hidden = true;
    if (edited) { edited = false; if (!blocked) fill(globalThis.WBPLUS); }
    if (syncEdited && !syncPending) { syncEdited = false; syncChoicesKey = undefined; fillSync(globalThis.WBPLUS?.sync); }
    if (!blocked) saveNote("");
  }
  (open ? $("close-settings") : $("open-settings")).focus();
}
$("open-settings").onclick = () => settings(true);
$("close-settings").onclick = () => settings(false);
if ($("sched-pill")) $("sched-pill").onclick = () => { settings(false); WBBoard.goTab("schedule"); };

const sendOptions = changes => requests.send(changes);

async function ask(action, extra = {}, id = syncRequestId(), at = Date.now()) {
  if (blocked && (requests.isJob(action) || ["config", "pause", "resume", "intl-on", "intl-off", "pause-tasks", "resume-tasks"].includes(action))) throw new Error(blocked);
  if (requests.locked()) throw new Error("请先确认上一次请求的状态");
  await sendOptions({ request: { id, action, at, ...extra } });
  if (!requests.isJob(action)) {
    pending = id;
    pendingAt = at;
    note(action === "open-github" ? "正在打开 GitHub…" : `${names[action]}：已提交，等待 Magpie 重载插件…`);
  }
  setTimeout(reload, 2000);
}

function readSettings(form) {
  const { scheduleTimes } = WBBoard, fields = form.elements;
  return {
    schedules: Object.fromEntries(kinds.map(k => [k, scheduleTimes(fields[k].value)])),
    intlSchedules: Object.fromEntries(intlKinds.map(k => [k, scheduleTimes(fields[`intl-${k}`].value)])),
    ...(navEditor ? { navOrder: navEditor.value() } : {}),
    ...(fields["intl-checkin"] ? { intlCheckin: fields["intl-checkin"].checked } : {}),
    intlWebModel: fields["intl-model"].value || "auto", intlWeb: fields["intl-web-on"].checked,
    campaignApp: fields["campaign-app"].checked, skillShare: fields["skill-share"].checked, buddyAuto: fields["buddy-auto"].checked,
    spread: Number(fields.spread.value || 0), timezone: fields.timezone.value.trim(), proxy: fields.proxy.value.trim(),
    ...(fields.intlProxy ? { intlProxy: fields.intlProxy.value.trim() } : {})
  };
}

// Magpie's iframe allows scripts but blocks native form submission.
saveButton.onclick = async () => {
  const form = syncForm;
  if (saveDisabled() || !initialSettings) return;
  if (!form.reportValidity()) return;
  const config = readSettings(form);
  const bad = [...Object.values(config.schedules), ...Object.values(config.intlSchedules)].flat().find(t => !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t));
  if (bad) return saveNote(`时间「${bad}」不对，应为 HH:MM，例如 09:00`, true);
  if (config.intlProxy && config.intlProxy !== "direct" && !/^https?:\/\//.test(config.intlProxy)) return saveNote("国际版代理需要 http:// 或 https:// 地址，或留空 / direct", true);
  const sync = globalThis.WBPLUS?.sync, role = syncRole(), picks = role === "master" ? syncPicks() : [];
  const syncChanged = syncEdited && sync?.target && (role !== sync.role || picks.slice().sort().join("\0") !== sync.picks.slice().sort().join("\0"));
  if (syncChanged && role === "master" && !picks.length) return saveNote("请至少选择一个要共享的账号。", true);
  const changes = WBBoard.settingsChanges(initialSettings, config);
  saving = saveButton.disabled = true;
  saveNote("正在保存…");
  try {
    if (syncChanged) {
      const id = syncRequestId(), at = Date.now();
      syncPending = { id, kind: "save" };
      await sendOptions({ ...(Object.keys(changes).length ? { request: { id, action: "config", at, config: changes } } : {}), syncRequest: { id, at, target: sync.target, role, picks } });
      setTimeout(reload, 2000);
      setTimeout(() => {
        if (syncPending?.id === id) {
          syncPending = null;
          saveNote("还没收到 Magpie 的保存结果，可以重试。", true);
          paintSyncActions(globalThis.WBPLUS?.sync);
        }
      }, 120_000);
    } else {
      const id = syncRequestId();
      const at = Date.now();
      configSave = { id, config, at };
      await ask("config", { config: changes }, id, at);
      watchConfigReceipt(id);
    }
  }
  catch (e) {
    syncPending = null;
    // A timed-out write is not proof it failed. Keep the ID for a real
    // receipt; a definitely rejected preflight, in contrast, wrote nothing.
    if (configSave && e.uncertainWrite) watchConfigReceipt(configSave.id, true);
    else {
      configSave = undefined;
      saveNote(`提交失败：${e.message}`, true);
    }
  }
  finally { setTimeout(() => { saving = false; saveButton.disabled = saveDisabled(); }, 3000); }
};

function canReloadForUpgrade() {
  return requests.canUpgrade() && $("settings").hidden && !saving && !waitingConfig() && !syncPending
    && (!pending || Date.now() >= requests.expiresAt(pendingAt));
}

function reload(allowUpgrade = true, check, complete) {
  const upgrade = allowUpgrade && canReloadForUpgrade();
  const before = globalThis.WBPLUS;
  const script = document.createElement("script");
  script.src = `data.js?t=${Date.now()}`;
  let timeout;
  function finish(failed) {
    clearTimeout(timeout);
    script.remove();
    snapshotFailed = failed;
    if (check && requestCheck === check) check.result = failed ? "failed" : "checked";
    complete?.();
  }
  script.onerror = () => {
    if (!script.isConnected) return;
    finish(true);
    renderRequest();
  };
  script.onload = () => {
    if (!script.isConnected) return;
    if (globalThis.WBPLUS === before) return script.onerror();
    finish(false);
    const nextBuild = globalThis.WBPLUS?.build;
    if (nextBuild && nextBuild !== build && upgrade && canReloadForUpgrade()) {
      const url = new URL(location.href);
      // A snapshot can update independently of the cached Magpie document.
      url.searchParams.set("wb-build", nextBuild);
      try { return location.replace(url.href); }
      catch (e) { if (e.name !== "SecurityError") throw e; }
    }
    paint();
    renderRequest();
  };
  document.head.append(script);
  if (check || complete) timeout = setTimeout(script.onerror, 5_000);
}

const menus = [...document.querySelectorAll("details.run-menu")];
WBBoard.keepHeaderMenusInBounds(menus);
document.addEventListener("click", event => { for (const m of menus) if (!m.contains(event.target)) m.open = false; });
document.addEventListener("keydown", event => { if (event.key !== "Escape") return; if (!$("settings").hidden && !menus.some(m => m.open) && !document.querySelector(".wb-pick[open]")) return settings(false); for (const m of menus) if (m.open) { m.open = false; m.querySelector("summary").focus(); } });

for (const button of document.querySelectorAll("[data-action]")) button.onclick = async () => {
  const action = button.dataset.action;
  for (const m of menus) m.open = false;
  button.disabled = true;
  try {
    if (action === "open-github") await openGithub();
    else await ask(action);
  } catch (e) { note(`提交失败：${e.message}`, true); }
  finally { button.disabled = requests.locked(); }
};

$("request-check").onclick = () => {
  requestCheck = { result: "checking" };
  renderRequest();
  reload(false, requestCheck);
};
$("request-records").onclick = () => {
  if (!$("settings").hidden) settings(false);
  WBBoard.showRecords();
};

WBBoard.goTab(location.hash?.match(tabMarker)?.[1]);
paint();
requests.restore().finally(() => { settingsRestored = true; saveButton.disabled = saveDisabled(); });
// The first snapshot may not exist yet, or may not include account data.
// Check this local file sooner during startup; never ask the backend to refresh.
const firstPaintDeadline = Date.now() + 20_000;
function scheduleSnapshotPoll() {
  const view = globalThis.WBPLUS;
  const delay = !view?.at && !view?.fault && Date.now() < firstPaintDeadline ? 1_000 : 15_000;
  setTimeout(() => reload(true, undefined, scheduleSnapshotPoll), delay);
}
scheduleSnapshotPoll();
