<div align="center">

# WorkBuddy Plus

**A third-party companion to Magpie's official WorkBuddy plugin (WorkBuddy China and WorkBuddy AI)**<br>
Plus uses the sign-in state saved by the official plugin, so you don't need to sign in again. The official plugin still handles sign-in, session renewal, model API forwarding, and daily check-ins for both versions.<br>
Plus provides a multi-account dashboard, growth tasks, Buddy travel, login-streak rewards, and scheduling.

[![Tests](https://github.com/sabercomo/magpie-workbuddy-plus/actions/workflows/test.yml/badge.svg)](https://github.com/sabercomo/magpie-workbuddy-plus/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-lightgrey)](LICENSE)

[简体中文](README.md) · **English**

If you find it useful, a ⭐ Star helps others find it too.

<img src="docs/images/list.png" alt="WorkBuddy Plus inside Magpie: the account list view" width="880">

</div>

> [!NOTE]
> In Magpie, `workbuddy` identifies WorkBuddy China accounts and `workbuddy-ai` identifies international WorkBuddy AI accounts. Enable daily check-in separately for each version in Magpie's official WorkBuddy plugin. Plus only reads the status. If you used only the old Plus switch, turn on “WorkBuddy AI · Daily check-in” in the official plugin after upgrading. Plus does not change your Magpie settings.
>
> The plugin's page and messages are in Chinese. This README gives the Chinese names of buttons and views in quotes so you can find them.

## At a glance

<table>
  <tr><td><strong>Works once installed</strong></td><td>One <code>magpie plugin add</code> command. Magpie starts the background service when it launches, and a "WorkBuddy Plus" page appears in its sidebar.</td></tr>
  <tr><td><strong>Runs the tasks for you</strong></td><td>Login-streak activity, growth and campaign tasks, claim-only sweeps, Buddy travel (send out and claim), streak rewards and the night-owl task, on a schedule, retried on failure.</td></tr>
  <tr><td><strong>Account board</strong></td><td>Each account's credits, when each credit package lapses, the last 7 days of usage, and travel and task progress, in switchable views; the nav is horizontal by default and the fixed button to the left of the title switches to a sidebar and remembers the choice.</td></tr>
  <tr><td><strong>Which models you can use</strong></td><td>The Models view (「模型」) lists both builds' models (and an enterprise's, when an enterprise account is added) with their ids, native reasoning levels, context and credit multipliers, sets WorkBuddy AI's Pro-only models apart, and marks subscriber priority and running promotions.</td></tr>
  <tr><td><strong>WorkBuddy AI too</strong></td><td>With a WorkBuddy AI login in Magpie, Plus keeps that account active daily and redeems its streak rewards. It has its own schedule switch and times, apart from China's.</td></tr>
  <tr><td><strong>What needs you</strong></td><td>Credits about to lapse, enterprise allowance resets and logins about to expire, gathered at the bottom of the board; exhausted or queued models get their own model-quota card.</td></tr>
  <tr><td><strong>Add or sign in again</strong></td><td>Add a China or WorkBuddy AI account; if an account’s sign-in is no longer valid, choose 「重新登录」 in the board list or Accounts &amp; health (「账号与健康」). The recommended option opens the login page through the WorkBuddy plugin; opening the address manually is still available (requires Magpie v0.1.5479 or later). Magpie still handles sign-in and renewal.</td></tr>
  <tr><td><strong>Manage accounts across devices (trial)</strong></td><td>In Magpie, open WorkBuddy Plus → Settings → Account sync (「账号同步」) to share selected accounts, see device status, or switch the sync master. Sync uses the private storage configured in Magpie and is off by default. <a href="#manage-accounts-across-devices">Instructions</a></td></tr>
</table>

## Screenshots

The plugin's page in Magpie's light and dark theme; every account and figure is made-up demo data (`sh docs/screenshots.sh` retakes them).

<table>
  <tr>
    <td width="50%"><img src="docs/images/list.png" alt="Main page: account list"><br><sub><b>Main page · List</b>: China and WorkBuddy AI groups with credits, today's rings and the 7-day trend; open an account for its full detail</sub></td>
    <td width="50%"><img src="docs/images/tasks.png" alt="Tasks view"><br><sub><b>Tasks</b>: growth tasks and progress by account in natural-height columns, with travel + Buddy blind boxes and compensation + campaigns in two rows below; account cards and extras drag to reorder</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/images/accounts.png" alt="Accounts and health" width="88%"><br><sub><b>Accounts & health</b>: filter all, China personal, WorkBuddy AI personal, enterprise or abnormal accounts; expand for failure diagnostics, with three equal-width batch actions when selected</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/rings.png" alt="Rings view"><br><sub><b>Rings</b>: each account's activity, travel and task rings; open one for its credit lapse timeline and usage</sub></td>
    <td width="50%"><img src="docs/images/widgets.png" alt="Widgets view"><br><sub><b>Widgets</b>: one fact per tile, summed across accounts</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/images/usage.png" alt="Usage: today’s credits earned and spent, diverging bars, and rankings" width="88%"><br><sub><b>Usage · Bars</b>: see today’s total, filter by date, scope or account, and click a bar to drill down</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/images/usage-curves.png" alt="Dark Usage view: area curves for credits earned and spent" width="88%"><br><sub><b>Usage · Curves</b>: switch the same data to a curve and select a date for details</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/models-cn.png" alt="Models view: WorkBuddy China"><br><sub><b>Models · China</b>: each model's id, native reasoning levels, context and multiplier, with subscriber priority, limited-time free and night discounts marked</sub></td>
    <td width="50%"><img src="docs/images/models-intl.png" alt="Models view: WorkBuddy AI"><br><sub><b>Models · WorkBuddy AI</b>: what a Free account can use first, Pro-only models dimmed below</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/models-ent.png" alt="Models view: enterprise"><br><sub><b>Models · Enterprise</b>: shown once an enterprise account is added, with the models its enterprise allows</sub></td>
    <td width="50%"><img src="docs/images/alerts.png" alt="Alert footer"><br><sub><b>Alert footer</b>: spent or queued models, expired logins, lapsing credits and network pauses grouped by reason; other reminders stay folded</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/images/dark.png" alt="Dark mode" width="49%"><br><sub><b>Dark mode</b>: follows Magpie's theme</sub></td>
  </tr>
</table>

## Install

First install Magpie's official WorkBuddy plugin, sign in to your China accounts and turn on the daily check-in. You never give this project a password.

Search for this project under Magpie's Plugins → Discover → Unofficial (「插件 → 发现 → 非官方」), or install it directly:

```sh
magpie plugin add github:sabercomo/magpie-workbuddy-plus
# Or install the stable release from npm; choose one path.
magpie plugin add npm:magpie-workbuddy-plus
```

Then open "WorkBuddy Plus" in Magpie's sidebar (or **http://127.0.0.1:3439**), check the account list and turn on the switches at the right of the 「国内版」 (China) and 「国际版」 (WorkBuddy AI) rows in 「今日定时」 (dark green is running, gray is paused). **Both are paused after a fresh install**; manual runs work either way.

Whenever Magpie starts or reloads plugins, the plugin checks for the local service and starts it from the plugin folder if it isn't running. The service runs on its own: page buttons that make Magpie reload the plugin, and plugin updates, don't interrupt a running job, and it keeps running after you quit Magpie until you log out or shut down. To start it at login, turn on Magpie's login launch (`magpie autostart on`) or use the background install below.

<details>
<summary><b>Optional: run at login on macOS, without Magpie open</b></summary>

Needs Git and Bun 1.3+, with `magpie` and `bun` available in the terminal.

```sh
git clone https://github.com/sabercomo/magpie-workbuddy-plus.git
cd magpie-workbuddy-plus
bun install.mjs
```

The installer copies the runtime files to `~/Applications/Magpie-WorkBuddy-Plus`, registers the Magpie plugin and creates a macOS LaunchAgent that starts at login; any other LaunchAgent for the same folder is unloaded and renamed `.replaced`. You can delete the source folder afterwards.

Only one service holds the port at a time: when the LaunchAgent and Magpie both start one, the later one waits and takes over when the first exits, so nothing runs twice. The service pauses while the computer sleeps and, once awake and online, catches up on the day's slots that came due; the night-owl task only runs inside its night window. Nothing runs while the computer is off.

</details>

<details>
<summary><b>Windows and other platforms</b></summary>

On Windows and Linux, install with `magpie plugin add` too and let Magpie start the service; `bun install.mjs` above is macOS-only and exits with an error elsewhere. Verified on Windows 10 through Magpie; Linux is not yet verified.

On Windows, the built-in Windows PowerShell and WMI launch the background service independently. Reloading Magpie plugins leaves the same-version service listening on its local port.

Windows reserves some port ranges (for Hyper-V, WSL and others), and the default port 3439 may fall inside one or be taken by another program, including Windows' own HTTP service. The service then doesn't start and writes the reason to `%USERPROFILE%\.config\workbuddy-plus\service.log`. List the reserved ranges with `netsh interface ipv4 show excludedportrange protocol=tcp` and pick a port outside them (see Port under Settings and data).

During an upgrade, Plus retries a timed-out status check once. It requests a handoff only after the retry confirms an older service. If both checks time out, the Magpie plugin log reports the unresponsive endpoint and where to find the service log. Plus does not force-stop the listener.

If the local panel times out, check the listener and TCP connectivity in PowerShell. If you changed the port, replace `3439` in both commands.

```powershell
Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 3439 -State Listen
Test-NetConnection 127.0.0.1 -Port 3439
```

If a listener is present and `TcpTestSucceeded` is `False`, get the listener's path with `Get-Process -Id <OwningProcess> | Select-Object Id, Path` and review the firewall or endpoint security rules for that process. If an allow rule is needed, have an administrator scope it to the actual `magpie-bun.exe`, the loopback address, and the Plus port. Then retry the local panel and sidebar. This check can be done with schedules off and without running tasks. [Windows TCP troubleshooting](https://learn.microsoft.com/en-us/troubleshoot/windows-client/networking/tcp-ip-connectivity-issues-troubleshooting)

To run without Magpie, install Bun, sign in to your China accounts and run this in the source folder:

```sh
bun server.mjs
```

Keep it running and start the schedules in the panel. Starting it at boot is up to your system's service manager; that part isn't verified across platforms yet.

</details>

## Features

- **Automatic tasks:** China runs growth tasks, Buddy travel and streak rewards. WorkBuddy AI has its own schedule for activity and streak rewards. Magpie handles daily check-in for both versions.
- **Multi-account board:** Check credit balances, expiry dates and 7-day usage together. Personal credits and enterprise allowances stay separate.
- **Tasks and account health:** In Tasks, see progress for China personal accounts, run individual tasks or claim rewards. In Accounts & health, diagnose, retry or pause an account's tasks.
- **Model catalog:** See the models available to China, WorkBuddy AI and enterprise accounts, with their reasoning levels, context sizes and credit multipliers.

[Screenshots](#screenshots) · [Default schedule](#default-schedule) · [Settings and data](#settings-and-data)

> [!IMPORTANT]
> - Some growth tasks report simulated client events; this does not mean the action took place in the desktop client.
> - WorkBuddy decides what counts, which rewards are paid and whether an account is restricted. Not every task can be completed.
> - Campaign App chats and WorkBuddy AI web chats may spend credits. Buddy blind boxes spend growth energy.

<details>
<summary>Full feature reference</summary>

- Following the official WeChat account and Channels account, and making donations, must be done manually. Skill sharing creates a real channel and reports the result without sending a WeChat message. Rewards are claimed only after the service confirms completion.
- Desktop, web and mini-program event formats follow [workbuddy2api-panel](https://github.com/misakano7545/workbuddy2api-panel).

```mermaid
flowchart LR
  A["Schedule / manual run"] --> B{"Account type"}
  B -->|China| C["Activity · tasks · campaigns · travel"]
  B -->|WorkBuddy AI| D["Activity · web session · streak rewards"]
  C --> E["Verify upstream → claim"]
  D --> E
  E --> F["Board · run history · alerts"]
```

| Area | What you can do |
| --- | --- |
| Automatic tasks | Schedule each version separately and retry failed runs. See the rules and switches below. |
| Tasks | Check per-account progress and handle growth tasks, travel, blind boxes, compensation and campaigns. |
| Board and health | Use list, rings or widgets to check accounts. Diagnose issues, pause work or retry in Accounts & health. |
| Models | Browse each version's catalog and see recorded quota or queue events. |
| Access | Use the Magpie sidebar, local panel, CLI or MCP. |

### Full automatic-task rules

**China: growth tasks and campaigns**

| Task | How it runs |
| --- | --- |
| Growth and streaks | Checks streak activity and rewards in the Growth Center. Accepts tasks, reports events and checks progress before claiming. Incomplete tasks are not marked claimed. |
| Desktop and web | Supports desktop chats, opening a Buddy app, 企鹅教师助手, and reading the web library introduction. |
| Mini-program tasks | `Sequential_Tasks_1` to `7` cover chats, an expert, GLM5.2, creating a scheduled task, ten chats and the PC playbook task. One unlocks per day after the previous reward is claimed. |
| Mini-program chats | Roughly 45 seconds between reports; WorkBuddy rolls back bursts. |
| New expert tasks | Reads the task's `jump_url` for an `expertId`, including `deeplink` and `expert_use_<slug>`. Unrecognized tasks are marked manual on the account's task card. |
| Skill sharing | Creates a real share channel and reports using its channel ID. Reuses the same account's channel that day; claims only after the service confirms completion. Turning off automatic sharing skips it in bulk runs; individual runs still work. |
| Campaigns | Reads progress for events such as Starbucks and Reporter's Day. Runs supported chat, expert, skill and desktop tasks and claims rewards once reached. Invitations are manual; ended campaigns are skipped. |
| Campaign App chat | Runs one real cloud App chat before claiming and **may spend credits**. Off by default; scheduled and run-all jobs skip it, Tasks shows 「设置已关闭」, and other tasks still run. |
| Manual tasks | Follow the official WeChat and Channels accounts or make donations yourself. Growth-task runs and reward sweeps check follow status before loading the task list, as the [official Growth Plan](https://www.workbuddy.cn/events/follow-guide/) does. They claim rewards only after WorkBuddy confirms completion. Both accounts must remain followed for 24 hours. |
| Claim-only sweep | Accepts pending tasks and claims reached growth or campaign rewards without sending behavior events. Runs separately from growth tasks, or manually via 「补领奖励」 without signing in to each account. |

**China: travel, rewards and check-in**

| Task | How it runs |
| --- | --- |
| Buddy travel | Sends Buddy out and claims on return; handles `first_buddy` on first use. |
| Streaks and packs | Processes streak make-up cards, 7/14/28-day exchanges, growth draws, starter packs and campaign compensation. Streak make-up is separate from daily check-in. |
| Official compensation | Reads `compensation-status` and claims only active, unclaimed compensation with quota. Inactive or already claimed is not a failure; failed reads are shown separately. |
| Buddy blind boxes | Opening manually in Tasks **spends growth energy**. Automatic opening after travel is off by default. If enabled, it opens once when Buddy is idle and eligible to depart. |
| Blind box checks | Both modes check travel state and skip while in transit, awaiting a reward or unsure of the state. A confirmed account without Buddy can open its first box. Tasks shows which accounts are traveling or awaiting a reward and excludes them from bulk opening. |
| Growth draws and physical prizes | Run history records prize names. A physical prize or address flag prompts you to enter shipping details in the Growth Center and links to the record. It stays visible while the record is retained; response fields need live-account verification. |
| Daily check-in | Magpie claims it. The plugin reads `checkin-activity-status` to verify and uses the newer same-day record. |
| Night-owl task | Runs within the eligible Beijing-time window, at most once per account per day. |

The automatic switches for skill sharing, campaign App chats and blind boxes are in Settings › Tasks & conversation.

**WorkBuddy AI (international)**

| Task | How it runs |
| --- | --- |
| Schedule and streaks | Separate switch and times under Today's Schedule. Activity lights the heatmap and builds the streak; day 14 redeems 50 credits, day 28 redeems 150. |
| Daily check-in | Use “WorkBuddy AI · Daily check-in” in Magpie’s official plugin. Plus only displays the result and credits. The daily web activity reward is separate. |
| Daily activity reward | A Bonus Pack of 30 or 50 credits requires one completed web chat. Desktop activity reports do not count. |
| Web conversation | Defaults to 10:31, once a day. Creates a chat via workbuddy.ai, asks for a one-word reply, waits for completion and ends the chat. WorkBuddy normally lists two usage requests. |
| Models and credits | Picks an available free model first. Hy3 was measured as free during its offer. With no usable free model it falls back to DeepSeek-V4.1-Flash (about 0.6 credits). You can choose a model in Settings. Only an explicit model quota refusal during conversation creation triggers a fallback. An account error, a full session list, or a failure after creation does not start a second conversation. |
| Turn off web chats | Disable the daily web conversation in Settings or clear its slot. No activity reward is earned through the automated chat, but the streak continues. |
| Reward arrival | Observed the following morning at 02:00–07:00 Beijing time. The board shows the amount received today or that it has not arrived; the ledger preserves any upstream reason. Without a matching log, a 30- or 50-credit WorkBuddy AI Bonus Pack is inferred to be a daily activity reward only when its reason is missing or one of the two generic labels 「活动发放」 / `Campaign gift`. The summary gives a recognized category priority. |
| Limits | Growth levels count real client use only; the plugin does not simulate them or list them on the board or in alerts. No Buddy travel is requested, tracked or displayed; rings show activity and growth only. |

**Failures, sleep and restart**

| Situation | What happens |
| --- | --- |
| Three days of format failures for one task | HTTP 400 from `/v2/report` pauses automatic reporting for that task. A successful manual run clears the pause. |
| Three consecutive network errors on one route | Timeouts, refused connections or resets (`ECONNRESET`) pause new scheduled runs on that route for 10 minutes. Manual runs are still available and a successful request on the same route clears the pause. The two versions share a pause only when they use the same proxy; direct connections and different proxies are tracked separately. |
| Wake or restart | Catches up on slots due that day after sleep, retries failures and avoids duplicate runs after a restart. |

### Board spending and Usage

- The board shows credits earned today, personal spending and a seven-day spending trend separately for China and International. The default is Today. Use the date menu to pick Yesterday, Last 7 days or a date, or click a trend bar. The version-order button is available when showing both versions. The account list can sort by spending. Credits earned still show only today's grants and can be filtered by source.
- The Usage tab defaults to Today. Select All to combine China personal, International personal and deduplicated enterprise team spending with per-scope subtotals (grants still count personal accounts only), or switch to China, International or Enterprise separately. Other date options are 7 days, one month, six months, all available history and a custom interval (up to 366 days). Click a bar to drill into its day or month. Account filters (including enterprise accounts) apply to totals, charts, rankings and recent deductions; the Enterprise view focuses on team spending and each login's own model breakdown and deductions.
- Totals use Beijing time and come from WorkBuddy billing, including directly billed client usage, rather than Magpie gateway token counts. The latest seven days refresh with the board. Older spending comes from the local daily ledger, with missing dates requested on demand. All History shows the available records and automatically checks gaps in the last six months. Unavailable dates are not counted as zero; old dates retain only daily summaries, and past grants not already recorded are not reconstructed.
- Each balance refresh checks the returned packages against the archive, including dates older than seven days when still available. No extra request is made. Missing or conflicting evidence leaves the original amount on file, excluding the unresolved portion. Newly observed credits within seven days count once. With pending entries but no confirmed gain, Usage shows “—” rather than zero. Historical coverage needs live-account verification.

### Board views and account details

**Accounts and credits**

| Where | What it shows |
| --- | --- |
| Updates and balances | Read-only. Balances refresh about every three minutes, and deductions are still polled every minute. Seven-day usage refreshes about every 15 minutes and on the next refresh after midnight. China accounts signed in or out in Magpie appear within half a minute. Personal totals are separate by version, to two decimal places. |
| Enterprise allowances | Separate from personal credits. Shows monthly team allowance, usage, reset time and daily team totals. Requests from this account are folded separately. |
| Credit history | Seven days of grants, with time, amount, source, credit left and expiry, plus totals by source and spending. Same-name grants expire separately; each 「国内运营裂变包」 grant has its own 20 days. |
| Today's receipts | China and international receipts are tracked separately by the Beijing calendar day of the grant, excluding enterprise allowances. One personal account uses a compact strip. With multiple personal accounts in a version, select a source to see what each account received from it, or click anywhere in the header row to expand or collapse it. Collapsing shows only the total and clears its source filter. Unattributed receipts go under Other; unread accounts are not counted as zero. |
| Credit sources | The ledger preserves the upstream grant reason. If it is missing, the dashboard first matches a nearby run or Magpie check-in for the same account and amount, then tries the WorkBuddy AI daily-activity heuristic. With no evidence it shows “source unconfirmed.” The summary counts Buddy Station check-ins under Daily Check-in and only splits broad growth-program grants when a Growth Task, Buddy Travel or streak redemption record matches. A streak redemption requires a unique match on the same account's tier amount and grant timing. Otherwise the credits stay under Other. Other grant reasons need live-account verification. |
| Charges | Up to 50 charged requests in the last seven days, with time, cost to two decimal places, model and client. Shows 10 initially; choose Show more for the rest. |
| Request totals | Shows charged and free counts; earlier requests count only in totals. |
| Growth and campaigns | Open the task count to see energy, Buddies, streak tiers and unfinished tasks. Campaigns show progress and claim state. Manual items such as invitations appear in Tasks only. |
| Daily check-in | Both versions show personal check-in results. When automatic check-in is off, the board points you to Magpie's official plugin and identifies any individually excluded account. Completed check-ins still show today's result and credits. Enterprise accounts have no check-in row. |

**Views and operations**

| View | How to use it |
| --- | --- |
| List groups | China and WorkBuddy AI each show their balance and account count. China shows today's progress, growth and 7-day use; WorkBuddy AI shows today's reward and 7-day use. |
| Group order | Move the lower group up to reorder the list, rings and widgets. Personal accounts come first. Open an account for credit packages, usage, tasks and travel. |
| Account rows | Collapsed by default, with a credit bar colored by each grant's expiry, today's rings and a 7-day trend. WorkBuddy AI accounts carry the international label. |
| Rings | One account at a time: activity, travel and task rings, expiry timeline and usage. |
| Widgets | One measure per tile: expiring credits, today, Buddies, energy, personal credits by version, enterprise allowance, 7-day use and growth tasks. |
| Task filters | China personal accounts only. Filter by claimable, automatic, manual or locked; group by account or state. |
| Task order | Drag the six-dot handle or use Alt+arrows to reorder accounts and the four cards. Order is saved locally; status grouping remains by state. Cards keep their own height. |
| Task actions | Travel sits beside blind boxes, and compensation beside campaigns. Travel can be claimed and sent at once; open boxes and claim compensation per account or in bulk; campaign actions follow the status. |
| Model catalog | Refreshes about every 30 minutes, or on the next refresh after a source login changes or a known offer expires. China and WorkBuddy AI each have lists; WorkBuddy AI requires a `workbuddy-ai` sign-in. An enterprise tab appears only for an enterprise login and follows its own configuration. |
| Model information | Available models come first; WorkBuddy AI Pro-only models are dimmed. Click a model ID to copy it. Shows context, credit multiplier, limited-time free offers, night discounts and subscriber priority. Multipliers of 3 or more are orange. |
| Reasoning levels | WorkBuddy's native options, such as `low high max`. Default is bold; 「可关」 means thinking can be switched off, 「固定」 means only one level, and 「—」 means no level was listed. |

**Schedule, alerts and model quota**

| What you see | What it means |
| --- | --- |
| Today's Schedule | The result of each slot and its next run. |
| Board alerts | Groups expired logins, failed reads, credits expiring within two days and network/proxy pauses. Other alerts fold away: credits expiring within ten days, enterprise resets and check-in notes. |
| Quota exhausted (429 / 6004) | Each model has a 24-hour allowance per account. A refused request records the reset time. The plugin doesn't probe models, and WorkBuddy doesn't expose remaining quota. |
| Queued (429 / 6020) | Capacity limits can queue personal and enterprise requests. The position and wait are recorded and disappear at the estimated time; a queued model is checked again at most hourly. |
| Finding quota records | Below 7-day usage in account details or under the Model quota summary and monitoring notes. No record does not mean the model was probed. |
| Record sources | The plugin does not send its own China chat probes. WorkBuddy AI's activity chat records a failure only when it hits one. Magpie can also report `exceeded retry limit, last status: 429` after queue retries. |

### Entry points and settings

| Where | What you can do |
| --- | --- |
| Magpie sidebar | Board, Usage, Accounts & health, Tasks, Schedule & Logs and Models. Board shows the account count; Tasks badges due compensation, failed compensation reads and unsupported tasks only. |
| Navigation and views | The control left of the title switches between horizontal tabs and sidebar and remembers the choice. Wide sidebar is resizable; narrow uses icons. The board's view picker shares a row with the version filter. In Settings → Navigation order, drag tabs or use the arrows; saving applies the same order to both layouts. |
| Refresh and schedule | Refresh beside the update time. Use the separate Today's Schedule switches for each version; manual runs still work. |
| Plugin version | The running plugin version appears below the title, before the balance update time. |
| Run now | Run all, Buddy travel, growth tasks or claim-only from beside the run history. |
| Add account | Choose a version. Magpie runs `magpie plugin login workbuddy` or `magpie plugin login workbuddy-ai` and opens the browser. Re-signing in replaces the account's old sign-in. |
| Credentials | Magpie manages sign-in. The plugin does not handle login tokens or import/export account files. |
| Local panel | http://127.0.0.1:3439, local access only. Select accounts, see the last 100 runs or edit times and proxies. Use sidebar settings when the panel isn't reachable from outside Docker. |
| GitHub | Open the repository beside the title in the desktop app or local panel. In the Magpie web sidebar, including Docker deployments, copy the repository address and open it in your browser. If clipboard access is blocked, copy the address manually. |

The Settings button opens four groups:

| Group | What it controls |
| --- | --- |
| Schedule | Each version's slots and random offset. |
| WorkBuddy AI | Daily web conversation and its model. |
| Tasks | Automatic skill sharing and opening blind boxes after travel. |
| Network and time zone | Time zone, default HTTP proxy and WorkBuddy AI proxy. See [Settings and data](#settings-and-data) for inheritance and direct connections. |

</details>

## Default schedule

New installations follow Magpie’s time zone, falling back to the service host or container when unset. Upgrades keep the saved zone. In either panel, General settings → Task time zone lets you choose Beijing, US Pacific, US Eastern, UTC or a custom IANA name such as `Asia/Tokyo`. Both US options adjust for daylight saving time. Official check-ins for both editions still roll over at Beijing midnight.

Edit each version's times in Settings; clearing a kind's slots disables that kind.

| Time | China | WorkBuddy AI |
| --- | --- | --- |
| 01:01 | Night-owl task | — |
| 09:01, 21:01 | Activity, Buddy travel, streak rewards | Activity, streak rewards |
| 09:11, 21:11 | Growth tasks | — |
| 10:01, 22:11 | Claim-only sweep | — |
| 10:31 | — | Web conversation (daily activity reward, once a day) |

- Pause each version separately in Today's Schedule. Pausing Plus schedules does not pause daily check-in in Magpie’s official plugin.
- Slots run up to 10 minutes early or late by default. Today's Schedule shows the actual time. Set the random offset to 0 to disable it.
- Scheduled retries are at least 15 minutes apart, with at most three attempts per slot.
- Pruning job history does not rerun completed slots. If an upgrade cannot recover an older slot's outcome, that slot does not run again automatically that day.

<details>
<summary>Execution details and schedule migration</summary>

**Execution details**

| Area | Rule |
| --- | --- |
| Checks and spacing | Checks every 30 seconds, up to 24 times per kind. Scheduled accounts are spaced 5–45 seconds apart. The night-owl task stays within 23:00–08:00. |
| Rate limits and repeats | Waits and retries HTTP 429 during the run; persistent limits show “retry later,” not failed. Successful streak activity is not repeated that day. Travel and task rewards are checked against WorkBuddy's state. |
| Blind boxes after travel | If enabled, opens after claiming travel and before departure without adding another slot. |

**Schedule migration**

| Version | What changes |
| --- | --- |
| 0.7.2 defaults | Only untouched old defaults move to the times above; custom slots stay unchanged. |
| 0.5.6 or earlier | WorkBuddy AI keeps its times. Adds 10:31 if the web slot is missing; a previously disabled international schedule stays paused. |
| 0.5.9 and missing sweep slots | Ignores obsolete WorkBuddy AI growth slots. Adds 10:01 and 22:11 when claim-only slots are missing. |

</details>

## Tools and terminal

The card under Plugins → Installed shows the tools and the Magpie MCP address.

| Tool | Use |
| --- | --- |
| `status` | China accounts, runs and schedule settings |
| `run` | Start an action; `all` covers activity, growth tasks, travel and streak rewards |
| `schedules` | Show or switch schedules (`enabled` for China, `intlEnabled` for WorkBuddy AI); edit times in the web panel |
| `board` | Credit balances, package expiry, 7-day usage, travel and streak |

You can also run these commands from the source or installation folder:

```sh
bun cli.mjs status
bun cli.mjs run all
bun cli.mjs board
bun cli.mjs pause
bun cli.mjs resume
```

<details>
<summary>More actions and arguments</summary>

| Action | Command or argument |
| --- | --- |
| Activity and growth | `activity`, `tasks` |
| Claim-only, travel and rewards | `sweep`, `travel`, `bonus` |
| Night-owl and inspection | `night`, `inspect` |
| Single task | `task` needs a task code, e.g. `{"actions":["task"],"accounts":["cn:…"],"task":"chat_5"}`. |
| Buddy blind boxes | `buddy` opens the smaller of the available quota and single-open cap; it spends growth energy. |
| Official compensation | `compensation` reads first and claims only active, unclaimed compensation with quota. |

Use the returned run ID to check the result in the panel or through `status`.

</details>

<details>
<summary>How the Magpie page works</summary>

| Area | Details |
| --- | --- |
| Snapshot and refresh | The sandbox cannot access the network. It reloads the service-written `page/data.js` every 15 seconds. The snapshot has no credentials; a warning appears when it is over 25 minutes old. |
| Requests | After Magpie confirms a new task was saved in time, the sidebar reopens once to let the host read the original request, unless a matching receipt has already arrived. It does not rewrite the options or reopen on a timeout, late response, or restored request. If no receipt arrives within 30 seconds of submission, the sidebar shows that the task’s status is unconfirmed. It may already be running. Checking status rereads the snapshot and reports the result; viewing run history does not submit work. Do not repeat the run from the local panel. An acceptance receipt does not mean the task has finished. |
| Reopening the sidebar | The restored page reads the saved options. Manually reopening the full sidebar can wake the host and deliver a previously saved request. Checking status only reads the snapshot. The service reuses recent receipts by request ID and rejects requests first received at least 10 minutes after submission. If an expired request has no receipt, the sidebar unlocks and prompts you to check the original run history. |
| Plugin updates | The open page loads the new version after an update. |

</details>

## Queue, run history and logs

Schedule & Logs has the queue, run history and logs. The queue shows running, queued, paused and completed work by account; panels stack in narrow windows.

<img src="docs/images/queue.png" alt="Schedule page: queue and task settings" width="880">

- **Concurrency:** One account at a time by default, up to three. Actions for the same account stay sequential.
- **Retry and stop:** Expand a record for request time, status and wait. Retry only re-runs failed accounts and actions; Stop also clears queued work.
- **Logs:** Filter task, conversation or system logs for failures. Conversation logs record outcomes, not prompts.

<details>
<summary>Queue, account health and task details</summary>

| Area | Details |
| --- | --- |
| Changing concurrency | Limit covers all batches. Lowering it lets active accounts finish before the new limit is applied. |
| Rate-limit retries | Without `Retry-After`, HTTP 429 waits 5 seconds then 20 seconds, up to three requests. See [Default schedule](#default-schedule) for scheduled retries. Missing older retry details are not invented. |

**Accounts & health**

Turning off a WorkBuddy account in Magpie removes it from the Plus board and Accounts & health, and stops polling and new tasks for that account. It reappears on the next board refresh after being turned back on; saved history stays intact. Pausing tasks in Plus stops tasks only and leaves board updates on.

| Area | Details |
| --- | --- |
| Filters | Counts for all accounts, China personal, WorkBuddy AI personal, enterprise and abnormal. Paused accounts are included under abnormal. Type is shown under the account name. |
| Health | Three columns show the account, health and next schedule, and pause controls. Health shows last success, consecutive failures and cooldown. When Magpie supplies a structured per-account renewal diagnostic for the current sign-in, Plus distinguishes server rejection, a network failure and a failed save. A dashboard HTTP 401 alone only prompts you to check the sign-in. |
| Individual actions | Expand for diagnostics and the recent retry chain; pause or resume tasks for one account. |
| Batch actions | Three equal-width buttons: Refresh balance, Pause account tasks and Clear selection. |
| Other account features | Check-in, growth and travel stay on the board; sign-in and renewal belong to Magpie. |

**Tasks and check-in**

| Area | Details |
| --- | --- |
| Official compensation | Queries before individual or bulk claiming; warns at 48 hours remaining and in board alerts. A failed query is reported separately. |
| Main actions | Run all and Open all are primary; Claim pending rewards remains secondary. |
| No boxes | Disabled Open all has no number, and a disabled Open blind box appears for each row. Counts appear only when boxes are available. |
| Nothing to claim | Claim all and Claim stay visible but disabled. Failed status reads still offer Re-query. |
| Opening boxes | Manual opening spends energy. `buddyAuto` is off by default. When enabled, it opens while idle or after claiming a travel reward, then checks travel state again before departure. |
| Daily check-in | Both versions read the newer same-day record from upstream or Magpie; neither yesterday's nor undated data counts. Buddy check-in and growth-plan streaks are shown separately. |

Compensation, blind-box, dynamic-expert and check-in protocol changes still **need live-account verification**. The Buddy check-in campaign shows its official status and streak, not an inferred date range.

</details>

## Settings and data

| Location | Contents |
| --- | --- |
| `~/.config/workbuddy-plus/config.json` | Schedule, account, task and network settings |
| `~/.config/workbuddy-plus/state.json` | Run history, de-duplication and paused tasks |
| `state-backup-*/state.json` in the same directory | Original file kept when the backend detects corrupt run state; do not overwrite the active state file |
| `~/.config/workbuddy-plus/service.log` | Service log |
| `usage-history.json` | Local daily ledger of hashed account identities, credits spent and earned, request counts and per-model totals; no request text or credentials |
| `page/data.js` in the plugin | Board snapshot for Magpie, updated by the service |
| `~/Library/LaunchAgents/io.github.sabercomo.magpie-workbuddy-plus.plist` | Optional macOS background launch |

**Port:** Defaults to local-only `127.0.0.1:3439`. In Magpie, find the name with `magpie plugin list`, then change the port:

```sh
magpie plugin options <plugin name> '{"port":4389}'
```

- Standalone runs use `WORKBUDDY_PLUS_PORT`. For the macOS background service, reinstall with the new value and set the Magpie plugin to the same port.
- A reserved port or one held by another program is logged and the service exits. If WorkBuddy Plus already owns the port, duplicate Windows instances started by Magpie exit. Other standalone instances wait to take over.
- Only one background service can use a data directory at a time. To run independent instances on different ports, set a separate `WORKBUDDY_PLUS_DIR` for each. If an older service is still running on another port, stop it before starting the new one; older versions do not recognize the lock.

<details>
<summary>Configuration keys and data directories</summary>

| Setting | Keys |
| --- | --- |
| Schedules | `enabled` and `schedules` (China), `intlEnabled` and `intlSchedules` (WorkBuddy AI), `spread` (random offset in minutes) |
| Accounts | `disabledAccounts`, `pausedAccounts` (pauses tasks, keeps the board updating) |
| WorkBuddy AI web chat | `intlWeb`, `intlWebModel` (`auto` prefers a free model) |
| Automatic tasks | `skillShare`, `campaignApp`, `buddyAuto`; campaign App chat and automatic box opening are off by default |
| Concurrency and caching | `concurrency`, `tasksCacheTtl`, `progressCacheHours` |
| Network | `proxy`, `intlProxy` |

| Area | Details |
| --- | --- |
| Task list cache | `tasksCacheTtl`: 20 seconds by default (0–120), separated by account, site and client. Accepting, reporting or claiming invalidates it. |
| Progress cache | `progressCacheHours`: 6 hours by default (0–24). Used only to display a failed read with its time and error; never used to execute tasks. Set either cache to 0 to disable it. |
| Magpie launch | The service reads `plugin-auth.json` from Magpie's active data directory, including portable and relocated installations. |
| Standalone launch | Defaults to `~/.config/magpie` and follows `XDG_CONFIG_HOME`. Override it with `WORKBUDDY_PLUS_MAGPIE_DIR`; set this plugin's directory with `WORKBUDDY_PLUS_DIR`. |
| macOS service lock | If the data directory is reported as in use, an idle port alone does not make the lock safe to remove. Plus reclaims a reused PID only when the current local process started after the lock marker. If it cannot confirm that, it leaves the lock, settings and history intact. |
| Windows sign-in | If Add account cannot find Magpie, sign in from Providers or put the Magpie installation directory on PATH and restart Magpie. |
| Sign-in and renewal | Magpie owns both. The Plus service always treats sign-in state as read-only. Only the opt-in sync module on a follower can write entries it imported. |
| Old renewal slots | Upgrades remove renewal slots for both versions; other slots stay as set. |
| Storage and privacy | Magpie storage changes may require an update here. Released source does not include personal account files, settings or run history. |

</details>

### Manage accounts across devices

<details>
<summary>Share WorkBuddy accounts (off by default)</summary>

Set up the same **private storage target** and sync passphrase in Magpie on all devices: a private GitHub repository (same branch and folder), WebDAV, or S3. Open WorkBuddy Plus → Settings → Account sync. Choose 主机 (master) on one device, select the accounts to share and save. Choose 从机 (follower) on the other devices and save. Check 状态 (Status) for the result. This setting is not available in the standalone panel.

- Browser-signed-in personal and enterprise OAuth accounts and explicitly selected API keys are supported. Enterprise accounts stay read-only in Plus; API keys are for Magpie only. Snapshots are encrypted locally and contain no refresh tokens, desktop sign-ins, or schedules. Update Plus on all devices before sharing enterprise accounts or API keys. To revoke a previously shared API key, revoke it in WorkBuddy.
- WebDAV requires Basic authentication, HTTPS, strong ETags, and exclusive collection locks; S3 requires conditional writes. Before the first write, anonymous reads of the snapshot path must return 401 or 403. A 404 cannot prove the object will be private once written, so Plus refuses to sync. Plus will not fall back to unconditional overwrites. HTTP is only allowed on loopback for testing. Changing storage changes the sync group: stop the old master before enabling the new destination. Old snapshots are not moved. Real storage and two-device renewal still need testing.
- Followers keep their own sign-ins and skip conflicts. After receiving a new snapshot, followers remove unshared accounts only from the entries this module imported. Plus pauses both automatic schedules on followers without changing the saved switches or times; manual runs and board access continue. A master also pauses automated schedules until it has confirmed its publishing lease.
- On the master, choose 停止共享并清除从机 under 共享账号 and confirm. Plus publishes a clear-marked empty snapshot; followers delete only the entries this module imported and keep their own sign-ins. The master keeps renewing the empty lease until you turn sync off, so a device that comes back later is cleared too. Older Plus versions ignore the empty snapshot; update every device first. Clearing does not revoke tokens or API keys already issued; revoke a shared API key in WorkBuddy.
- Status shows the current lease and snapshot generation. Devices are identified by random IDs, not hostnames. A follower that can reach sync storage writes a heartbeat at most once every 10 minutes, even while waiting for a snapshot. It reports the last seen time and applied generation; after 30 minutes without a heartbeat it is shown as offline. Read-only followers can still receive accounts, but cannot send heartbeats.
- 立即同步 next to 状态 syncs once with the saved role; the Magpie tool `sync_now` does the same. Neither enables an off device or saves unsaved account selections.
- A successful sync confirms snapshot transfer, not that WorkBuddy accepts the current access credential. If Magpie reports revoked OAuth renewal credentials or a signed-out account on the master, sign in again under Providers on the master, then run 立即同步 so followers can receive the new access credential. Plus neither renews nor shares refresh credentials.
- Before [switching masters](#switch-the-sync-master), turn Plus sync off on the old master. This does not delete imports or revoke previously shared credentials.
- If you use the standalone [WorkBuddy Sync](https://github.com/NotoChen/magpie-workbuddy-sync), disable it on all related devices before enabling Plus sync. Plus uses a separate snapshot path, does not read the old snapshot, and does not automatically remove entries the old plugin imported.

</details>

#### Switch the sync master

1. On the old master, open Magpie → WorkBuddy Plus → Settings → Account sync. Set the local role to 「关闭」 (Off) and save.
2. Open the same settings on the new device. With the role set to 「从机」 (Follower), 「切换为主机」 (Switch to master) appears next to Status. You can select API keys already synced to the new device. OAuth accounts need renewable sign-ins in Magpie on the new device before you can select them for sharing.
3. Select 「切换为主机」, select the accounts to share, and save. The new master starts publishing after the old lease expires, which can take up to 10 minutes.

<details>
<summary>Import OAuth sign-ins in a batch</summary>

If you already have valid sign-in files supported by [Magpie's official WorkBuddy plugin](https://github.com/magpie-community/plugins/blob/6495fb6095a03eb0ba98178395d44ac90a53387b/packages/workbuddy/index.mjs#L2535-L2550) and containing only the accounts to move, use “Import accounts from a file…” under the corresponding WorkBuddy provider on the new machine. This is a one-time migration, not a Plus sync feature. Without a supported file, or if its refresh credential is no longer valid, sign in again. Magpie's [whole-machine sync and backups](https://github.com/yetone/magpie/blob/7281f97bed6d10f7160ed084fc4c98d316370cc5/docs/subsystems/sync-backup.md#L468-L477) do not carry rotating OAuth sign-ins and cannot migrate these accounts.

Before importing, stop the old machine's relevant Magpie services and any other clients that can renew those accounts, and wait for in-flight renewals to finish. Turning off Plus sync alone does not stop Magpie renewal. Import rotates the refresh credential, so the old sign-in can no longer renew. If the new machine already has a sign-in for the same account that you want to keep, use it rather than importing again. Verify with one non-critical account first. Confirm the accounts work on the new machine before selecting them on the new Plus master. Do not upload sign-in files or your entire account configuration to the sync repository. Batch import across devices still needs testing with real accounts.

</details>

<details>
<summary>Proxy settings and troubleshooting</summary>

| Area | Details |
| --- | --- |
| Proxy address | Default HTTP proxy applies to China; empty means direct. WorkBuddy AI inherits it if blank, goes direct with `direct`, or uses its own address. |
| Runtime | Proxied requests need Bun. Node.js 22+ can run tests or a service without a proxy. |
| Environment variables | Magpie and the macOS installer isolate `HTTP_PROXY`, `HTTPS_PROXY` and `ALL_PROXY`. On Bun older than 1.4.3, unset all variants, including lowercase, before a manual launch. |
| Connection error | Check that the address and port are listening. If direct works, clear the relevant proxy, save and refresh. |
| 503 or container deployment | For `503 Service Unavailable`, check access to the hostname in the error. Docker and NAS deployments must reach the proxy from Magpie's own environment. |

</details>

<details>
<summary>What the board reads</summary>

| Data | Source and boundary |
| --- | --- |
| Personal credits and enterprise allowance | `get-user-resource` for grants; `get-enterprise-user-usage` and `get-user-daily-usage` for enterprise monthly allowance and daily usage. |
| Request usage | `get-user-request-usage` provides credit, counts and models. Only the time, credits, model and client of the most recent 50 charged requests are kept, not request contents. |
| Growth Center and compensation | Reads tasks, energy, Buddy collection, box quota (`buddy/quota`), draws, travel, streak and `compensation-status`. The board is read-only and does not claim. |
| Daily check-in | For each provider and login, Plus reads Magpie’s switches and `plugin-checkin.json` and verifies the result against `checkin-activity-status`. It never calls `daily-checkin` or writes Magpie’s switches or records. |
| Models and plan | Reads `/v3/config` and `get-user-resource-summary` for models, multipliers, subscription tiers and offers. No model calls, no credit spent. |
| Account used for model lookups | The first China personal account, the first enterprise account, or a signed-in `workbuddy-ai` account, respectively. |
| Web conversation and probes | No active quota probes. The daily WorkBuddy AI web conversation sends one real chat and none of your conversation content. |

</details>

## Updating and stopping

**Installed through Magpie:** Update in Magpie under Extensions → Plugins → Installed. To opt in to automatic updates, use the WorkBuddy Plus switch there (Magpie v0.1.5308 or later). The old Plus switch does not turn on the Magpie switch. For unpinned GitHub installs, Magpie follows the repository's default branch, not just its stable releases. To install only releases, choose a release tag manually. An install fixed to a tag or commit, including a commit installed by the old Plus updater, does not follow the default branch; see Pinned install below to switch. Older Magpie versions and source or image-bundled copies can still be updated manually as before. Reopen the sidebar if it still shows the old version.

**GitHub install doesn't see updates:** Check the full Plus source in `magpie plugin list`. A tag or commit after `#` is checked at that fixed ref; an unpinned GitHub install still checks GitHub, not npm. To follow stable releases through npm, run `magpie plugin add npm:magpie-workbuddy-plus` where Magpie runs (inside the same container for Docker). On Magpie v0.1.5624 this replaces the install without uninstalling it first and keeps plugin options, the auto-update switch, Plus settings and history. Check afterward that the plugin list shows only one copy of Plus.

**macOS background service:** Update in the source folder and reinstall. Settings and history stay in place.

```sh
git pull --ff-only
bun install.mjs
```

Turning off the plugin in Magpie only disables its tools. **To stop automatic tasks, turn off both Today's Schedule switches first**, or run `bun cli.mjs pause` to pause both.

<details>
<summary>Pinned versions, older upgrades and recent changes</summary>

| Case | What to do |
| --- | --- |
| Pinned install | If `magpie plugin list` shows a tag or commit suffix (such as `#v0.8.24`), switch to npm as explained above for stable releases. To follow the GitHub default branch, use the install source `github:sabercomo/magpie-workbuddy-plus` without a `#` suffix. Do not delete Plus settings or history. |
| From 0.5.5 onward | Magpie asks the old service to hand off when loading an update. It waits until the current job finishes, retrying each minute. |
| 0.5.4 or earlier | Stop the old service once, or log out, restart the computer or restart the container. |

**v0.8.55 changes**

- Fixes failed re-login banners that could not be dismissed and stayed after the account was restored manually. Failed notices now have a close button and disappear automatically after recovery.

**v0.8.54 changes**

- Scheduled-task deduplication now survives timezone changes, retries failed work in its original slot, and covers date boundaries, restarts, and DST.

**v0.8.53 changes**

- Usage history keeps new grants with missing units out of confirmed credits. Matching evidence from a later response updates historical totals. The live balance is unchanged, and existing confirmed records without original unit evidence are not rewritten automatically.

**v0.8.52 changes**

- Both the Magpie sidebar and standalone panel now offer a task time-zone picker. New installs follow Magpie; upgrades retain the saved time zone.
- China and international check-in status both roll over at Beijing midnight, independently of the task schedule.

**v0.8.51 changes**

- Usage reconciles archived gains by account and Beijing date. Matching credits still count; resource points are removed only when the itemized amounts explain the difference. Expand the collapsed history row to see original values, credits counted and unresolved discrepancies. Pending items leave the net change blank and show a verified subtotal. Spending and spend backfill are unchanged. ([#85](https://github.com/sabercomo/magpie-workbuddy-plus/pull/85))

**v0.8.50 changes**

- **After upgrading:** If you enabled international check-in only in Plus, turn on “WorkBuddy AI · Daily check-in” in Magpie’s official WorkBuddy plugin. Plus no longer checks in or offers a switch, and does not change Magpie’s settings. International activity, web sessions and streak rewards are unchanged.
- Both dashboards show check-in results and credits without claiming rewards. An unchecked day no longer implies automatic check-in is on. Each version has its own reminder, with separate notices for individually excluded accounts.
- If the old switch is still visible in the Magpie sidebar, leave Plus settings and choose **View → Force Reload** in Magpie.

**v0.8.49 changes**

- Fixes the personal board counting cloud-service resource points in the conversation credit balance, total allowance, expiry list and credit history. Supports `credit`, `credits` and legacy credit packages with no unit. ([#83](https://github.com/sabercomo/magpie-workbuddy-plus/issues/83))

**v0.8.48 changes**

- Fixes international check-in requests continuing after the switch is turned off during a run. Activity checks, claims and rate-limit retries that have not been sent are skipped. In-flight requests are not canceled, and other international tasks are unchanged. ([#81](https://github.com/sabercomo/magpie-workbuddy-plus/pull/81))

**v0.8.47 changes**

- Adds an International check-in switch, off by default on upgrades as well. Other WorkBuddy AI tasks are unchanged. The setting notes that [Magpie’s official WorkBuddy plugin now supports international check-in](https://github.com/magpie-community/plugins/pull/2538).

**v0.8.46 changes**

- In the board and Accounts & health, the “Sign in again” menu recommends signing in through the WorkBuddy plugin first. Opening the login address manually remains a fallback.
- After signing in again, Plus verifies the board status with the current credentials and prevents duplicate sign-ins for that account during verification. The action disappears once verified; if the new credentials still return 401 or have expired, you can sign in again ([#79](https://github.com/sabercomo/magpie-workbuddy-plus/pull/79)).

**v0.8.45 changes**

- Only accounts whose sign-in is no longer valid show a “Sign in again” button. In the board list it sits beside the warning on the same line; Accounts & health applies the same rule. Open the link manually for that account or use Magpie’s browser configuration. Magpie still handles sign-in and renewal ([#77](https://github.com/sabercomo/magpie-workbuddy-plus/pull/77)).
- Disabling an account in Magpie now also stops new requests and retries for a Plus task already running on that account. Requests already sent can finish ([#75](https://github.com/sabercomo/magpie-workbuddy-plus/pull/75)).
- Fixed the sidebar sometimes loading a previous bootstrap script after consecutive plugin upgrades ([#76](https://github.com/sabercomo/magpie-workbuddy-plus/pull/76)).

**v0.8.43 changes**

- Fixed the fallback link for “Add account”: Plus now waits for a complete line before showing the URL, even if Magpie writes it in chunks. This applies to both China and international accounts ([#74](https://github.com/sabercomo/magpie-workbuddy-plus/pull/74)).
- Fixed the Magpie sidebar loading stale scripts or styles after an update. The sidebar defers the upgrade reload while Settings is open or an operation is awaiting confirmation ([#73](https://github.com/sabercomo/magpie-workbuddy-plus/pull/73)).
- If npm publishing is interrupted, rerunning the workflow checks any existing package and resumes install verification without uploading the same version again ([#72](https://github.com/sabercomo/magpie-workbuddy-plus/pull/72)).

**v0.8.42 changes**

- When an account is disabled in Magpie, Plus no longer starts queued polling, rate-limit retries, or later model reads for that account. Requests already sent can finish.
- If Plus cannot temporarily read Magpie's account switches, it stops starting new reads for that round, keeps the last dashboard and update time, and checks again on the next refresh. Re-enabling the account restores display and reads without changing its history.

**v0.8.41 changes**

- Fixed long statuses such as “Partial failure” overflowing or wrapping below the time in Schedule & Logs. Time and status stay on the first line, with the task name on the second. In narrower windows, whole cards wrap. Hover over a failure badge to see how many times the slot ran. This applies to the Magpie sidebar and local dashboard; schedules and results are unchanged.
- When the Magpie sidebar detects updated frontend files, it reloads via a build-specific URL and keeps the current tab. It does not interrupt the page while a task receipt is pending.
- npm releases first go to a pending tag. The workflow checks the original download URL and tarball integrity, then installs the package with an empty cache using the same Bun version as Magpie. Only then does it move `latest`, so automatic updates do not pick up a package whose tarball still returns 404 ([#69](https://github.com/sabercomo/magpie-workbuddy-plus/pull/69)).

**v0.8.40 changes**

- Respect each account’s on/off switch in Magpie. Turning it off hides it from Plus and stops polling and task dispatch for that account. Turning it back on restores it on the next refresh, with its history intact ([#66](https://github.com/sabercomo/magpie-workbuddy-plus/issues/66)).
- Fixed update handoff treating a local connection reset (`ECONNRESET`) as if the background service were absent. Plus now reads its status once more, without resending the handoff request or removing the data directory lock because of the reset ([#64](https://github.com/sabercomo/magpie-workbuddy-plus/issues/64)).

**v0.8.39 changes**

- Fixed Add Account being canceled before the browser opened. One click opens Magpie’s official sign-in page again for both WorkBuddy China and WorkBuddy AI. The interface and browser sign-in flow are unchanged.

**v0.8.38 changes**

- Fixed a macOS startup failure that incorrectly reported the data directory as busy after another process reused the old service PID. The old lock is reclaimed only when the current process can be confirmed to have started after the lock marker. If that cannot be confirmed, the lock, settings and history are left intact ([#63](https://github.com/sabercomo/magpie-workbuddy-plus/issues/63)).
- Clarified which official WorkBuddy plugin versions provide renewal diagnostics ([#58](https://github.com/sabercomo/magpie-workbuddy-plus/pull/58)); the isolated Linux Magpie smoke test remains a CI pilot and does not affect the plugin runtime ([#62](https://github.com/sabercomo/magpie-workbuddy-plus/pull/62)).

**v0.8.37 changes**

- Buddy blind boxes: Tasks disables individual and bulk opening when travel status is unknown or the travel or quota check fails. Accounts confirmed to have no Buddy can still open their first box.
- The backend checks travel status again just before opening a box. An empty account list is rejected instead of being treated as all accounts.

**v0.8.36 changes**

- Fixed Buddy blind boxes appearing available while a cat is traveling or awaiting its travel reward. Tasks shows why a box cannot be opened, and bulk opening only submits eligible accounts. The server still checks travel state before opening.

**v0.8.35 changes**

- The dashboard list and Accounts & health support reading structured per-account renewal diagnostics supplied by Magpie: server rejection, a network failure, or an unsaved sign-in. The dashboard only replaces the credits message when no balance is available. Ordinary credit-read failures and check-in results are unchanged.
- The checked [official WorkBuddy 0.2.64](https://github.com/magpie-community/plugins/commit/8aed325979d7b34b14133f37457d184243ae6bbc) and [Magpie v0.1.5913](https://github.com/yetone/magpie/blob/v0.1.5913/internal/plugin/host.js#L1600-L1605) log renewal failures but do not produce the `workbuddy-renewal-status` files required by Plus. Updating to these versions does not enable specific classifications. Inspect Magpie's logs (`magpie log`) for details; Plus does not infer account ownership or renewal causes from log lines.
- A specific reason requires a diagnostic from Magpie. An HTTP 401 alone only prompts users to check their sign-in. Plus does not renew sign-ins or add a renewal schedule.

**v0.8.33 changes**

- Dashboard refreshes use the configured concurrency limit and preserve account order. A limit of 1 still refreshes accounts one at a time.
- The Magpie sidebar and local dashboard skip redundant renders when dashboard data has not materially changed.
- Cache unchanged routing-log results and sidebar file fingerprints, reuse timezone and dashboard computations, and reduce redundant task-progress writes.
- When a follower polls account sync, it reuses the validated decrypted snapshot if the snapshot and passphrase are unchanged.
- Remove obsolete UI mockups from the repository without changing the current layout.

**v0.8.32 changes**

- Fixed a Magpie sidebar delivery failure: if registering the receipt destination briefly times out, Plus retries registration once and forwards the original request only after registration succeeds. Expiry and duplicate protection remain unchanged; requests with unknown outcomes are not resent ([#22](https://github.com/sabercomo/magpie-workbuddy-plus/issues/22)).

**v0.8.31 changes**

- Fixed the Magpie sidebar returning to the dashboard after saving settings or submitting a task. Settings stays open after saving, and task submissions keep the current tab ([#42](https://github.com/sabercomo/magpie-workbuddy-plus/issues/42)).

**v0.8.30 changes**

- On Windows, if `Get-Process` cannot read the start time for a PID recorded in an old service lock, Plus checks CIM before deciding whether that PID was reused. If the start time is still unknown, Plus leaves the lock, settings and history alone ([#40](https://github.com/sabercomo/magpie-workbuddy-plus/pull/40)).
- Documented how to switch an existing GitHub install to npm without uninstalling Plus first ([#38](https://github.com/sabercomo/magpie-workbuddy-plus/issues/38)).

**v0.8.29 changes**

- Upgraded the Usage chart to a zero-dependency SVG chart with a one-click toggle between diverging bars and smooth area curves. The bar view uses a unified-scale dynamic zero baseline, vertical gradient bars, dashed gridlines, daily/monthly average reference lines and direct bar labels (switching to upward spend-only bars for Enterprise); the curve view draws monotone cubic Bezier areas that break across missing dates.
- Added an edge-aware floating tooltip card on hover and keyboard focus, unified the neutral segmented toolbar track, removed redundant defensive caveats from the Usage UI, and consolidated data-boundary notes in [DEFENSIVE_NOTES.txt](DEFENSIVE_NOTES.txt).

**v0.8.28 changes**

- The board defaults to today's spending and keeps China and International separate. Each group shows today's grants, the selected period's spending and a seven-day trend. Switch group priority or sort the list by spending ([#39](https://github.com/sabercomo/magpie-workbuddy-plus/issues/39)).
- The new Usage tab filters by scope (All, China, International or Enterprise), date and account. It has a drill-down gain-and-spend chart plus account and model rankings. All includes enterprise spending deduplicated by team; only personal accounts contribute grants, and balances remain separate.
- Recent data is saved as daily summaries, and earlier spending is read on demand. Missing dates are not zero. Deduction details remain limited to recent requests, with no request text or credentials stored.
- In Settings → Navigation order, drag tabs, use the arrows or restore the default. The saved order applies to horizontal tabs and the plugin sidebar.

**v0.8.27 changes**

- Fix missed follow rewards in WorkBuddy China. Growth-task runs and reward sweeps now verify WeChat Official Account and Channels follows first, then claim 50 credits and 5 growth energy only after WorkBuddy confirms completion. You still need to follow both accounts yourself for 24 hours.

**v0.8.26 changes**

- Fix a Windows startup failure when an unrelated process reuses the PID recorded in an old service lock. Plus only reclaims the lock when it can confirm that the process started after the lock file was created. Settings and run history are untouched ([#36](https://github.com/sabercomo/magpie-workbuddy-plus/issues/36)).
- In the model catalog, the base model keeps the shared name even if a variant comes first. Variants get a suffix; model order and credit multipliers are unchanged.

**v0.8.25 changes**

- Both Plus settings panels and the backend no longer have a separate auto-updater. Use Magpie's own switch if you want automatic updates.
- Recover startup from a corrupt run state file. The original is backed up first. If the run state cannot be recovered, the board comes back while that day's scheduled tasks are paused; they resume the next day under your existing settings. Accounts and settings are unchanged.

**v0.8.24 changes**

- After Magpie renews a China or international account, Plus picks up the new expiry on its next background refresh instead of waiting for the cached board to expire. Magpie still handles renewal.

**v0.8.23 changes**

- This version introduced Plus's separate Auto-update switch. It was removed in v0.8.25 in favor of Magpie's switch.

**v0.8.22 changes**

- The Magpie sidebar now checks the local snapshot once a second for a brief window if the first board data is not ready. It returns to the 15-second interval after data arrives, without reloading the sidebar or sending extra requests to WorkBuddy.

**v0.8.21 changes**

- If Linux or Docker reports a legacy service lock, stop every backend sharing that data directory before running the offline recovery command below. It backs up only the old `.service-lock` without removing state, settings or `.service-lease`. It refuses to run while a current backend holds the kernel lease. Older backends did not hold that lease, so Plus cannot automatically verify their exit across containers.

```sh
# Run from the updated plugin directory in Linux with access to the same volume. Use the actual data directory.
WORKBUDDY_PLUS_DIR=/config/home/.config/workbuddy-plus bun cli.mjs recover-legacy-lock --confirm-all-stopped
```

Start the updated backend after recovery succeeds. Without Bun or flock, you can still move the old `.service-lock` out of the data directory from the Docker host after confirming all backends are stopped. Do not delete it.

**v0.8.20 changes**

- When the plugin cannot reach the service, the sidebar now states the reason and what to do next: no response, a startup failure or a port in use, plus the service log location. On Windows a connection timeout points to the firewall. These were previously written only to the Magpie log.
- Run now, Add account and Settings are dimmed and cannot be used while the service is unreachable. They come back by themselves when it answers again. A board updated within the last 25 minutes is not replaced.

**v0.8.19 changes**

- If the first status check times out during an upgrade, Plus retries it once and requests a handoff if the listener responds with an older version. Persistent timeouts report the port and service log path in the Magpie plugin log; no process is force-stopped.

**v0.8.18 changes**

- Upgrades skip empty entries in saved schedule slots so they no longer prevent startup. Other schedule results, run history and settings are preserved.
- The Run now and Add account menus stay within the sidebar and local panel when the header wraps or the panel narrows.

**v0.8.17 changes**

- The GitHub button in the Magpie web sidebar, including Docker deployments, copies the repository address. If clipboard access is unavailable, the address is shown for manual copying. The desktop app and local panel still open the repository directly.
- The running plugin version appears below the title, before the balance update time.
- Pending Events and Model Quota match the dashboard's rounded lists and can be expanded or collapsed by clicking the entire row. The Accounts & Health table uses the same rounded corners.

**v0.8.16 changes**

- On Linux with `flock`, a new Docker container can take over the same data volume after a crash. Two services still cannot use the same data directory at once.
- If an older version already left a `.service-lock`, first make sure every older service sharing the data directory has stopped. Move `.service-lock` out of that directory, then start the new version. Keep the configuration and state files. Environments without `flock` still use the previous locking method.

**v0.8.15 changes**

- One background process owns each data directory, even across different ports. Upgrades still wait for active jobs before taking over.
- Scheduled slots store their outcomes separately from execution history. A completed slot does not rerun after a restart just because its job record has been pruned.
- Connection failure counts, pauses and recovery are scoped to each route. China and WorkBuddy AI share a pause only when they use the same proxy; a successful international direct connection does not clear a China proxy pause.
- Balances still refresh about every three minutes, and deductions are still polled every minute. Seven-day usage and model catalogs now refresh about every 15 and 30 minutes, respectively. Late deduction polls cannot overwrite a new snapshot, and a poll without a usable cursor starts five minutes back.
- The source includes a [read-only Windows background diagnostic](scripts/diagnose-windows.ps1) for local ports, TCP and HTTP. It does not change system settings or start or stop the service.

**v0.8.14 changes**

- Fix Today’s Receipts reusing one reward record for multiple grants of the same amount. Each ordinary reward record can match at most one grant. Credits whose source cannot be confirmed stay under Other; receipt totals are unchanged.

**v0.8.13 changes**

- Today’s Receipts counts growth-program credits as Streak Rewards only when a unique redemption log for the same account matches the configured tier amount and grant time. Unmatched receipts stay under Other; totals are unchanged.

**v0.8.12 changes**

- Correct the Today’s Receipts categories: count Buddy Station check-ins separately, and split growth-program grants only when their logs match. WorkBuddy AI no longer counts a draw or an explicitly unknown Bonus Pack reason as a daily activity reward. Receipt totals are unchanged.

**v0.8.11 changes**

- Open the repository directly from the GitHub link beside the title. The entire Today’s Receipts header toggles the details for multiple accounts and stays on one line in narrow panels.

**v0.8.10 changes**

- The dashboard shows credits actually received today (Beijing time) separately for WorkBuddy China and WorkBuddy AI. With multiple accounts, view the sources or collapse to a compact row; a single account uses the compact row.

**v0.8.9 changes**

- Skip the current Buddy travel run when the claim endpoint explicitly reports no unclaimed reward. This is no longer logged as a failure and does not retry the claim, start a trip, or open a blind box. Other refusals and account restrictions are still handled as before.

**v0.8.8 changes**

- Fix the local panel going offline when a Windows Magpie plugin reload stops the Plus background service ([#22](https://github.com/sabercomo/magpie-workbuddy-plus/issues/22)).
- Log the local address and troubleshooting guidance when a Windows connection to the background service times out.
- Select or deselect all shared accounts at once. Changes take effect only after saving settings.
- Fix accounts that Magpie saved as renewable local sign-ins being excluded from sharing when they still carry a sync marker ([#20](https://github.com/sabercomo/magpie-workbuddy-plus/issues/20)).
- Document migration using Magpie's batch import of supported sign-in files. Plus sync continues to share only OAuth access credentials.

**v0.8.7 changes**

- Fix an expired request without a receipt locking the sidebar after an update. Restoring the page and checking status remain read-only. Check the original run in the schedule and history view.
- The Magpie sidebar and Installed list share the Plus icon. Magpie builds that support compact rows show Plus on one line; select “Tools · Page” to see the full details and copy the MCP address. Older hosts keep their existing layout.
- When a campaign run receives HTTP 410 or code `12331`, the board stops showing stale tasks for that account and campaign. The marker lasts up to 10 minutes and clears sooner if a later view or claim write succeeds. It does not affect other accounts or campaigns.

**v0.8.6 changes**

- Fix duplicate executions when old and new sidebar requests arrive interleaved. The sidebar looks up receipts by request ID and shows the result of a status check.

**v0.8.5 changes**

- Fix the initial sidebar task handoff without replaying timed-out or restored requests. International web tasks only switch models on an explicit quota refusal during creation. Closed campaigns stop claiming, and credit packages use precise current-cycle values.

**v0.8.4 changes**

- The sidebar no longer waits indefinitely for a task receipt. After 30 seconds you can check status and run history without resubmitting. Snapshot writes are isolated per directory; repeating the last request only republishes its receipt.

**v0.8.3 changes**

- Fixed the standalone panel error and duplicate schedule fields when an older service keeps running after an update ([#21](https://github.com/sabercomo/magpie-workbuddy-plus/issues/21)). Both pages show upgrade instructions and block settings saves when the schedule data is incompatible. If the standalone panel recovers but Magpie still shows “This page stopped working”, report the Magpie build, Plus version and first error from the window console (redact accounts and credentials). The generic error card alone does not identify a cause.
- Account sync expands to explicitly selected API keys, enterprise OAuth, WebDAV and S3, with lease, device heartbeat and master switching details.
- Account sync adds 停止共享并清除从机: the master publishes a clear-marked empty snapshot, followers remove the entries this module imported and keep their own sign-ins; older followers reject the empty snapshot. Clearing does not revoke credentials already issued.
- Account sync adds an 立即同步 button next to 状态: it forces one poll with the saved role and does not enable sync on an off device.

**v0.8.2 changes**

- Skill sharing now reports using the share channel ID. An incomplete receipt triggers neither reporting nor claiming. Task credit still needs verification with a real account.
- A model restriction or temporary rate limit does not pause an account's schedules for the day solely because its code is `11140`. Explicit account restrictions still pause them.

**v0.8.1 changes**

Adds Settings → Account sync, off by default. Updating does not start account sync or change schedules. To try it, follow “Share WorkBuddy accounts across devices” above. If you use the standalone WorkBuddy Sync plugin, disable it first.

**v0.8.0 changes**

| Area | Change |
| --- | --- |
| Credentials | Fixes credentials appearing in local status and config replies. The panel, Magpie tools and CLI now mask proxy addresses. |
| Saving settings | Merges changes into the latest configuration and preserves concurrent settings and stored proxy credentials. The international proxy can still inherit when blank or bypass proxying with `direct`. |
| Board alerts | The entire summary toggles expansion, like Model quota. The board keeps the expanded state on refresh. |

</details>

<details>
<summary><b>Removing the macOS background install completely</b></summary>

```sh
launchctl bootout "gui/$(id -u)" "$HOME/Library/LaunchAgents/io.github.sabercomo.magpie-workbuddy-plus.plist"
magpie plugin rm "$HOME/Applications/Magpie-WorkBuddy-Plus"
```

Then delete the install folder and plist. You can keep settings and history in `~/.config/workbuddy-plus`. Remove any separate repository-address installation from Magpie's plugin list.

</details>

## Development

No npm dependencies to install. Tests use mock accounts and upstream responses and do not reach personal accounts or real reward services.

```sh
npm test
```

Tests cover accounts and schedules, tasks and claims, the board and models, and security and failure handling.

<details>
<summary>Full test coverage</summary>

**Accounts, schedules and migration**

| Area | Coverage |
| --- | --- |
| Account selection | China and WorkBuddy AI account reads |
| Schedule settings | Independent switches and slots, including older config migration<br>Minute-01 defaults without overwriting custom times |
| Service handoff | Service replacement after an update |
| Sign-in and data | Add-account flow<br>Read-only account files and migration of old renewal slots |
| Schedule de-duplication | Scheduled work does not run twice |

**Tasks, campaigns and claims**

| Area | Coverage |
| --- | --- |
| Claim-only sweep | Accepts pending tasks and claims reached growth and campaign rewards without sending behavior events |
| Mini-program | Event formats and rewards for `Sequential_Tasks_4` to `7` |
| App and web sessions | Campaign App cloud chat and untrusted box URL rejection<br>WorkBuddy AI web model choice and fallback |
| International check-in | Read-only status; legacy settings and retries never trigger check-in |
| Client channels | Desktop, web and mini-program event reporting and claims, including ordered unlocks and temporarily unavailable acceptance |
| Campaigns | Reads, runs and claims reached tasks only; 12304 is not a failure<br>Campaign App chat defaults off and requires opt-in |
| Official compensation | Reads before claiming; no campaign and already-claimed states never claim, and read failures remain errors |
| Buddy blind boxes | Quota and per-open cap<br>Opening after travel defaults off |
| Expert tasks | Dynamic expert `jump_url` parsing |
| Check-in records | Later of the upstream and Magpie records |
| Skill sharing | Share channels and daily reuse<br>Automatic-share switch and single-task execution |
| Task availability | Unsupported tasks are hidden |
| Run all | Never calls daily check-in for either version |
| Growth and travel | Growth progress<br>Travel rewards<br>Growth task categories |
| WorkBuddy AI reward | Web conversation and daily activity reward |

**Board, interface and models**

| Area | Coverage |
| --- | --- |
| Board and task list | Account board<br>Per-account task list |
| List operations | Filters and grouping<br>Reordering accounts and the four action cards |
| Empty states | Unavailable boxes or compensation disable buttons without a zero count |
| Work cards | Buddy travel, campaigns, compensation and blind boxes |
| Credit totals and to-dos | Personal totals separate from enterprise allowances<br>Manual to-do counts |
| Switches | Pill-switch settings persist |
| Accounts & health | Three-column table<br>WorkBuddy AI personal and enterprise filters |
| Diagnostics and batch actions | Retry chains and three equal-width batch buttons |
| Navigation | Horizontal tabs and sidebar switch |
| Campaign alerts | Board campaign status and manual-item alerts |
| Credits and usage | Package merging and expiry dates<br>Usage paging and charge details |
| Model quota | 429 reset parsing, queue detection and display |
| Saving in Magpie | Saving settings and showing save failures on the Magpie page |
| Panel and catalog | Panel operations<br>Model catalog including reasoning levels and the enterprise list |

**Security, failures and local service**

| Area | Coverage |
| --- | --- |
| Format errors | Three-day pause and manual recovery |
| Network errors | Transport failures stop the current round<br>Consecutive failures pause schedules and allow manual recovery |
| Account restrictions | Upstream restrictions pause scheduled work for the day |
| Credentials | Status responses contain no credentials<br>Board snapshots contain no credentials |
| Request protection | Page request de-duplication<br>Rate-limit retries |
| Local service | Local HTTP boundary<br>Service port |

</details>

Generate README screenshots with `sh docs/screenshots.sh`. `docs/demo-data.mjs` writes mock accounts and headless Chrome renders the Magpie theme.

The `magpie-plugin` GitHub topic makes the repository discoverable in Magpie's unofficial catalog; it does not imply review or endorsement.

## License and credits

MIT. Account sync reuses the encryption module from [NotoChen's Magpie WorkBuddy Sync](https://github.com/NotoChen/magpie-workbuddy-sync) and adapts its GitHub sync client, file locks and master lease logic. Thanks to NotoChen for sharing the implementation in [#20](https://github.com/sabercomo/magpie-workbuddy-plus/issues/20).

Credit package merging and usage paging are adapted from [zseeu1/wbkit](https://github.com/zseeu1/wbkit) (MIT); reading the enterprise allowance follows Magpie's WorkBuddy plugin. Task and campaign work also references:

- `ardeyouxipianyi/workbuddy2api-hub`: growth-task codes and event shapes, travel/streak, check-in results and skill-share channels. The original repo is currently unavailable. [M-strange's community fork](https://github.com/M-strange/workbuddy2api-hub) informed Buddy blind boxes, expert-task `jump_url` resolution and the later-of-two check-in rule.
- [jichie/magpie-workbuddy-tasks](https://github.com/jichie/magpie-workbuddy-tasks): the Buddy blind-box quota/open flow and its default-off schedule.
- [misakano7545/workbuddy2api-panel](https://github.com/misakano7545/workbuddy2api-panel): desktop, web and mini-program report channels, the task center, claim-only sweep, and campaign and skill-share flows; official compensation status semantics from [linguo2625469/workbuddy2api-panel](https://github.com/linguo2625469/workbuddy2api-panel).
- [L0NE-6/WorkBuddy-Daily](https://github.com/L0NE-6/WorkBuddy-Daily): the event shapes for `Sequential_Tasks_4` to `7`, and the App campaign conversation flow.

Exact revisions, files and licenses are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
