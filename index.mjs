import { execFile, spawn } from "node:child_process";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appendFileSync, closeSync, openSync, mkdirSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { dataDir, newer, publicConfig, version } from "./storage.mjs";
import { proxyEnvironment } from "./network.mjs";
import { answering, portTaken } from "./server.mjs";
import { actions } from "./engine.mjs";
import { writePage } from "./board.mjs";
import { hostTick, startSync } from "./sync/host.mjs";

// The service's port: the plugin option "port" (set with `magpie plugin options`,
// since Magpie starts plugins with no environment of the user's), else
// WORKBUDDY_PLUS_PORT, else 3439. Windows may reserve 3439 for itself.
export function portOf(options, env = process.env) {
  for (const value of [options?.port, env.WORKBUDDY_PLUS_PORT]) {
    const port = Number(value);
    if (Number.isInteger(port) && port > 0 && port < 65536) return port;
  }
  return 3439;
}
let port = portOf();
let hostConfig;
const base = () => `http://127.0.0.1:${port}`;
// Both accept anything: an error without a cause is neither refused nor timed out.
const refused = e => ["ECONNREFUSED", "ConnectionRefused"].includes(e?.cause?.code || e?.code);
const reset = e => ["ECONNRESET", "ConnectionReset"].includes(e?.cause?.code || e?.code);
const timedOut = e => e?.name === "TimeoutError" || ["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"].includes(e?.cause?.code || e?.code);
const noResponse = cause => new Error(`后台无响应：访问 ${base()} 超时，请查看 ${join(dataDir, "service.log")}。${process.platform === "win32" ? "若端口仍在监听且本机 TCP 测试失败，请检查 Windows 防火墙或终端安全软件对 magpie-bun.exe 的规则。" : ""}`, { cause });
const lastLine = file => { try { return readFileSync(file, "utf8").trim().split("\n").at(-1) || ""; } catch { return ""; } };

