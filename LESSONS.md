# 维护经验

这里记录已经复现或有发布记录佐证的维护经验。每条写清下一次该做什么、为什么，以及去哪里核对。尚未证实的故障归因留在 Issue，不写成结论。正式职责、授权和验收标准以 [AGENTS.md](AGENTS.md) 为准。

## 开工先对照远端，别从旧维护分支直接发版

维护工作树用来隔离改动，不代表它会自动跟上 `main`。开工先更新远端引用，核对 `origin/main`、已发布标签和相关 PR，再从最新主线做最小改动。保留其他工作树的未提交改动；主线在验证后有推进，就重新核对基线并验证最终版本。

2026-12-05 核对时，维护分支仍停在 v0.8.26，落后 `origin/main` 五个提交；部分改动已经随 v0.8.27–v0.8.30 发布。直接在维护分支上继续发版，会漏掉主线上的更新。见 [v0.8.26 到 v0.8.30 的差异](https://github.com/sabercomo/magpie-workbuddy-plus/compare/v0.8.26...v0.8.30)。

## 排查升级，先看实际安装源，再查版本

分别核对插件的安装源（以及是否固定到提交）、本机安装版本和公开发布版本。验证换源或升级时，使用隔离环境，检查原有配置和执行记录是否保留。用户说界面显示「已是最新」，不能据此确认安装已跟上正式版。

[#38](https://github.com/sabercomo/magpie-workbuddy-plus/issues/38#issuecomment-7420923864) 已复现一条旧版自带更新器将安装源写成固定 Git 提交的路径，并验证了从旧源原位切换到 npm。用户机器究竟如何写入固定地址仍需日志确认。[Magpie #9032](https://github.com/yetone/magpie/issues/9032) 跟踪的是提示文案误报，修正提示本身不会解除安装源固定。

## 回收旧锁必须有证据，查不到就保留

Windows 上，活着的 PID 可能已被复用，不能只用 PID 存活判断锁的归属。进程创建时间能证明当前进程晚于锁标记时才按复用处理；拿不到时间或结果有歧义时保留锁，不删除配置或状态来绕过启动问题。回归测试同时覆盖可回收的旧锁、应保留的锁、配置和执行记录不变；涉及系统查询时再用目标 PowerShell 版本验证。

[#36](https://github.com/sabercomo/magpie-workbuddy-plus/issues/36) 对应 v0.8.26 的 Windows PID 复用修复；[#40](https://github.com/sabercomo/magpie-workbuddy-plus/pull/40) 补上 `Get-Process` 无法提供创建时间时的 CIM 回退。[Windows CI](https://github.com/sabercomo/magpie-workbuddy-plus/actions/runs/47387604873) 和 [回归用例](test/storage-runner.test.mjs) 分别验证了目标环境和判断边界。

## 看板仍报账号过期，先对照缓存和 Magpie 凭据元数据

Magpie 已经续期但 Plus 还报过期时，先比较状态接口和看板读到的到期时间，再检查缓存是否失效。用虚构凭据模拟 Magpie 原子替换文件，覆盖国内版和国际版，并断言 Plus 不写认证文件、响应不带令牌；不要靠手动续期或真实账号来验证缓存修复。

[#34](https://github.com/sabercomo/magpie-workbuddy-plus/pull/34) 修复了状态接口已读到新到期时间、看板仍使用旧缓存的问题，随 [v0.8.24](https://github.com/sabercomo/magpie-workbuddy-plus/releases/tag/v0.8.24) 发布。见 [看板缓存回归用例](test/storage-runner.test.mjs)。

重登失败横幅的自动关闭同样需要恢复证据：不能只看凭据未过期、没有 HTTP 401 或整张看板的更新时间。v0.8.55 的虚构账号复审复现了 HTTP 503 时误隐藏；旧的健康快照和失败前开始的刷新也不能证明恢复。应核验本次失败后目标账号当前凭据的余额读取成功，保留正常零积分和手动关闭语义。回归同时跑两个界面入口，覆盖传输失败、其他账号刷新、凭据更换和新一次重登。见 [后端用例](test/relogin.test.mjs) 与 [双端用例](test/ui.test.mjs)。

## GitHub Release 和 npm 同版本可下载，才算发完

打标签前对最终版本跑隔离的 Node 22 Docker 离线全量测试，并核对标签、`package.json` 和中英文升级说明。GitHub Release 创建后，再核对该标签的发布工作流及 npm 公共仓库的同版本包。GitHub 已发、npm 待核验时继续查原标签和工作流；不升版本重发，不手动发布第二份包。

[v0.8.30 正式发布](https://github.com/sabercomo/magpie-workbuddy-plus/releases/tag/v0.8.30) 触发了 [Publish to npm](https://github.com/sabercomo/magpie-workbuddy-plus/actions/runs/47388326134)，npm 上可下载 [同一版本](https://www.npmjs.com/package/magpie-workbuddy-plus/v/0.8.30)。实际发布步骤归 [发布工作流](.github/workflows/publish-npm.yml) 维护。

[v0.8.40](https://github.com/sabercomo/magpie-workbuddy-plus/releases/tag/v0.8.40) 的 npm 版本信息已公开，但 Magpie 用的原始 tarball URL 一度仍返回被缓存的 HTTP 404；加查询参数绕过缓存虽然能下载，却不能证明普通升级成功。发布工作流先保留在 `pending`，校验公开原始 URL 的内容并让干净的 Bun 通过包名和版本正常安装后再切 `latest`。

2026-12-11 对 [#69](https://github.com/sabercomo/magpie-workbuddy-plus/pull/69) 的离线复审复现了两条异常路径：安装验收遇到 HTTP 503 直接退出；模拟上传成功后在写入 job 输出前杀死进程，重跑再次调用 publish 并因版本已存在失败。发布前按精确版本核对归档完整性；同版本匹配只恢复输出，冲突立即停止，CLI 结果不明时只查状态、不重复写入。临时 HTTP 或传输错误按有限预算重试，完整性冲突不重试；恢复后仍必须通过独立的原始 tarball 和正常安装验收。见 [离线回归用例](test/npm-release-recovery.test.mjs)。上述故障为模拟 registry 注入，不是线上故障报告。

## 侧栏修复要从真实 Magpie 宿主触发并等到重载

在隔离 Magpie 中触发侧栏任务，等沙箱页面真实重载，再检查仍在原来的标签页、任务没有重复执行；设置保存后还要检查回执在另一次任务和重载后仍正确。只有 DOM 或 mock 的断言，不足以证实宿主的 options 写入与重载流程正常。

[#42](https://github.com/sabercomo/magpie-workbuddy-plus/issues/42) 报告了侧栏触发任务后回到总览。对应修复见 [#43](https://github.com/sabercomo/magpie-workbuddy-plus/pull/43) 和 [v0.8.31](https://github.com/sabercomo/magpie-workbuddy-plus/releases/tag/v0.8.31)；目标宿主路径用 [隔离 Magpie 实测脚本](scripts/maintenance-sidebar.mjs) 验证，发布不代表报告者已确认。

排查“页面请求已过期”时，拒绝旧请求的测试只说明防重复保护正常，不能验证新任务成功投递。[#22](https://github.com/sabercomo/magpie-workbuddy-plus/issues/22) 的隔离复现中，临时让快照目录注册超时，v0.8.31 的侧栏已提交、后台却没有任务；重试快照目录注册后，应看到同一个请求的回执和恰好一项后台任务。不要凭过期回执推断用户环境的具体故障，也不要重发结果未确定的任务。

本机替换侧栏静态文件后，版本号可先随 `data.js` 快照更新，已打开的 Magpie 窗口却仍使用旧脚本或样式。定时卡片修复的本机 v0.8.41 验收中，页面已显示新版号但仍渲染 `部分失败 3/3`；用 Magpie 的 **View → Force Reload** 重新加载后，实测徽标不再越过卡片边缘。以实际界面为准，不把文件哈希或刷新余额当作前端验收，也不必重启网关。

## 添加账号出现 sign-in canceled，先查登录命令的输入

Magpie 会在打开浏览器前输出不带换行的 `Sign in anyway? [y/N]`。如果后台进程关闭了标准输入，命令会按默认的 N 取消，还没进入网页登录。回归测试把提示拆成多段输出，检查后台回复后才出现登录地址，并等输出流关闭后再读取最终错误。见 [回归用例](test/storage-runner.test.mjs)。

## 排查账号停用，按 Magpie 登录槽位对齐

`plugin-auth.json` 有登录凭据不等于账号处于启用状态。Magpie 把插件账号开关保存在 `logins.json`，用 `agent` 和 `home` 关联供应商及登录槽位，不能按展示名查找。首选账号的 `on` 可能被省略。回归同时覆盖同名账号、两端、停用后零轮询和重新启用。

## 交接中连接重置不等于端口空闲

升级交接读状态遇到 `ECONNRESET` 时，只再读一次来确认后台状态，不重发交接写请求，也不因连接重置移走数据目录锁。回归覆盖重置后服务恢复、端口确实未监听，以及持续重置三种情况；不能用这条回归推断 [#64](https://github.com/sabercomo/magpie-workbuddy-plus/issues/64) 的旧锁成因。

## 接力检查点不能只保证原子写文件

[#47](https://github.com/sabercomo/magpie-workbuddy-plus/pull/47) 的独立临时目录测试复现了旧写入者在校验后暂停、另一个进程清理并占位、旧写入者随后覆盖或删除新任务的竞争。原子 rename 只保证文件完整，不保证读取、校验、更新的整体原子性。下一次修改接力流程时，用独立进程和明确暂停点验证 claim/save/clear 互斥、revision 防陈旧写入、同名任务重新占位、阶段单向转换及发布版本/合并 SHA 固定；同时验证整个写入型主循环排他，异常退出时保留锁，不能把顺序测试或 CI 绿灯当作并发安全的证据。见 [接力回归测试](test/maintenance-work.test.mjs)。
