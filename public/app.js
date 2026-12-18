const $ = id => document.getElementById(id);
const scheduleNames = { daily: "活跃 / 旅行 / 连登福利", tasks: "成长任务", sweep: "补领清扫", night: "夜猫子任务" };
const intlNames = { daily: "连登活跃 / 连登福利", web: "网页会话（每日活跃奖励）" };
const upgradeHint = "后台是旧版本，请重启电脑后重试。独立安装请重新运行新版安装脚本。";
const saveButton = $("config-form").querySelector('button[type="submit"]');
saveButton.disabled = true;

let current, initialSettings, modelField = null, compatibility = "", lastAccountsKey, lastBoardKey;
const navEditor = WBBoard.navigationOrderEditor?.($("nav-order-settings"));
const selected = new Set(), accountChecks = new Map();
function element(tag, text, className) { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; }
async function api(path, body) {
  const response = await fetch(path, { method: body === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json", "X-WorkBuddy-Plus": "1" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error); return result;
}
function failure(error) { $("error").textContent = error.message; $("error").hidden = false; }
function saveStatus(text, bad) { const status = $("saved"); status.textContent = text; status.classList.toggle("bad", !!bad); }
function compatible(view) {
  const [major, minor] = String(view?.version).split(".").map(Number);
  // Before v0.8.0 /api/config replaced the whole file instead of merging changes.
  return (major > 0 || (major === 0 && minor >= 8)) &&
    Array.isArray(view.accounts) && WBBoard.hasScheduleFields(view.config?.schedules, view.intlSchedules);
}
async function save(config) {
  if (!current) throw new Error("还没有读到后台状态，请稍等再试");
  if (!compatible(current)) throw new Error(upgradeHint);
  await api("/api/config", config);
  await refresh();
}

function fillTimes(host, names, prefix, schedules, readOnly) {
  $(host).replaceChildren(...Object.entries(names).map(([key, name]) => {
    const label = element("label", name), input = element("input"), times = schedules?.[key];
    input.name = prefix + key; input.value = Array.isArray(times) ? times.join(", ") : ""; input.placeholder = "HH:MM, HH:MM";
    input.readOnly = readOnly;
    label.append(input);
    return label;
  }));
}

function updateScopeNote() {
  const noteEl = $("run-scope-note");
  if (!noteEl) return;
  noteEl.textContent = selected.size
    ? `当前已勾选 ${selected.size} 个账号，立即执行将只针对这些账号。`
    : "将作用于全部已启用账号；可在「定时与记录」勾选指定账号。";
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

function toggleSettings(open) {
  document.body?.classList?.toggle("in-settings", open);
  const panel = $("settings");
  if (panel) panel.hidden = !open;
  if (navEditor && initialSettings) initialSettings.navOrder = navEditor.load(current?.config?.navOrder);
  (open ? $("close-settings") : $("open-settings"))?.focus?.();
}

async function refresh() {
  current = await api("/api/status");
  const blocked = !compatible(current), config = current?.config;
  const rows = Array.isArray(current?.accounts) ? current.accounts : [];
  const hasIntl = rows.some(a => a.realm === "intl");
  $("intl-fields").hidden = $("intl-conversation").hidden = !hasIntl;
  $("cn-state").textContent = `· 定时${config?.enabled && !current.syncPaused ? "已开启" : "已暂停"}`;
  $("intl-state").textContent = `· 定时${config?.intlEnabled && !current.syncPaused ? "已开启" : "已暂停"}`;
  if (blocked) {
    saveButton.disabled = true;
    initialSettings = undefined;
    modelField = null;
    compatibility = upgradeHint;
    failure(new Error(compatibility));
    saveStatus("后台升级后才能保存设置。", true);
  } else if (compatibility) {
    if ($("error").textContent === compatibility) $("error").hidden = true;
    compatibility = "";
    saveStatus("");
  }
  const rank = a => (a.realm === "intl" ? 2 : 0) + (a.enterprise ? 1 : 0), accounts = [...rows].sort((a, b) => rank(a) - rank(b));
  const accountsKey = JSON.stringify([blocked, accounts.map(a => [a.id, a.name, a.realm, a.enterprise, a.enabled])]);
  if (accountsKey !== lastAccountsKey) {
    lastAccountsKey = accountsKey;
    accountChecks.clear();
    $("accounts").replaceChildren();
    for (const account of accounts) {
      const row = element("div", undefined, account.realm === "intl" ? "account intl" : "account"), checkbox = element("input");
      checkbox.type = "checkbox"; checkbox.checked = selected.has(account.id); checkbox.disabled = !account.enabled;
      checkbox.setAttribute("aria-label", `选择 ${account.name}`);
      checkbox.onchange = () => { checkbox.checked ? selected.add(account.id) : selected.delete(account.id); updateScopeNote(); };
      accountChecks.set(account.id, checkbox);
      const info = element("div", undefined, "account-info"), title = element("div", account.name, "account-name"), meta = element("div");
      meta.append(element("span", account.realm === "intl" ? "国际版" : account.enterprise ? "企业" : "个人", "tag"), element("span", account.enterprise ? "无个人成长奖励" : "复用 Magpie 登录", "muted"));
      info.append(title, meta);
      const toggle = element("button", account.enabled ? "停用" : "启用");
      toggle.type = "button"; toggle.disabled = blocked;
      toggle.onclick = async () => {
        try {
          const config = { disabledAccounts: account.enabled ? [...current.config.disabledAccounts, account.id] : current.config.disabledAccounts.filter(id => id !== account.id) };
          selected.delete(account.id); updateScopeNote(); await save(config);
        } catch (e) { failure(e); }
      };
      row.append(checkbox, info, toggle); $("accounts").append(row);
    }
  } else {
    for (const [id, checkbox] of accountChecks) checkbox.checked = selected.has(id);
  }
  updateScopeNote();

  if (!initialSettings) {
    fillTimes("schedule-fields", scheduleNames, "schedule-", config?.schedules, blocked);
    fillTimes("intl-schedule-fields", intlNames, "intl-", current?.intlSchedules, blocked);
    if (blocked) return;
    const model = $("intl-model-pick"), pick = element("input"), wanted = config.intlWebModel || "auto";
    pick.type = "hidden"; pick.name = "intl-model"; pick.value = wanted;
    model.replaceChildren(pick, WBBoard.picker(pick, WBBoard.modelChoices(current.intlModels, wanted)));
    modelField = { host: model, pick, count: (current.intlModels || []).length };
    WBBoard.zonePicker($("config-form"), config.timezone, current.magpieTimezone);
    $("config-form").elements.proxy.value = config.proxy || "";
    if ($("config-form").elements.intlProxy) $("config-form").elements.intlProxy.value = config.intlProxy || "";
    $("config-form").elements.spread.value = Number.isInteger(config.spread) ? config.spread : 10;
    $("config-form").elements.intlWeb.checked = config.intlWeb !== false;
    $("config-form").elements.campaignApp.checked = config.campaignApp === true;
    $("config-form").elements.skillShare.checked = config.skillShare !== false;
    navEditor?.load(config.navOrder);
    initialSettings = readSettings($("config-form"));
    saveButton.disabled = false;
  }
  if (!blocked && initialSettings && $("config-form").elements.timezone.value === initialSettings.timezone) {
    WBBoard.zonePicker($("config-form"), config.timezone, current.magpieTimezone);
    initialSettings.timezone = config.timezone;
  }
  if (!blocked && navEditor && initialSettings && !navEditor.changed()) initialSettings.navOrder = navEditor.load(config.navOrder);
  if (modelField && (current.intlModels || []).length !== modelField.count && !modelField.host.lastChild.open) {
    modelField.count = (current.intlModels || []).length; modelField.host.lastChild.remove();
    modelField.host.append(WBBoard.picker(modelField.pick, WBBoard.modelChoices(current.intlModels, modelField.pick.value)));
  }
}

async function board(view) {
  view = view || await api("/api/board");
  WBBoard.showVersion($("plugin-version"), view.version);
  const jobs = view.jobs || [], currentIds = new Set(jobs.map(job => job.id));
  view = { ...view, jobs: [...jobs, ...(current?.jobs || []).filter(job => !currentIds.has(job.id))] };
  updateSchedPill(view);
  const now = Date.now(), boardKey = WBBoard.renderKey(view, now);
  if (!boardKey || boardKey !== lastBoardKey) {
    WBBoard.render($("board"), view, now, {
      onSchedule: (intl, on) => save({ [intl ? "intlEnabled" : "enabled"]: on }).then(() => board()).catch(failure),
      onTask: (account, task) => api("/api/run", { actions: ["task"], accounts: [account], task }).then(() => refresh()).catch(e => { failure(e); throw e; }),
      onQueue: accounts => api("/api/run", { actions: ["tasks"], accounts }).then(() => refresh()).catch(e => { failure(e); throw e; }),
      onRunAction: (action, accounts) => action === "refresh" ? api("/api/board", { accounts: accounts || [...selected] }).then(() => refresh()) : api("/api/run", { action, accounts: accounts || [...selected] }).then(() => refresh()).catch(e => { failure(e); throw e; }),
      onRefresh: () => api("/api/board", {}).then(() => board()),
      onUsageHistory: range => api("/api/usage-history", range).then(() => board()),
      onRelogin: (realm, account, noOpen) => api("/api/relogin", { realm, account, noOpen }).then(signin => board({ ...view, signin })),
      onPauseAccount: (account, paused) => {
        const list = current?.config?.pausedAccounts || [];
        const config = { pausedAccounts: paused ? [...list, account] : list.filter(id => id !== account) };
        return save(config).then(() => refresh()).catch(e => { failure(e); throw e; });
      },
      onPauseAccounts: (accounts, paused) => {
        const list = current?.config?.pausedAccounts || [];
        return save({ pausedAccounts: paused ? [...new Set([...list, ...accounts])] : list.filter(id => !accounts.includes(id)) });
      },
      onConfig: save,
      onRetry: id => api("/api/retry", { id }).then(refresh),
      onCancel: id => api("/api/cancel", { id }).then(refresh),
      onOpenSettings: () => toggleSettings(true)
    });
    lastBoardKey = boardKey;
  }
  $("board-state").textContent = view.refreshing ? "正在读取…" : view.at ? `余额更新于 ${WBBoard.when(view.at)}` : "";
}

$("board-refresh").onclick = () => api("/api/board", {}).then(board).catch(failure);
if ($("open-settings")) $("open-settings").onclick = () => toggleSettings(true);
if ($("close-settings")) $("close-settings").onclick = () => toggleSettings(false);
if ($("sched-pill")) $("sched-pill").onclick = () => { toggleSettings(false); WBBoard.goTab("schedule"); };

for (const item of document.querySelectorAll("[data-login]")) item.onclick = () => { $("add-menu").open = false; api("/api/login", { realm: item.dataset.login }).then(() => board()).catch(failure); };

const menus = [...document.querySelectorAll("details.run-menu")];
WBBoard.keepHeaderMenusInBounds(menus);
document.addEventListener("click", event => {
  for (const m of menus) if (!m.contains(event.target)) m.open = false;
  if ($("add-menu") && !$("add-menu").contains(event.target)) $("add-menu").open = false;
});
document.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  const openMenu = menus.find(m => m.open);
  if (openMenu) { openMenu.open = false; openMenu.querySelector("summary")?.focus(); return; }
  if ($("add-menu")?.open) { $("add-menu").open = false; $("add-menu").querySelector("summary")?.focus(); return; }
  if ($("settings") && !$("settings").hidden && !document.querySelector(".wb-pick[open]")) toggleSettings(false);
});

for (const button of document.querySelectorAll("[data-action]")) button.onclick = async () => {
  for (const m of menus) m.open = false;
  button.disabled = true; $("error").hidden = true;
  try { await api("/api/run", { action: button.dataset.action, accounts: [...selected] }); await refresh(); }
  catch (e) { failure(e); } finally { button.disabled = false; }
};

function readSettings(form) {
  const { scheduleTimes } = WBBoard, fields = form.elements;
  return {
    schedules: Object.fromEntries(Object.keys(scheduleNames).map(key => [key, scheduleTimes(fields[`schedule-${key}`].value)])),
    intlSchedules: Object.fromEntries(Object.keys(intlNames).map(key => [key, scheduleTimes(fields[`intl-${key}`].value)])),
    ...(navEditor ? { navOrder: navEditor.value() } : {}),
    intlWebModel: fields["intl-model"].value || "auto", timezone: fields.timezone.value.trim(), proxy: fields.proxy.value.trim(),
    ...(fields.intlProxy ? { intlProxy: fields.intlProxy.value.trim() } : {}),
    spread: Number(fields.spread.value || 0), intlWeb: fields.intlWeb.checked, campaignApp: fields.campaignApp.checked, skillShare: fields.skillShare.checked
  };
}

$("config-form").onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    if (compatibility) return saveStatus("后台升级后才能保存设置。", true);
    if (!initialSettings) throw new Error("还没有读到后台设置，请稍等再试");
    const config = readSettings(form), { intlProxy } = config;
    if (intlProxy && intlProxy !== "direct" && !/^https?:\/\//.test(intlProxy)) { saveStatus("国际版代理需要 http:// 或 https:// 地址，或留空 / direct", true); return; }
    saveStatus("正在保存…");
    const changes = WBBoard.settingsChanges(initialSettings, config);
    await save(changes);
    if (!compatibility) {
      initialSettings = config;
      if (navEditor) initialSettings.navOrder = navEditor.load(current?.config?.navOrder);
      if (changes.navOrder) await board();
      saveStatus("已保存");
    }
  } catch (e) { saveStatus(`保存失败：${e.message}`, true); }
};

refresh().catch(failure); board().catch(failure);
setInterval(() => refresh().catch(failure), 4000);
setInterval(() => board().catch(failure), 15000);