// Magpie terminates its entire Windows plugin Job Object on reload, including
// detached children. Have Windows start the standalone service independently.
const windowsLaunch = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$environment = [string[]] ([Environment]::GetEnvironmentVariables().GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" })
$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16] 0; EnvironmentVariables = $environment }
$command = '"' + $env:ComSpec + '" /d /v:on /s /c ""!WBPLUS_EXECUTABLE!" "!WBPLUS_ENTRY!" >> "!WBPLUS_LOG!" 2>&1"'
$result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $command; ProcessStartupInformation = $startup }
if ($result.ReturnValue -ne 0) { throw "Win32_Process.Create: $($result.ReturnValue)" }
`;

async function rpc(path, body) {
  const request = async () => {
    const signal = AbortSignal.timeout(5000);
    try {
      const response = await fetch(base() + path, {
        method: body === undefined ? "GET" : "POST",
        headers: { "Content-Type": "application/json", "X-WorkBuddy-Plus": "1" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal
      });
      const value = await response.json().catch(e => { if (signal.aborted || timedOut(e)) throw e; });
      return { ok: response.ok, status: response.status, value };
    } catch (error) {
      if (signal.aborted || timedOut(error)) throw noResponse(error);
      throw error;
    }
  };
  let response;
  try { response = await request(); }
  catch (e) {
    if (!refused(e)) throw e;
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const file = join(dataDir, "service.log");
    const entry = join(dirname(fileURLToPath(import.meta.url)), "server.mjs");
    const env = { ...process.env, WORKBUDDY_PLUS_PORT: String(port), ...(hostConfig ? { WORKBUDDY_PLUS_HOST_CONFIG: hostConfig } : {}) };
    for (const key of proxyEnvironment) env[key] = "";
    let exited = false;
    if (process.platform === "win32") {
      const powershell = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      await promisify(execFile)(powershell, ["-NoProfile", "-NonInteractive", "-Command", windowsLaunch], {
        windowsHide: true, timeout: 8000,
        env: { ...env, WBPLUS_EXECUTABLE: process.execPath, WBPLUS_ENTRY: entry, WBPLUS_LOG: file, WORKBUDDY_PLUS_WINDOWS_LAUNCH: "1" }
      });
    } else {
      const log = openSync(file, "a", 0o600);
      const child = spawn(process.execPath, [entry], { detached: true, stdio: ["ignore", log, log], env });
      closeSync(log);
      child.unref();
      child.once("exit", () => { exited = true; });
    }
    for (let attempt = 0; attempt < 40 && !exited; attempt++) {
      await delay(100);
      try { response = await request(); break; }
      catch (e) { if (!refused(e)) throw e; }
    }
    if (!response) throw new Error((exited || process.platform === "win32") && lastLine(file) || `后台服务未启动，请查看 ${file}`);
  }
  const { value } = response;
  if (response.ok && value !== undefined) return value;
  // Another program answering on the port (Windows' own http.sys serves some)
  // means no service of ours can start there: say so where the page points.
  if (!(await answering(port))) {
    const reason = portTaken(port, `HTTP ${response.status}`);
    try { appendFileSync(join(dataDir, "service.log"), reason + "\n", { mode: 0o600 }); } catch {}
    throw new Error(reason);
  }
  throw new Error(value?.error || `后台服务返回 HTTP ${response.status}`);
}

const pageFile = join(dirname(fileURLToPath(import.meta.url)), "page", "data.js");

// The page only reads data.js, so when the plugin cannot reach the service the
// reason goes there too, not only into Magpie's log. A board the service wrote
// in the last 25 minutes is left alone: that service is alive, and its next
// publish replaces whatever is here. An earlier fault is always replaced, so
// its time stays honest while the service stays unreachable.
const FRESH = 25 * 60_000;
function pageIsStale() {
  try {
    const text = readFileSync(pageFile, "utf8");
    if (/"fault":\{/.test(text)) return true;
    const generated = Date.parse(text.match(/"generated":"([^"]+)"/)?.[1] ?? "");
    // Unreadable, absent or undatable all mean there is nothing live to protect.
    return !Number.isFinite(generated) || Date.now() - generated > FRESH;
  } catch { return true; }
}
// Three outcomes reach here, each with the reason the service or the plugin already worded:
// the port answers but not in time (a frozen process, or a firewall dropping loopback packets),
// a service that exits at startup (its last log line), and a port held by another program.
export function describeFault(error) {
  const notice = String(error?.message || error).split("\n")[0].slice(0, 400);
  const unreachable = timedOut(error?.cause) || reset(error?.cause) || /后台无响应/.test(notice);
  return { state: unreachable ? "后台无响应" : "后台启动失败", notice, blocked: unreachable ? "后台没有响应，暂时不能操作" : "当前没有后台在运行" };
}
function notePageFault(error) {
  try {
    if (!pageIsStale()) return false;
    const at = new Date().toISOString();
    writePage(pageFile, { generated: at, fault: { ...describeFault(error), severity: "bad", at } });
    return true;
  } catch { return false; }
}

async function targetPage(result, retryTimeout = false) {
  if (result === "old") console.warn("[workbuddy-plus] 未能自动交接旧后台，请按页面提示处理。");
  const register = () => rpc("/api/page-target", { file: pageFile });
  try {
    await register().catch(error => {
      // Registering the same snapshot path twice is safe. An action has not
      // been sent yet, so retry the target only, never an uncertain dispatch.
      if (!retryTimeout || result === "old" || !timedOut(error?.cause)) throw error;
      return register();
    });
  } catch (error) {
    if (result !== "old") throw error;
    // Some old services cannot publish to this install's page at all.
    try { writePage(pageFile, { generated: new Date().toISOString(), handoff: "old" }); }
    catch (e) { console.error("[workbuddy-plus]", e.message); }
    throw error;
  }
  return result;
}

// Updating the plugin replaces its files, not the service already running:
// that one keeps the old code until it stops. So a newer plugin, when loaded,
// asks an older service to step aside and starts its own (rpc does, once
// nothing answers). With a job in flight the old one says busy, and this asks
// again a minute later. Services before 0.5.5 can't be asked; they need one
// restart.
export async function handoff({ fetcher = fetch, wait = delay, mine = version, retry = (f, ms) => setTimeout(f, ms).unref?.(), tries = 10 } = {}) {
  let running;
  // Retry the status read once on a timeout or reset; neither proves that the
  // port is free. Never replay the handoff write.
  for (let attempt = 0; attempt < 2; attempt++) {
    const signal = AbortSignal.timeout(3000);
    try {
      const response = await fetcher(base() + "/api/status", { signal });
      running = response.ok ? await response.json() : null;
    } catch (e) {
      if (signal.aborted || timedOut(e) || reset(e)) {
        if (!attempt) { if (reset(e)) await wait(100); continue; }
        if (reset(e)) throw new Error(`后台连接被重置：请查看 ${join(dataDir, "service.log")}。`, { cause: e });
        throw noResponse(e);
      }
      if (!attempt || refused(e)) return "none";
      throw e;
    }
    if (attempt && (!running?.config || !/^\d+\.\d+\.\d+$/.test(running.version))) {
      throw new Error(`无法确认 ${base()} 上的后台版本，未请求交接。`);
    }
    break;
  }
  if (!running?.config || !newer(mine, running.version)) return "current";
  let response;
  try { response = await fetcher(base() + "/api/handoff", { method: "POST", headers: { "Content-Type": "application/json", "X-WorkBuddy-Plus": "1" }, body: JSON.stringify({ version: mine }), signal: AbortSignal.timeout(5000) }); }
  catch { return "old"; }
  if (response.status === 202) {
    for (let i = 0; i < 50; i++) {
      await wait(100);
      try {
        const status = await fetcher(base() + "/api/status", { signal: AbortSignal.timeout(500) });
        const next = status.ok && await status.json();
        if (next?.config && next.version && !newer(mine, next.version)) return "current";
      }
      catch (e) { if (refused(e)) return "stopped"; }
    }
    // A supervisor may already have restarted its old installed copy.
    return "old";
  }
  const reply = await response.json().catch(() => ({}));
  if (reply.busy && tries > 1) retry(() => handoff({ fetcher, wait, mine, retry, tries: tries - 1 }).then(targetPage).catch(() => {}), 60_000);
  return reply.busy ? "busy" : "old";
}

// Magpie starts its plugin host at launch and again after each restart, so
// loading the plugin is when the service is brought up (rpc starts it when
// nothing answers) and told where this copy's page reads its snapshot.
// Magpie also restarts its plugins with new options whenever the page's
// buttons save a request into them; the service recognizes its last receipt.
export const WorkBuddyPlusPlugin = async (input, options) => {
  port = portOf(options);
  // Magpie passes its active settings directory, including for portable installs.
  hostConfig = input?.magpie && isAbsolute(input.directory || "") ? input.directory : undefined;
  const request = options?.request;
  const ready = handoff().then(result => targetPage(result, Boolean(request?.id)));
  // Reaching the service at all failed: show why where the page reads, not only in the log.
  ready.catch(notePageFault).catch(() => {});
  ready.then(result => {
    if (!request) return;
    const settingsWrite = ["config", "pause", "resume", "intl-on", "intl-off", "pause-tasks", "resume-tasks"].includes(request.action);
    if (settingsWrite && !["none", "current", "stopped"].includes(result)) return;
    return rpc("/api/page", request);
  }).catch(e => console.error("[workbuddy-plus]", e.message));
  const directory = hostConfig;
  const publishSync = async () => {
    await ready.catch(() => {});
    await rpc("/api/page-target", { file: pageFile }).catch(() => {});
  };
  if (directory) startSync(directory, options?.syncRequest, publishSync);
  return { tool: {
    ...(directory ? { sync_now: {
      description: "按照本机已保存的主从角色立即同步 WorkBuddy 账号；不会开启已关闭的同步、切换角色，也不会返回凭据。",
      args: { type: "object", properties: {}, additionalProperties: false },
      execute: async () => {
        try { return { code: await hostTick(directory, null, { force: true, onChange: publishSync }) }; }
        catch { return { code: "failed" }; }
      }
    } } : {}),
    status: {
      description: "WorkBuddy Plus 的国内版与国际版账号、执行记录、定时设置。成长任务、猫猫旅行、连登福利；本机面板默认 http://127.0.0.1:3439（端口可在插件选项 port 中修改）。不会返回登录密钥。",
      args: { type: "object", properties: {}, additionalProperties: false },
      execute: () => rpc("/api/status")
    },
    run: {
      description: "启动 WorkBuddy Plus 账号操作（国内版与国际版），返回执行编号，随后用 status 查看结果。all 包含连登活跃、成长任务、猫猫旅行和连登福利（国际版另含领每日活跃奖励的网页会话；web 只跑这次网页会话，每天一次）。国内个人账号可用 buddy 消耗成长能量开盲盒，用 compensation 查询并领取官方补偿。两版每日签到均由 Magpie 官方 WorkBuddy 插件负责。",
      args: { type: "object", properties: { action: { type: "string", enum: actions }, accounts: { type: "array", items: { type: "string" }, description: "status 返回的账号 id；不填代表全部已启用账号" }, task: { type: "string", description: "action=task 时的任务码，来自 board 的任务列表" } }, required: ["action"], additionalProperties: false },
      execute: args => rpc("/api/run", args)
    },
    board: {
      description: "WorkBuddy Plus 国内版与国际版账号的积分余额与积分包到期、近 7 天官方用量、猫猫旅行状态和连登天数。余额约每 3 分钟、近 7 天用量约每 15 分钟刷新；不会返回登录密钥。",
      args: { type: "object", properties: {}, additionalProperties: false },
      execute: () => rpc("/api/board")
    },
    schedules: {
      description: "查看或开关 WorkBuddy Plus 的定时执行：enabled 是国内版的定时，intlEnabled 是国际版的定时，关掉只停定时、手动执行不受影响。国内版与国际版各有自己的时段（schedules 与 intlSchedules），在本地面板的「定时与设置」或 Magpie 页面的「设置」中调整，已开始的手动任务不受开关影响。",
      args: { type: "object", properties: { enabled: { type: "boolean" }, intlEnabled: { type: "boolean" } }, additionalProperties: false },
      async execute(args) {
        const running = await rpc("/api/status");
        if (args.enabled === undefined && args.intlEnabled === undefined) return publicConfig(running.config);
        // An older service may still be finishing a job during the upgrade.
        const changes = newer("0.8.0", running.version) ? { ...running.config, ...args } : args;
        return publicConfig(await rpc("/api/config", changes));
      }
    }
  } };
};
