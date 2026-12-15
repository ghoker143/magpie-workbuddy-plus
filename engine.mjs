import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { calendar } from "./storage.mjs";
import { specs, unreachable, buildEvent, buildEvents, growthTasks, miniProgram, dynamicExpert } from "./events.mjs";
import { subscribeStatusPath, UpstreamError } from "./client.mjs";
import { dropped } from "./network.mjs";
import { fallback, pickModel, webActivity } from "./webagent.mjs";
import { campaign } from "./campaign.mjs";
import { createSkillShare, skillShareEvents } from "./skills.mjs";

export const actions = ["all", "activity", "tasks", "sweep", "task", "travel", "buddy", "bonus", "compensation", "night", "web", "inspect"];

const finderFollow = "wb_finder_follow";

// A round whose every failure was a rate limit is deferred, not failed.
function roundError(message, errors, counts) {
  const e = new Error(message);
  e.limited = errors.length > 0 && errors.every(x => x.limited);
  if (counts?.succeeded && counts.failed) {
    e.partial = true;
    e.counts = counts;
  }
  return e;
}

// Whole days between two YYYY-MM-DD stamps, for a failure streak that spans days.
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export async function perform(action, client, context) {
  const { account, config, state, log, checkpoint } = context;
  const runCampaign = options => campaign(client, {
    poll: context.campaignPoll ?? 3000, sleep: context.campaignSleep ?? delay, observe: context.observeCampaign, ...options
  });
  const today = () => calendar(new Date(), config.timezone).day;
  const reportKey = code => `${account.id}:${code}:${today()}`;
  const daily = async (name, run) => {
    const key = `${account.id}:${name}`;
    if (state.daily[key] === today()) { log(`${{ activity: "连登活跃", web: "国际版网页会话" }[name] || name}：今天已完成`); return { skipped: true }; }
    const result = await run();
    state.daily[key] = today();
    checkpoint();
    return result;
  };
  const intl = account.realm === "intl", where = intl ? "国际版" : "国内";
  if (account.enterprise) { log("企业账号没有个人成长奖励，跳过"); return { skipped: true, reason: "enterprise" }; }
  // The mini program's own tasks are listed, accepted and claimed only as
  // a mini-program client; `mp` asks that way.
  const as = mp => mp ? { extra: miniProgram } : {};
  // Like the official Growth Plan, verify WeChat subscriptions before reading
  // the list. This can advance upstream progress: never run on read-only views.
  const verifySubscription = async () => {
    if (account.realm !== "cn") return;
    try { await client.request(subscribeStatusPath, as(true)); }
    catch (e) {
      if (e.restricted || e.limited || dropped(e) || context.signal?.aborted) throw e;
      log("关注状态核对失败，仍按上游任务列表处理");
    }
  };
  const tasks = async mp => {
    const result = await client.request("/v2/activity/growth/tasks", as(mp));
    if (!Array.isArray(result?.tasks)) throw new Error("成长任务接口缺少 tasks 列表");
    return growthTasks(result.tasks).map(t => mp ? { ...t, mp: true } : t);
  };
  const claim = async task => {
    const path = `/activity/growth/tasks/${encodeURIComponent(task.task_code)}/claim`;
    let got;
    try { got = await client.request(path, { body: {}, ...as(task.mp) }); }
    // Some mini-program tasks are claimed the ordinary way instead.
    catch (e) { if (!task.mp || e.status !== 400) throw e; got = await client.request(path, { body: {} }); }
    log(`${task.title || task.task_code}：已领奖，${got?.credit ?? 0} 积分 / ${got?.energy ?? 0} 能量`);
    return got;
  };
  const completed = task => task.accept_status === "completed" || (task.progress?.target > 0 && task.progress.current >= task.progress.target);
  // Sharing a skill is counted only after a real share channel exists. Keep
  // that channel for the day so a retry reports the same receipt, not a new channel.
  const shareSkill = async task => {
    const key = `${account.id}:skill_share:${today()}`;
    let share = state.shares?.[key];
    if (!share?.channelId) {
      share = await createSkillShare(client, account);
      state.shares ||= {};
      state.shares[key] = share;
      checkpoint();
      log("分享一个技能给好友：分享渠道已创建，等待上游计分");
    }
    await client.report(skillShareEvents(share), "desktop");
    for (let attempt = 0; attempt < 4; attempt++) {
      await delay(context.pollDelay ?? 3000, undefined, { signal: context.signal });
      const updated = (await tasks()).find(t => t.task_code === "skill_share");
      if (!updated) throw new Error("skill_share 在进度查询中消失");
      if (updated.accept_status === "claimed") {
        delete state.shares[key];
        checkpoint();
        return "done";
      }
      if (completed(updated)) {
        await claim(updated);
        delete state.shares[key];
        checkpoint();
        return "claimed";
      }
    }
    log("分享一个技能给好友：上游进度尚未落账，未领奖");
    return "open";
  };
  const progress = async task => {
    const code = task.task_code;
    if (task.accept_status === "claimed") return "done";
    if (completed(task)) return claim(task).then(() => "claimed");
    // What only a person can do (a donation, following an account, WorkBuddy
    // AI's client-only tasks) is left alone and not listed; it is still
    // claimed above once its progress is there. A task not known yet is
    // listed for a person, as before.
    if (task.intl || task.locked === true || unreachable.has(code)) return "skip";
    if (code === finderFollow) return "open";
    if (code === "skill_share" && config.skillShare === false && action !== "task") {
      log("自动分享技能已关闭；可在「任务」里手动执行");
      return "skip";
    }
    let spec = specs[code];
    if (!spec) {
      // A new expert task names its real id in jump_url; use it instead of
      // waiting for this build's static table to catch up.
      const expert = dynamicExpert(task);
      if (expert) {
        spec = { kind: "expert", expert };
        log(`${task.title || code}：已识别为专家任务，按真实 expertId 自动完成`);
      }
    }
    if (!spec) { log(`${task.title || code}：尚未适配此任务${task.jump_url ? `（${task.jump_url}）` : ""}`); return "manual"; }
    if (spec.night) {
      const hour = calendar(new Date(), config.timezone).hour;
      if (hour >= 8 && hour < 23) { log("夜猫子任务：等待 23:00–08:00 时段"); return "open"; }
    }
    if (task.accept_status === "not_accepted" && task.task_type !== "auto") {
      let accepted;
      try { accepted = await client.request("/v2/activity/growth/tasks/accept", { body: { task_codes: [code] }, ...as(task.mp) }); }
      // The mini program's tasks open one after another, a day apart.
      catch (e) { if (!task.mp || e.limited || dropped(e)) throw e; log(`${task.title || code}：还不能接取（${e.message}）`); return "open"; }
      const result = accepted?.results?.find(r => r.task_code === code);
      if (task.mp) {
        // An accept can answer OK without taking: read the task back.
        task = (await tasks(true)).find(t => t.task_code === code) || task;
        if (task.accept_status === "not_accepted") { log(`${task.title || code}：还不能接取${result?.message ? `（${result.message}）` : ""}`); return "open"; }
        if (task.accept_status === "claimed") return "done";
        if (completed(task)) return claim(task).then(() => "claimed");
      }
      else if (!["accepted", "already_accepted"].includes(result?.status)) throw new Error(`${code} 接取失败：${result?.message || result?.status || "响应缺少任务回执"}`);
    }
    if (code === "skill_share") return shareSkill(task);
    // A mini-program task not yet counted has no progress to read; its own target stands in.
    const had = task.progress?.target > 0 ? task.progress : spec.target ? { current: 0, target: spec.target } : null;
    if (!had) throw new Error(`${code} 缺少有效进度信息`);
    const key = reportKey(code);
    const amount = spec.night ? 1 : Math.max(0, had.target - had.current);
    const reporting = state.reports[key] || { sent: 0, total: amount, base: had.current };
    if (reporting.sent) log(`${task.title || code}：今天已上报 ${reporting.sent} 次，核对上游进度`);
    if (spec.pace && reporting.sent < reporting.total) log(`${task.title || code}：要按真人节奏上报，约需 ${Math.ceil((reporting.total - reporting.sent) * (context.pace ?? spec.pace + 5000) / 60_000)} 分钟`);
    for (let i = reporting.sent; i < reporting.total; i++) {
      // Reports sent in a burst are counted, then rolled back: wait before each, the first too.
      if (spec.pace) await delay(context.pace ?? spec.pace + Math.random() * 10_000, undefined, { signal: context.signal });
      await client.report(buildEvents(account, spec, reporting.base + i), spec.via);
      reporting.sent = i + 1;
      state.reports[key] = reporting;
      checkpoint();
    }
    log(`${task.title || code}：累计已上报 ${reporting.sent} 次`);
    for (let attempt = 0; attempt < 3; attempt++) {
      const updated = (await tasks(task.mp)).find(t => t.task_code === code);
      if (!updated) throw new Error(`${code} 在进度查询中消失`);
      if (updated.accept_status === "claimed") return "done";
      if (completed(updated)) return claim(updated).then(() => "claimed");
      if (attempt < 2) await delay(context.pollDelay ?? 1500, undefined, { signal: context.signal });
      else log(`${task.title || code}：上游进度 ${updated.progress?.current ?? 0}/${updated.progress?.target ?? had.target}，尚未达成，未领奖`);
    }
    return "open";
  };

  const runTasks = async onlyNight => {
    const failures = [], errors = [];
    if (!onlyNight) await verifySubscription();
    const list = await tasks();
    // The mini program's tasks come only in its own list; each is done after the one before it.
    if (!intl && !onlyNight) {
      try { list.push(...(await tasks(true)).filter(t => !list.some(x => x.task_code === t.task_code)).sort((a, b) => String(a.task_code).localeCompare(String(b.task_code)))); }
      catch (e) { if (e.limited || dropped(e)) throw e; log(`小程序任务列表读取失败：${e.message}`); }
    }
    if (onlyNight && !list.some(t => t.task_code === "black_cat")) {
      log("当前任务中心没有夜猫子任务");
      return { checked: 0, inactive: true };
    }
    // first_buddy unlocks acceptance of the other tasks and supplies the pet.
    list.sort((a, b) => Number(b.task_code === "first_buddy") - Number(a.task_code === "first_buddy"));
    const outcome = { claimed: 0, open: 0, manual: [], stopped: 0 };
    const stops = state.taskStops ||= {};
    for (const task of list) {
      if (onlyNight && task.task_code !== "black_cat") continue;
      const key = `${account.id}:${task.task_code}`, stop = stops[key];
      // A report the server keeps rejecting for its format is paused after
      // three days; a manual run still tries it.
      if (!onlyNight && context.trigger !== "manual" && stop?.days >= 3 && stop.last && daysBetween(stop.last, today()) <= 1) {
        log(`${task.title || task.task_code}：连续 ${stop.days} 天上报失败，已暂停自动上报；手动执行可重试`);
        outcome.stopped++;
        continue;
      }
      try {
        const got = await progress(task);
        if (stop) { delete stops[key]; checkpoint(); }
        if (got === "manual") outcome.manual.push(task.title || task.task_code);
        else if (got in outcome) outcome[got]++;
      }
      catch (e) {
        if (e.restricted || dropped(e)) throw e;
        failures.push(`${task.task_code}：${e.message}`); errors.push(e); log(failures.at(-1));
        // Only a report format rejection counts; a network blip or a rate
        // limit must not pause a task for days.
        if (e.status === 400 && /\/v2\/report/.test(e.message)) {
          const day = today(), days = stop?.last === day ? stop.days : stop?.last && daysBetween(stop.last, day) === 1 ? stop.days + 1 : 1;
          stops[key] = { days, last: day, error: e.message.slice(0, 160) };
          checkpoint();
        }
      }
    }
    // Campaign tasks use their own portal contract; run what a mini-program
    // client can report, then claim whatever is ready.
    if (!intl && !onlyNight) {
      try {
        const got = await runCampaign({ includeApp: config.campaignApp === true });
        if (!got.tasks && !got.errors.length) log("活动：当前不在活动期");
        else log([`活动：完成 ${got.ready} 项`, `领取 ${got.claimed} 项${got.earned ? ` +${got.earned} 积分` : ""}`,
          got.pending && `${got.pending} 项待上游落账`, got.manual && `${got.manual} 项需手动`,
          got.appSkipped && `${got.appSkipped} 项 App 对话按设置跳过`].filter(Boolean).join("，"));
        for (const e of got.errors || []) log(`活动执行失败：${e}`);
      } catch (e) {
        if (e.restricted || dropped(e)) throw e;
        log(`活动任务读取失败：${e.message}`);
      }
    }
    if (failures.length) throw roundError(`部分任务失败：${failures.join("；")}`, errors, {
      succeeded: list.length - failures.length,
      failed: failures.length,
      limited: errors.filter(e => e.limited).length,
      total: list.length
    });
    // The job row shows the last line, so it says what this run left undone.
    if (!onlyNight) log([`本次领奖 ${outcome.claimed} 项`, outcome.open && `${outcome.open} 项未达成`,
      outcome.manual.length && `${outcome.manual.length} 项尚未适配：${outcome.manual.join("、")}`,
      outcome.stopped && `${outcome.stopped} 项已暂停`].filter(Boolean).join("；"));
    return { checked: list.length };
  };

  // One task picked from the board's task center: the same accept, report and
  // claim path as a full round, without touching the account's other tasks.
  const oneTask = async code => {
    if (!code) throw new Error("单任务执行缺少任务码");
    if (code === finderFollow || code === "wb_wechat_oa_subscribe_task") await verifySubscription();
    let task = (await tasks()).find(t => t.task_code === code);
    if (!task && !intl) {
      try { task = (await tasks(true)).find(t => t.task_code === code); }
      catch (e) { if (e.limited || dropped(e)) throw e; }
    }
    if (!task) throw new Error(`任务 ${code} 不在当前任务列表`);
    const got = await progress(task);
    log(`${task.title || code}：${got === "claimed" ? "已领奖" : got === "done" ? "已经领过" : got === "manual" ? "需要手动完成" : got === "skip" ? "当前不处理" : "未达成，未领奖"}`);
    return { task: code, outcome: got };
  };

  // Claim-only sweep: accept pending tasks and claim what is already reached,
  // without sending any task's behavior reports or running its actions.
  const sweep = async () => {
    if (intl) { log("国际版没有可补领的成长任务"); return { skipped: true, reason: "intl" }; }
    await verifySubscription();
    const merged = new Map();
    for (const task of await tasks()) merged.set(task.task_code, task);
    try {
      for (const task of await tasks(true)) if (!merged.has(task.task_code)) merged.set(task.task_code, task);
    } catch (e) {
      if (e.limited || dropped(e)) throw e;
      log(`小程序任务列表读取失败：${e.message}`);
    }
    let accepted = 0, claimed = 0, credit = 0, energy = 0;
    const failures = [];
    for (const task of merged.values()) {
      if (task.locked === true || task.accept_status === "claimed") continue;
      try {
        if (task.accept_status === "not_accepted" && task.task_type !== "auto") {
          await client.request("/v2/activity/growth/tasks/accept", { body: { task_codes: [task.task_code] }, ...as(task.mp) });
          accepted++;
        }
        if (completed(task)) {
          const got = await claim(task);
          claimed++;
          credit += Number(got?.credit) || 0;
          energy += Number(got?.energy) || 0;
        }
      } catch (e) {
        if (e.restricted || dropped(e)) throw e;
        failures.push(`${task.task_code}：${e.message}`);
        log(`${task.task_code} 补领失败：${e.message}`);
      }
    }
    let campaigns;
    try {
      campaigns = await runCampaign({ execute: false });
      for (const e of campaigns.errors || []) {
        failures.push(`活动：${e}`);
        log(`活动补领失败：${e}`);
      }
    } catch (e) {
      if (e.restricted || dropped(e)) throw e;
      failures.push(`活动：${e.message}`);
      log(`活动补领失败：${e.message}`);
    }
    const campaignClaimed = campaigns?.claimed || 0, campaignCredit = campaigns?.earned || 0;
    log([`补领：接取 ${accepted} 项`, `领取 ${claimed + campaignClaimed} 项${credit + campaignCredit ? ` +${credit + campaignCredit} 积分` : ""}${energy ? ` / ${energy} 能量` : ""}`,
      failures.length && `${failures.length} 项失败`].filter(Boolean).join("；"));
    if (failures.length) throw roundError(`补领有失败：${failures.join("；")}`, [], {
      succeeded: accepted + claimed + campaignClaimed, failed: failures.length, limited: 0, total: accepted + claimed + campaignClaimed + failures.length
    });
    return { accepted, claimed: claimed + campaignClaimed, credit: credit + campaignCredit, energy };
  };

  // WorkBuddy AI counts a chat to one of its own models.
  const report = () => daily("activity", async () => {
    await client.request("/v2/report", { body: [buildEvent(account.auth.uid, { kind: "chat", ...(intl ? { model: ["deepseek-v4.1-flash-sg", "Deepseek-V4.1-Flash"] } : {}) })] });
    const got = await client.request("/activity/growth/streak");
    if (!(got?.streak?.days > 0)) throw new Error("活跃已上报，但上游连登仍为 0，尚未确认生效");
    log(`${where}活跃已生效，连续 ${got.streak.days} 天`);
    return got.streak;
  });
  const activity = report;
  // That lights WorkBuddy AI's streak but not its daily reward (30/50
  // credits), which takes a finished conversation on its web app: one a day,
  // in its own slot, on a model free right now when there is one. If that
  // model turns it down (its free allowance spent, say), DeepSeek-V4.1-Flash
  // runs it instead.
  const web = async () => {
    if (!intl) return { skipped: true, reason: "cn" };
    if (config.intlWeb === false) { log("国际版网页会话已关闭"); return { skipped: true, reason: "off" }; }
    const paused = state.webPaused?.[account.id];
    if (paused?.day === today() && context.trigger !== "manual") {
      log(`国际版网页会话今天已暂停：${paused.message}`);
      return { skipped: true, reason: "paused" };
    }
    return daily("web", async () => {
      const chosen = pickModel(context.models, config.intlWebModel);
      const reportCleanup = cleanup => {
        if (!cleanup) return;
        const missing = [!cleanup.stop && "结束会话", cleanup.delete === false && "删除未完成会话"].filter(Boolean).join("、");
        if (missing) log(`国际版网页会话远程清理未确认（${missing}）；如网页仍有活跃会话，请在 workbuddy.ai 手动结束`);
      };
      const attempt = async model => {
        try {
          const got = await webActivity(client, { ...context.web, model });
          reportCleanup(got.cleanup);
          return got;
        } catch (e) {
          reportCleanup(e.webCleanup);
          if (e.code === 10034) {
            state.webPaused ||= {};
            state.webPaused[account.id] = { day: today(), at: new Date().toISOString(), message: e.message.slice(0, 240) };
            checkpoint();
            log("国际版网页会话缺少 CODEBUDDY_API_KEY，今天的自动网页会话已暂停");
          }
          throw e;
        }
      };
      let got;
      try { got = await attempt(chosen.id); }
      catch (e) {
        if (!e.modelRefused || chosen.id === fallback) throw e;
        log(`国际版网页会话用 ${chosen.id} 没跑完（${e.message}），改用 ${fallback}`);
        got = await attempt(fallback);
      }
      if (state.webPaused?.[account.id]) {
        delete state.webPaused[account.id];
        checkpoint();
      }
      const why = got.model === chosen.id ? chosen.why : "备用";
      log(`国际版网页会话已跑完（${got.model}${why ? `，${why}` : ""}，${Math.round(got.ms / 1000)} 秒），每日活跃奖励通常次日凌晨到账`);
      return got;
    });
  };
  // Growth energy opens Buddy blind boxes. It spends energy, so it only runs
  // when the board asks for it or the travel auto setting is on.
  const travelBase = "/activity/growth/buddy/travel";
  const safeToOpen = async status => {
    const travelState = status?.state;
    if (travelState === "idle") return true;
    // First-time opening can create a Buddy. A missing travel state alone
    // does not establish that there is no trip to protect.
    if (travelState == null || travelState === "") {
      const pet = (await client.request("/activity/growth/buddy/info"))?.buddy;
      if (pet === null || (typeof pet === "object" && !Array.isArray(pet) && Object.keys(pet).length === 0)) return true;
    }
    const reason = travelState === "traveling" ? "猫猫正在旅行" : travelState === "arrived" ? "猫猫已归来，旅行奖励待领取" : "旅行状态无法确认";
    log(`Buddy 盲盒：${reason}，跳过开盒`);
    return false;
  };
  const buddy = async (travelStatus) => {
    if (intl) return { skipped: true, reason: "intl" };
    const status = travelStatus === undefined ? await client.request(travelBase + "/status") : travelStatus;
    if (!await safeToOpen(status)) return { skipped: true, opened: 0 };
    const quota = await client.request("/v2/activity/growth/buddy/quota");
    const affordable = Math.max(0, Number(quota?.affordable) || 0);
    const maxOpen = Math.max(1, Number(quota?.max_open_count) || 1);
    if (affordable <= 0) { log("成长能量不足以开启 Buddy 盲盒"); return { opened: 0 }; }
    const count = Math.min(affordable, maxOpen);
    // Quota is another round trip. Recheck the trip before spending energy.
    // The upstream open endpoint must still enforce its own atomic guard.
    if (!await safeToOpen(await client.request(travelBase + "/status"))) return { skipped: true, opened: 0 };
    const got = await client.request("/v2/activity/growth/buddy/open", { body: { count, client_token: randomUUID() } });
    const raw = got?.buddy || got?.name || got?.buddies || "新 Buddy";
    const name = (Array.isArray(raw) ? raw : [raw]).map(value => typeof value === "object" ? value.name || value.nickname || "新 Buddy" : String(value)).join("、");
    log(`Buddy 盲盒：开启 ${count} 个（${name}）`);
    return { opened: count, name };
  };
  const travel = async () => {
    // WorkBuddy AI has no Buddy travel: nothing is asked and nothing logged.
    if (intl) return { skipped: true, reason: "intl" };
    let status = await client.request(travelBase + "/status"), opened = false;
    if (!status?.state && config.buddyAuto === true) {
      const result = await buddy(status);
      if (result.skipped) return result;
      opened = result.opened > 0;
      if (opened) status = await client.request(travelBase + "/status");
    }
    if (!status?.state) { log("还没有可旅行的猫猫，跳过"); return { skipped: true }; }
    if (status.state === "arrived") {
      const claimPath = travelBase + "/claim";
      let reward;
      try { reward = await client.request(claimPath, { body: {} }); }
      catch (e) {
        if (!(e instanceof UpstreamError) || e.code !== 403 || e.message !== `${claimPath}: HTTP 403，no unclaimed travel`) throw e;
        log("没有可领取的旅行奖励，本轮跳过");
        return { skipped: true };
      }
      log(`猫猫归来：已领取 ${reward?.reward_credit ?? 0} 积分`);
      status = await client.request(travelBase + "/status");
    }
    if (status.state === "traveling") { log("猫猫正在旅行"); return status; }
    if (status.state !== "idle") throw new Error(`未知猫猫状态：${status.state}`);
    if (status.daily_limit_reached) { log("猫猫今日旅行已完成"); return status; }
    if (config.buddyAuto === true && !opened) {
      await buddy(status);
      status = await client.request(travelBase + "/status");
      if (status.state !== "idle" || status.daily_limit_reached) return status;
    }
    const configuration = await client.request(travelBase + "/config");
    const location = configuration?.locations?.[0];
    if (location?.id === undefined) throw new Error("旅行配置没有可用目的地");
    const first = (await tasks()).find(t => t.task_code === "first_buddy");
    if (first && first.accept_status !== "claimed") await progress(first);
    const departed = await client.request(travelBase + "/depart", { body: { location_id: location.id } });
    log(`猫猫已出发：${location.name || location.id}`);
    return departed;
  };
  // WorkBuddy AI's daily check-in, claimed only while it runs a check-in
  // campaign; China's stays with Magpie's own plugin.
  const checkin = async () => {
    const stopped = new Error("国际版签到已关闭，跳过后续签到请求");
    const beforeRequest = () => {
      if (context.intlCheckinEnabled && context.intlCheckinEnabled() !== true) throw stopped;
    };
    try {
      beforeRequest();
      const status = await client.request("/v2/billing/meter/checkin-activity-status", { billing: true, body: {}, beforeRequest });
      if (!status?.active) { log("国际版目前没有签到活动，开启后会自动签到"); return { outcome: "closed" }; }
      if (status.today_checked_in) { log("国际版今天已签到"); return { outcome: "done" }; }
      try {
        const got = await client.request("/v2/billing/meter/daily-checkin", { billing: true, body: {}, beforeRequest });
        log(`国际版签到：+${got?.credit ?? status.daily_credit ?? 0} 积分`);
        return { outcome: "claimed", credit: got?.credit };
      } catch (e) {
        const said = { 1001: "国际版今天已签到", 1003: "国际版签到需要账号当天先活跃", 10001: "国际版签到活动未开启或已过期" }[e.code];
        if (!said) throw e;
        log(said);
        return { outcome: e.code === 1001 ? "done" : "closed" };
      }
    } catch (e) {
      if (e !== stopped) throw e;
      log(stopped.message);
      return { outcome: "skipped", reason: "off" };
    }
  };
  // Query the limited-time compensation before claiming it. active=false is
  // "no campaign", claimed=true is "already took it"; a failed query stays an
  // error and is not mistaken for either.
  const compensation = async () => {
    if (intl) return { skipped: true, reason: "intl" };
    const status = await client.request("/billing/meter/compensation-status", { billing: true, body: {} });
    const active = status?.active === true, claimed = status?.claimed === true;
    const credit = Math.max(0, Number(status?.credit_num) || 0);
    if (!active) { log("官方补偿：当前没有补偿活动"); return { active: false }; }
    if (claimed) { log("官方补偿：已经领取"); return { active: true, claimed: true }; }
    if (credit <= 0) { log("官方补偿：没有可领额度"); return { active: true, credit: 0 }; }
    const got = await client.request("/billing/meter/claim-compensation", { billing: true, body: {} });
    log(`官方补偿：已领取 ${got?.credit ?? credit} 积分`);
    return { active: true, claimed: true, credit: got?.credit ?? credit };
  };
  const bonus = async () => {
    if (intl && config.intlCheckin === true) await checkin();
    const heatmap = await client.request("/activity/growth/heatmap");
    let streak = await client.request("/activity/growth/streak");
    const yesterday = calendar(new Date(Date.now() - 86400_000), config.timezone).day;
    const cell = heatmap?.cells?.find(c => c.date === yesterday);
    if (cell && cell.score === 0 && streak.makeup_cards?.balance > 0) {
      await client.request("/activity/growth/makeup-cards/use", { body: { target_date: yesterday } });
      log(`已使用 1 张补签卡补签 ${yesterday}`);
      streak = await client.request("/activity/growth/streak");
    }
    const redemption = streak.redemption_status;
    for (const tier of redemption?.tiers || []) {
      const status = redemption[`tier_${tier.tier}_status`];
      if (["available", "claimable", "unlocked", "ready"].includes(status)) {
        await client.request("/activity/growth/redeem", { body: { tier: tier.tier, client_token: randomUUID() } });
        log(`已兑换连登 ${tier.tier} 档位`);
      }
    }
    const lottery = await client.request("/activity/growth/lottery/summary");
    const drawPath = "/activity/growth/lottery/draw";
    let draws = 0;
    for (; draws < lottery.chances; draws++) {
      let result;
      try {
        result = await client.request(drawPath, { body: { client_token: randomUUID() } });
      } catch (e) {
        if (!(e instanceof UpstreamError) || e.message !== `${drawPath}: HTTP 400，lottery disabled`) throw e;
        log("成长抽奖未开放，已跳过");
        break;
      }
      const prize = [result?.prize_name, result?.prize?.name, result?.prize, result?.name]
        .find(name => typeof name === "string" && name.trim())?.trim() || "奖品名称未返回";
      const physical = result?.prize_type === "physical" || result?.need_address === true || result?.require_address === true;
      log(`成长抽奖 ${draws + 1}/${lottery.chances}：${prize}${physical ? "（实物奖，请到成长中心填写收件信息）" : ""}`);
    }
    // The starter gift and compensation are China's billing; WorkBuddy AI has neither.
    for (const [path, title] of intl ? [] : [["claim-gift", "新手礼包"]]) {
      const key = `${account.id}:${path}`;
      if (state.daily[key] === "settled") continue;
      try {
        const gift = await client.request(`/billing/meter/${path}`, { billing: true, body: {} });
        log(`${title}：已领取 ${gift?.credit ?? 0} 积分`);
        state.daily[key] = "settled";
      } catch (e) {
        if (!(e instanceof UpstreamError) || !/已领取|限领一次|无.*活动|活动.*结束|未开启|已过期|不符合|未满足/.test(e.message)) throw e;
        log(`${title}：${e.message}`);
        if (/已领取|限领一次/.test(e.message)) state.daily[key] = "settled";
      }
      checkpoint();
    }
    if (!intl) await compensation();
    log("连登兑换、补签与抽奖检查完毕");
    return { days: streak.streak?.days, draws };
  };
  if (action === "inspect") return {
    tasks: await tasks(), ...(intl ? {} : { travel: await client.request("/activity/growth/buddy/travel/status") }),
    streak: await client.request("/activity/growth/streak"), energy: await client.request("/v2/activity/growth/energy")
  };
  if (action === "task") return oneTask(context.task);
  if (action === "sweep") return sweep();
  const handlers = { activity, tasks: () => runTasks(false), travel, buddy, bonus, compensation, night: () => runTasks(true), web };
  if (action !== "all") return handlers[action]();
  if (intl) delete handlers.travel;
  else delete handlers.web;
  const results = {}, failures = [], errors = [], counts = { succeeded: 0, failed: 0, limited: 0, total: 0 };
  for (const [name, run] of Object.entries(handlers)) {
    // Compensation runs inside bonus; buddy is manual or travel-gated.
    if (name === "night" || name === "buddy" || name === "compensation") continue;
    try {
      results[name] = await run();
      counts.succeeded++;
      counts.total++;
    } catch (e) {
      if (e.restricted || dropped(e)) throw e;
      results[name] = { error: e.message };
      failures.push(name);
      errors.push(e);
      const add = e.partial ? e.counts : { succeeded: 0, failed: 1, limited: e.limited ? 1 : 0, total: 1 };
      for (const key of Object.keys(counts)) counts[key] += add[key] || 0;
      log(`${name} ${e.partial ? "部分失败" : e.limited ? "被限流" : "失败"}：${e.message}`);
    }
  }
  if (failures.length) throw roundError(`本轮有${counts.succeeded ? "部分" : ""}${counts.limited === counts.failed ? "被限流的" : "失败"}项目：${failures.join("、")}；详见执行记录`, errors, counts);
  return results;
}
