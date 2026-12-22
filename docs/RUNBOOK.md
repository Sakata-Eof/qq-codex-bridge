# 运行与维护

在项目根目录执行维护命令。`.ps1` 入口在 Windows PowerShell 中运行，其他系统使用 npm 前台入口。现有实例不需要重复安装、重新配对或重填凭据。

## 日常入口

首次部署在 `npm ci` 后按[运行环境检查](#运行环境检查)核对依赖，再运行 `./Install.ps1`，自动识别 Node.js 24 或更高版本，安装当前用户的登录启动任务及开始菜单入口，并启动、打开控制台。`./Install.ps1 -NoBrowser` 只安装并启动后台。Node 路径保存在 `runtime/windows-host.json`；路径失效时从进程及当前用户、机器 PATH 重新发现，不再依赖特定机器的 Node 安装目录。媒体环境仍需单独核对，见[换机或重新安装](#换机或重新安装)。

日常在开始菜单搜索“Codex QQ 控制台”或“Codex QQ 消息历史”，也可直接运行脚本：

```powershell
./Start.ps1
./Start.ps1 -History
./Start.ps1 -NoBrowser
./Restart.ps1
./Restart.ps1 -OpenBrowser
./Status.ps1
./Stop.ps1
```

同一浏览器验证登录后，可收藏 `http://127.0.0.1:17329/` 和 `/history`。新浏览器、Cookie 清除或登录过期时，通过启动入口重新验证。验证链接和 `runtime/setup-url.txt` 含管理凭据，不应分享。

统一安装入口可重复运行，也用于升级旧入口：先验证 Node、依赖及计划任务归属，已有实例安全停机成功后才更新任务、快捷方式并启动新守护。服务忙碌或停机结果未确认时会终止安装，先处理对应任务再重试。原 `./Install-Launchers.ps1` 和 `./Install-Autostart.ps1` 保留，分别重建开始菜单入口、安装或更新当前用户的登录启动任务 `QQ-Codex-Bridge` 并启动守护；快捷方式副本放在 `exports/launchers/`。启动器由 Windows 自带的 .NET 编译器生成到 `runtime/launchers/`，通过 `CreateNoWindow` 启动 PowerShell，服务子进程也不创建控制台窗口。任务等待守护退出，以保留单实例和失败退出状态。

自启发生在当前用户登录后。登录任务还每分钟尝试运行守护；服务进程退出或连续健康检查失败由守护恢复，守护或任务被结束后由下次周期尝试恢复。手动禁用、删除计划任务后不会自动恢复；关机、睡眠或尚未登录时不能处理 QQ。周期触发是恢复机会，不代表服务一定能在一分钟内就绪，依赖错误仍需排查。完整重启电脑后的登录启动仍需受控验收。

`./Restart.ps1` 先请求安全停机，确认服务和守护退出后再启动，默认不打开浏览器；加 `-OpenBrowser` 可打开控制台。服务拒绝停机或停机结果未确认时会报错终止，不继续重启。脚本、启动器或守护更新后也需要重启加载；只重新注册任务不会替换已经运行的旧守护。启动器使用源码摘要命名，升级时不会覆盖仍在运行的程序，生成的 EXE 不纳入 Git。启动器错误及 PowerShell 输出记录在 `runtime/launcher.log`，服务日志仍在原位置。

`./Stop.ps1` 请求安全停机，并写入 `runtime/stop.flag`。主动停机标志持续阻止守护、周期触发及后续登录自动恢复；再次运行 `Start.ps1` 或安装入口才明确恢复。服务忙碌时拒绝停机；需要中断时，先由对应账号在 QQ 使用 `/stop`，再确认任务及投递结束。`./Status.ps1` 分别显示服务、守护、计划任务和主动停机状态，便于区分故障与有意暂停。

`./Uninstall-Autostart.ps1` 先安全停机，成功后移除登录启动计划任务；停机失败则终止卸载。它保留运行数据和开始菜单快捷方式，之后仍可用 `Start.ps1` 手动启动；需恢复自启时重新运行 `Install.ps1`。

## 跨平台前台启动

在当前用户可写的目录克隆项目。准备 Node.js 24 或更高版本，并在运行桥接的系统和用户下安装、登录 Codex。以下命令用于 Windows、Linux 和 macOS，也可在 WSL 使用 Linux 版 Node 和 Codex。

```sh
npm ci
npm run check:env
npm start
```

日志显示本机监听地址后，在本机浏览器打开 `runtime/setup-url.txt` 中包含 `#` 片段的完整链接。这个文件含管理凭据，应仅由本机所有者读取。服务在当前终端前台运行，等任务、审批、投递和导出结束后按 Ctrl+C 退出。同一份源码目录只启动一份服务。Windows 的登录自启、开始菜单和守护由上节的 PowerShell 入口提供。

首次保存机器人凭据后，等控制台显示 QQ READY，再生成配对码并用对应账号私聊机器人。新实例在项目内 `work/qq-users/` 下创建独立工作目录，`work/` 已列入 Git 忽略。文本任务可先独立验收。需要本地转写和视频处理时再装媒体依赖并运行 `npm run check:env -- --media`。`/voice` 语音合成依赖 Windows 语音引擎。

如果旧版已生成配置，且首次配对因默认目录无法创建而失败，先停机，将 `runtime/config.json` 的 `usersRoot` 改为当前用户可写的绝对路径，再启动并配对。

## 配置位置

配置保存在 `runtime/config.json`，日常修改优先使用管理页。需要直接改文件时先安全停机并备份，不将配置内容提交或粘贴到公开问题中。

### QQ 交流风格与表情

普通 QQ 任务每轮显式加载账号自己的 `qq-reactions`（QQ 表情）技能，只负责表情选图、收藏、开关和图片交接，不定义人格、语气或回复长度。账号启动时更新技能并移除桥接托管的旧 `qq-companion/SKILL.md`，旧目录内其他文件保留；已有会话不需要 `/new`。技能只在 QQ 对话中使用，后台记忆回顾不加载它。

交流风格只由当前账号的人格配置决定；未自定义时使用 [默认人格](../defaults/qq-persona.md)。完整人格只通过 turn/start 的具名应用上下文 `qq-persona` 提供，使用稳定的来源键更新；不再复制到普通消息、技能或线程的 developer instructions 中。人格修改后下一新轮次直接应用新配置，保留聊天历史，历史中的旧人格设定不再约束新回复。表情开启时，普通闲聊每轮默认尝试选一张贴切的真实图片，emoji 不代替选图，选图过程不单独报进度；严肃求助或没有合适图片时只用文字。

普通 QQ 对话还默认加载账号自己的 `humanizer-zh`：用来检查最终回复中的空话、重复和模板化措辞，保留事实、确定程度、代码、路径与用户要求的格式；不会把普通消息改作文章润色任务，也不额外输出编辑流程或评分。上游原文、MIT 许可与固定提交见 [来源说明](../skills/humanizer-zh/UPSTREAM.md)。服务重载后，已有会话下一轮即可生效，无需 `/new`；新账号首次启动时自动安装。它不影响桌面 Codex，也不加载到后台记忆回顾。

表情由服务进程内的 `ReactionBroker` 执行，模型终端无需启动 Node。新建会话优先使用 `qq_reaction` 动态工具；已有会话保留上下文，没有该工具时，技能使用 PowerShell 内置 `Invoke-WebRequest` 调用本机回环接口。它们只支持 `pick`、`status`、`import`、`off`、`on`，不接受任意命令或下载地址；后端仍校验本账号目录，收藏需要明确共享确认。选中图片只是准备好本地附件，实际上传和 QQ 投递仍走现有流程。

回环接口凭据是按账号独立生成的 256 位随机 token，与管理页 token、Cookie 分离，不能访问管理 API；账号解绑、目录变更或服务重启后旧凭据失效。客户端文件位于本账号工作目录的 `.qq-reactions/client.json`，只含 endpoint/token，禁止打印全文、转发、提交 Git 或复制到其他文件，按私有运行数据保护。安装时在该目录生成内容为 `*` 的 `.gitignore`，并拒绝 junction/symlink 目录跳转。技能示例只引用这个客户端路径，`CODEX_HOME` 中的技能 `context.json` 不含凭据；旧会话无需读取沙盒可能拒绝访问的私有运行目录，不为此修改 ACL。一次操作固定一个 request ID；当前进程在有界缓存内复用同 ID、同参数结果，ID 改参数会被拒绝，但不提供跨重启持久去重。响应不明确时不换 ID 自动重发。

统一表情库默认位于用户主目录下的 `Pictures/QQ-Codex-表情库`，可用 `reactionLibraryRoot` 指定其他固定绝对目录。本机所有者已授权各 QQ 账号共用图片和索引。各账号项目内的 `.qq-reactions/state.json` 分别保存开关、冷却和近期使用记录。图片会复制到当前账号项目的 `.qq-outgoing/reactions/` 后通过现有附件流程回传，其他聊天、目录与记忆仍然隔离。

正常图片回复只发送正文和独立图片，本次图片附件对应的本地 Markdown 引用不会显示在 QQ 正文中；纯图片回复不发送空文本。超过附件上限、无效路径及普通文件引用保留原文；原始结果保留在本机，`/result` 可显式查看。图片发送失败时仍提供 `/file` 重取入口，不自动重发。

选图先匹配本地已标注、适合自动回复的图片；找不到才向 memecub 搜索固定的“开心”“无语”“震惊”等情绪词，下载结果缓存进同一图库。不发送本地匹配提示、聊天原文或私人图片。后端下载限定 HTTPS 提供商域名、有效图片格式、大小和超时；失败、限额或内容不合适时不反复查询，当轮只回文字。普通自动配图默认没有时间冷却，允许连续对话每轮一张，优先避开最近 3 张；本地合适图片都近期用过时允许复用，不因此触发联网搜索。用户明确索要图片时仍可使用 `requested=true`，但不能绕过关闭状态。QQ 线程保留现有 `workspace-write`、图库及网络边界；限权接口不会扩大终端执行许可、目录 ACL 或沙盒权限，也不读取其他账号的目录。

用户说“别发表情了”可关闭本账号表情，说“恢复表情”可恢复。明确要求“把这张收藏为表情”时，技能才导入当前账号内的图片，并说明它将进入共享图库；收到的普通照片不会自动入库。QQ 客户端个人表情缓存可由本机所有者显式执行 `node scripts/ops/import-qq-reactions.mjs <personal_emoji/Ori 绝对目录>` 导入；它只复制个人表情原图，不读聊天图片或数据库，不修改 QQ 缓存。缓存可能含历史收藏，也不能证明云端收藏已全部同步。导入图默认待审看标注，避免不明内容自动进入回复；重复导入不会覆盖已有的已审看用途标签。全局图库、用途索引与各账号发送状态都属于运行数据，需一同备份，不纳入 Git。

`node scripts/probes/companion.mjs` 使用隔离的合成账号和公开网络图片测试真实 Codex 技能调用及附件交接，不连接 QQ、不读取个人收藏库。它会先搜索一张公开“开心”图片作为夹具；测试结果不代表真实 QQ 客户端已经收件或动图已验收。

`node scripts/probes/reaction-transport.mjs` 使用隔离账号、本地合成图片和临时回环服务检查新会话的动态工具；加 `--legacy` 检查旧会话的 PowerShell 回环路径。两种模式均调用真实模型，不连接 QQ、不使用个人图库、不联网搜索图片。它们用于分别验证传输路径，不代表当前探针、部署或真实 QQ 收件已经通过；运行前先读脚本，按实际结果记录范围。

### 账号与记忆配置

在管理页进入“账号管理”，每个已绑定账号卡片都提供“使用模型”区域。模型列表在首次进入时从该账号的本机 Codex 加载；选择模型和推理强度后点击“保存此账号模型”，仅对该账号下一次任务生效，保留当前会话上下文。选择“继承 Codex 默认”可清除该账号的覆盖设置。任务执行或结果发送期间保存会被拒绝，保留选择，等账号空闲后再保存。状态刷新、切换分区及其他账号目录变更会保留未保存的选择；“刷新模型列表”可重新读取，读取失败可手动重试，保存结果未确认时先刷新核对，不自动重复提交。

点击保存后，按钮和操作区立即显示“正在保存”。服务确认后按钮变为“已保存”，绿色回执显示模型、推理强度和确认时间，并立即更新当前已保存设置；自动刷新保留回执，修改选择后显示“选择尚未保存”。“模型未保存”表示服务明确拒绝，可按原因处理后重新保存；“保存结果尚未确认”表示响应丢失或连接中断，此时先点“核对保存结果”读取当前设置，核对成功前暂停再次保存，页面不会自动重发。

管理页的“账号独立记忆”按已绑定账号提供查看、新增、修改和删除，与 QQ `/memory`、`/remember`、`/forget` 读取同一文件。保存从该账号下一次任务起加载，其他账号保持独立。状态自动更新保留草稿；QQ 或其他页面修改后，旧页面保存会被拒绝。冲突或超时后先复制需要保留的草稿，再点击该账号“刷新记忆”核对结果，不重复点击保存。刷新有未保存草稿时需确认丢弃；读取失败会保留草稿，不能误认为记忆为空。

已有记忆按单列正文展示，点击条目旁的“编辑”修改，“取消编辑”只丢弃该条草稿；保存成功后恢复阅读显示。右侧“添加新记忆”单独用于新增，窄屏时位于列表下方。“全局记忆”和各账号底部的自动记忆设置可展开操作，收起时保留未保存内容。

自动记忆默认开启。各账号在同一区域分别保存“自动记忆”开关和回顾间隔，默认每 10 个成功完成轮次后台提炼一次；关闭立即阻止新的自动写入，已有记忆和手动维护仍然可用。新会话也会主动提炼有长期价值的信息。已有会话升级后保持上下文并先使用后台回顾，后续自然换会话或 `/new` 后启用对话内记忆工具，无须为开启功能强制换会话。

各账号还可独立设置“每日睡眠整理”，默认开启，香港时间每天 03:00 整理前一天 00:00–24:00 的 QQ 对话，主动提炼有原文依据的稳定用户事实、偏好、项目背景和经验。首次启用从当天开始，次日执行，不扫描更早的全部历史。账号忙碌时顺延，每分钟检查一次；无对话就跳过。电脑关机或服务未运行时无法执行，恢复后逐日补做启用以来未开始的日期。关闭自动记忆总开关同时暂停每日写入，单独关闭睡眠不会影响对话中及按轮次的提炼。

每日整理从本账号的持久化历史读取资料，长日分批执行，进度保存在 `memory-sleep-state.json`。单条用户原文超过 8000 字符或助手回答超过 4000 字符时只取前段，页面显示受影响条数。每批开始前先保存游标，失败、超时或运行中重启后不重放该批写入；尚未开始的后续批次继续处理，部分失败单独标记。点“刷新记忆”可查看待整理日期、最近状态及新增/更新数量。整理沿用该账号模型，不发送每日总结 QQ 消息，也不重做旧任务。

条目显示自动或手动来源、类别与原文依据。手动条目，以及手动编辑过的自动条目，都由用户维护；后台不会为了腾空间删除它们。删除内容的摘要哈希保存在账号的 `private-memory.settings.json`，阻止相同内容被直接自动加回；确需恢复时可手动添加。轮次回顾状态在 `memory-review-state.json`，每日进度在 `memory-sleep-state.json`，账号自己的技能副本在 `codex-home/skills/qq-memory-learning/`，这些文件均属于运行数据备份范围，不纳入 Git。按轮次回顾的未提炼原文不跨重启恢复；每日整理可以从持久历史读取已纳入日期，已开始且结果未确认的批次不会重放。

只在需要验证记忆接入时运行 `node scripts/probes/memory-learning.mjs`；它调用真实本机 Codex，使用隔离的合成账号和工作目录，验证普通聊天提炼与后台回顾，不连接 QQ，不改绑定账号记忆。只验证后台部分可加 `--review-only`；`--sleep-only` 使用合成历史和受控日期，验证 03:00 触发、用户事实提炼及不重复执行。报告分别保存到 `exports/verification/reports/memory-learning.json` 或 `memory-sleep.json`。受控时钟探针不能替代生产实例在真实凌晨的定时验收，也不能替代真实 QQ 客户端验收。

| 字段或位置 | 用途与检查 |
| --- | --- |
| `appId`、`clientSecret`、`sandbox` | 专用 QQ 机器人及平台环境；与 Hermes 机器人独立 |
| `adminToken`、`runtime/setup-url.txt` | 本机页面登录；修改凭据后浏览器需重新验证 |
| `users`、`pairingCodes` | 已绑定账号及临时配对码；不要用示例覆盖现有授权 |
| `usersRoot`、账号工作目录及 `allowedRoots` | 工作文件位置与访问边界。新实例的 `usersRoot` 默认是项目内 `work/qq-users/`，升级沿用已保存的根目录和各账号目录，账号目录不得重叠 |
| `codexBinary` | Codex 程序；服务及每个账号进程启动前检查路径，桌面安装的旧版本被移除时重新发现可用版本；显式自定义路径不自动替换，仍需核对对应账号登录 |
| `python`、`whisperModel` | 本地语音识别。默认优先使用 `runtime/asr-venv` 下的 Python，其次从 PATH 查找 `python`，Linux 和 macOS 也会尝试 `python3`。未指定模型时从当前用户的 Hugging Face 缓存发现 faster-whisper-small |
| `ffmpeg`、`ffprobe` | 媒体转换与探测程序 |
| `runtimeToolPaths` | 可选的 `git`、`rg`、`rtk`、`npm` 命令或绝对路径覆盖；显式路径失效时报告缺项，不静默替换 |
| `rotationTurns`、`idleHours` | 下次任务开始时轮换会话的阈值，保留已有设置 |
| 各账号模型设置 | 由管理页或 QQ `/model` 维护，不修改其他账号及桌面 Codex 默认值 |
| `replyFormat` | 默认 Markdown，设为 `plain` 使用纯文本 |
| `releaseNotificationsEnabled` | 仅显式为 `true` 且变更属于 QQ 用户可感知范围时允许发布通知 |

服务默认监听 `127.0.0.1:17329`，Node 入口支持 `QQ_CODEX_PORT`；计划任务不会持久化调用端的环境变量，因此计划任务安装及关联启停只允许默认端口 `17329`，非默认端口会被拒绝。不要将只换端口视为独立开发实例，运行目录、账号数据和机器人网关仍可能冲突。统一路径在 `src/paths.mjs`，默认配置及组装在 `src/app.mjs`，不提供独立运行目录的环境变量开关。

## 运行环境检查

同一个检查脚本可从各系统的 npm 入口运行。

```sh
npm run check:env
npm run check:env -- --media
```

Windows 启动入口读取进程、当前用户和机器的 PATH，合并 Node 与系统工具目录；仅在相关进程内使用，不写用户或机器环境设置。`Resolve-BridgeNode` 临时刷新发现环境后恢复调用终端 PATH。服务统一发现工具并保存本次运行的绝对路径，配置仍保留原始命令或显式路径；默认 Python 和 Whisper 模型不包含固定用户名。显式自定义路径失效时应修正配置，不会悄悄改用别的程序。

```powershell
./Check-Environment.ps1
./Check-Environment.ps1 -Media
# Node 未登记到 PATH 时，可为本次检查显式指定
./Check-Environment.ps1 -NodePath 'C:\Program Files\nodejs\node.exe' -Media
```

PowerShell 检查入口会先解析 Node 绝对路径，再运行 `scripts/ops/check-environment.mjs`。JSON 输出列出已找到和缺少的工具。默认检查在 `coreReady=false` 时返回非零退出码。npm 的 `--media` 或 PowerShell 的 `-Media` 还要求 `mediaReady=true`。此检查只读配置，也可在服务首次启动前运行。

| 结果 | 能说明什么 |
| --- | --- |
| `coreReady` | Node.js 24 或更高版本可用，Codex 程序路径存在 |
| `mediaReady` | Python、FFmpeg/FFprobe 可定位，Python 可发现 faster-whisper 包，模型目录含 `model.bin` 和 `config.json` |
| `tools`、`fasterWhisper`、`whisperModel` | 具体缺项或已解析路径，辅助工具缺少不必然影响文字任务 |

两个就绪字段分别描述宿主核心和媒体依赖，不证明命令沙盒获准执行程序、Codex 已登录、模型权限有效、模型实际加载成功或 QQ 已收到回复。服务启动时记录相同诊断，认证后的 `GET /api/environment` 返回该快照；`Status.ps1` 的 `CoreToolsReady`、`MediaToolsReady` 读取运行服务摘要，取不到时为空，不能当作已通过。新电脑安装、真实 QQ 客户端及完整重启后的验收仍需分别完成。

实际 Codex 命令沙盒可能过滤 PATH，也可能拒绝执行宿主已安装的程序，两者需要分别诊断。每个账号启动时在自己工作目录的 `.qq-runtime/` 生成 `bridge-runtime-tools.json` 和 `bridge-run-tool.mjs`，避免要求沙盒读取私有 `CODEX_HOME`；目录拒绝 junction/symlink 跳转，并生成内容为 `*` 的内部 `.gitignore`。普通 QQ 会话获得统一入口：仅在沙盒允许运行 Node 时，使用清单中的 Node 绝对路径启动 runner，再传工具名及参数。它给本次命令及子进程补齐已发现工具目录，保留执行器过滤后的其他变量与沙盒策略；清单只含 PATH、程序路径及本账号目录，不含凭据。runner 要求当前工作目录属于该账号 `allowedRoots`；npm/npx 由已解析的 Node/CLI 直接执行，不依赖 shell 包装脚本。

宿主找到 Node 或使用绝对路径，都不能授予沙盒执行许可。出现“拒绝访问”时报告实际权限或沙盒限制，不为了配表情修改 ACL、安全策略或反复更换命令环境；内置表情直接使用专用动态工具或限权回环接口，由服务 Node 执行，详见[QQ 交流风格与表情](#qq-交流风格与表情)。独立本机诊断模式下生成的 Node 命令不能当作已拒绝执行的沙盒中的兜底。

新增或升级 Node、Codex、Python、FFmpeg 等工具后，先运行自检，待任务、审批、媒体投递和导出结束后安全重载服务，刷新诊断与账号入口；只安装软件或刷新浏览器不会更新已运行的服务快照。Node 安装位置变化时重新运行 `Install.ps1 -NoBrowser`，其余仅需重载源码或发现结果时使用 `Restart.ps1`。缺失软件或模型需先完成安装配置，不会由桥接自动补齐；失败任务和不明确投递仍不自动重放。

## 健康检查

```powershell
Invoke-RestMethod 'http://127.0.0.1:17329/health'
./Status.ps1
Get-ScheduledTask -TaskName 'QQ-Codex-Bridge' | Select-Object TaskName, State
```

HTTP 存活、守护运行、QQ 在线和 Codex 可执行分别检查。管理页应显示 QQ READY，模型执行还需对应账号的真实成功结果。日志按故障时间限定窗口，分享前脱敏。

| 现象 | 优先检查 |
| --- | --- |
| 页面无法连接 | `/health`、计划任务、`runtime/watchdog.log` 和 `runtime/service.log` |
| 页面提示登录失效 | 用当前浏览器重新打开启动入口，不分享验证链接 |
| 历史转圈或操作延迟 | API 403/超时、所选账号/会话、网络模拟、浏览器绘制及远程软件；在本机直接复核 |
| HTTP 正常但 QQ 不回 | QQ READY、重连日志、配对账号、任务忙碌或等待审批 |
| 任务异常 | 对应账号的 Codex 登录、程序路径、模型权限、审批和媒体处理错误 |
| `spawn ...codex.exe ENOENT` | 目标程序已不存在；核对桌面安装目录及配置路径。账号进程启动前会重新发现被移除的桌面版本，自定义路径需人工修正；不要自动重放原任务 |
| QQ 任务提示无法识别 `node`、`npm` 等命令 | 对照 `Check-Environment.ps1` 和服务环境诊断，核对任务是否使用本账号的统一工具入口；宿主与沙盒 PATH 可能不同，更新工具后需安全重载 |
| Node 绝对路径存在但命令“拒绝访问” | 核对沙盒实际执行许可；宿主自检不等于授权，不改 ACL 或安全策略。表情应使用专用工具或限权接口，不能据此判断图库为空或 QQ 上传失败 |
| `workspace routing discovery failed` | 对应账号 Codex 路由发现、网络与登录状态，见下文 |
| 图片或音频异常 | 来源、下载、转码、ASR、模型能力和 QQ 实际投递分别检查 |

守护通常在进程退出或连续 HTTP 健康检查失败后恢复服务；已安装且启用的计划任务还会每分钟尝试恢复守护。不能仅靠 HTTP 正常证明守护正常，先用 `Status.ps1` 核对；存在主动停机标志时不会自动恢复。确认需要恢复后可运行 `Start.ps1`，需要重载进程则运行 `Restart.ps1`。仍需查明退出原因，单次恢复不能证明根因已修复。

### 服务退出与恢复

`runtime/watchdog.log` 使用 UTC 时间的 JSON Lines。达到 1 MiB 后轮换为 `watchdog.log.1`，保留一份轮换日志。按 `watchdogRun` 和 `servicePid` 对照启动、健康检查、退出和恢复。`service_exited` 记录可取得的退出码、观察时长和原因。`service_restart_scheduled` 记录计划恢复，后续 `service_started.restartAfterPid` 和 `service_healthy` 分别确认新进程已启动和本机 HTTP 健康。QQ 是否上线仍需对照 `service.log` 的网关记录。主动停机时，守护先退出并记录 `watchdog_stopped`，应用再记录 `shutdown_requested`。

服务退出时，守护会从当次 `stderr.log` 末尾最多读取 16 KiB，持久保留采样大小和受控错误类别，例如端口占用、模块缺失、内存不足或权限拒绝。`stderr.log` 仍用于本机检查当前进程，启动新进程后会覆盖。错误分类是线索，末尾没有匹配类别时仍需结合退出码和应用日志判断。`service.log` 中的“桥接服务诊断”可提供未捕获错误发生于启动或运行阶段的证据。

### 日志保留期限

`runtime/service.log`、`runtime/watchdog.log` 和 `runtime/watchdog.log.1` 默认按记录时间保留最近 30 天。服务和守护各自清理自己写入的日志，启动时检查，此后每 24 小时检查一次。清理依照可识别的 UTC 记录时间，对混合日期的文件只移除已过期记录。轮换文件内容全部过期时删除该文件。遇到文件占用或写入失败会保留原文件并在一小时后重试。可搜索 `log_retention_applied` 和 `log_retention_failed` 查看移除数量或错误码。

可在安全停机后于 `runtime/config.json` 设置 `logRetentionDays` 并启动服务。合法值为 0–3650 的整数，`0` 暂停按时间清理。守护原有的 1 MiB 轮换上限继续适用。任务历史、聊天数据、附件、测试日志和原始进程输出都在清理范围之外。

### QQ 来信缺失与网关续传

先比对 QQ 客户端原文与时间、历史 `inbound`、任务源消息和 Codex 会话。已绑定私聊的来信在去重、合并与模型提交前记录；历史和任务均无记录时，不能把模型回复中的“可能没送到”当作发送故障证据。

在 `runtime/service.log` 中按 UTC 时间筛选 `QQ 网关` 记录。同一次连接尝试使用相同的 `connectionId`，`reconnectCount` 从本次启动循环的 0 开始，每次进入下一轮时加 1。

| 事件 | 核对字段 |
| --- | --- |
| `connect_failed` | 建连前失败的受控原因，可用时附 HTTP 状态码。 |
| `disconnected` | `reason` 区分连接过期、会话失效、服务端要求重连、套接字错误、超时和主动停止等情形。`closeCode` 是 WebSocket 报告的关闭码，`1006` 也可能由本端主动终止产生。`seq` 是清理前最后保存的 Dispatch 序号，`canResume` 表示清理后是否还有续传位置。 |
| `reconnect_scheduled` | `delayMs` 是计划等待毫秒数，`consecutiveFailures` 是连续未建立会话的次数，`nextAuth` 是预计使用的鉴权方式。 |
| `auth_sent`、`auth_result` | 用当前连接的 `method` 和 `resumeSeq` 对照实际发出的 `RESUME`/`IDENTIFY` 及收到的 `RESUMED`/`READY`。收到 `READY` 表示建立新会话。确认前关闭时，`disconnected.result` 记录 `invalid_session`、`unconfirmed` 或 `not_sent`。 |
| `message_received`、`message_incomplete` | `seq` 取自当前 Dispatch 帧，缺省为 `null`。`message_received.sourceRef` 可对照任务源消息。`awaitingResume: true` 表示消息到达时仍在等 `RESUMED`。 |

取当前账号[任务详情](TASKS.md#诊断和隐私边界)中的 `sourceRefs`，先找消息回执，再用该行的连接编号追查鉴权与断开记录。

```powershell
$sourceRef = '<任务详情中的来源摘要>'
Select-String -LiteralPath .\runtime\service.log -SimpleMatch ('"sourceRef":"' + $sourceRef + '"')
$connectionId = '<消息回执中的连接编号>'
Select-String -LiteralPath .\runtime\service.log -SimpleMatch ('"connectionId":"' + $connectionId + '"')
```

只有网关回执时，继续检查账号或群授权、`inbound`、任务阶段和 `指令处理失败`。相同来源摘要出现多次时，结合任务阶段判断是否去重。没有任务时，可在本机将当前账号、聊天、群聊布尔值和原始消息 ID 按 `JSON.stringify([user, chat, group, id])` 编码为 UTF-8，取 SHA-256 十六进制的前 32 位。旧版“收到消息”行的回执仍按旧格式核对，即原始消息 ID 的 SHA-256 十六进制前 16 位。

网关日志仅保留受控诊断字段和来源摘要。关闭帧的自由文本、网络异常原文、消息正文、原始账号和消息 ID、会话标识、网关 URL 与令牌均不写入。缺少回执时结合在线时间窗判断，旧日志无法补出当时未采集的证据。

连接过期 `4009` 保留会话及最新 Dispatch 序号，通过 `RESUME` 请求平台续传。`4006`、`4007`、`4900–4913` 或 Invalid Session 清空续传状态后重新鉴权。成功上线后退避重置为 2 秒，连续失败逐步增至最多 60 秒。平台会话失效期间的旧消息可能无法补回，避免自动重放任务或重复发送已接受及结果不明确的回复。自然断线窗口内的连续来信、任务去重和实际 QQ 收件仍需单独验收。[腾讯官方 botgo WebSocket 实现](https://github.com/tencent-connect/botgo/blob/master/websocket/client/client.go)

### 历史页加载与性能

切换时显示动画并锁定账号、会话、搜索和翻页交互，消息绘制后解锁；读取失败时恢复操作并提供重试。先检查登录状态和实际请求，再区分数据库查询、HTTP、DOM 绘制、附件下载及远程桌面响应。

用户已在本机确认会话切换正常，先前体感卡顿来自远程软件。出现新问题仍按当前时间窗取证，不将过去远程操作的延迟当作本机查询故障。性能对照方法见 [PERFORMANCE](PERFORMANCE.md)。

历史页展开“账号最近任务”可分开检查模型执行和 QQ 投递，并查看中文阶段原因；QQ `/status` 提供当前聊天的任务摘要，并可在原会话找回待审批内容和按钮。排查发送时在服务日志搜索“QQ 投递异常”“QQ 流式回复异常”和“QQ 投递重试成功”。用 `sourceRef`、回复序号 `sequence` 或流式 `index` 关联记录，并对照 `stage`、`httpStatus`、`qqCode`、`transportCode`、`beforeSend`、`retry` 和 `waitMs`。平台返回 `x-tps-trace-id` 时可用 `traceId` 与 QQ 支持核对；未收到 HTTP 回包时没有平台追踪号。日志字段不含请求或响应正文、凭据和原始账号标识。任务记录只覆盖升级后新任务，恢复及流式行为见 [TASKS](TASKS.md)。

附件失败时用任务详情中的 `sourceRefs` 在 `runtime/service.log` 查找“QQ 附件投递异常”。`stage` 区分预上传（`upload_prepare`）、分片 PUT（`upload_part`）、分片确认（`upload_part_finish`）、文件登记（`upload_finalize`）及最终消息发布（`message`），也覆盖转码、本地文件处理、上传地址校验和投递记录写入。分片按本次上传顺序从 1 编号，失败时记录 `part` 和 `partCount`，确认请求另有 `attempts`。结合 `elapsedMs`、`httpStatus`、`qqCode`、`transportCode` 或 `transportCodes` 和 `traceId` 定位失败。`requestStage: "token"` 表示该阶段失败在取令牌的请求上。日志只记录受控字段，不包含文件名、路径、签名地址、原始异常或响应正文。

任务执行异常搜索“桥接任务异常”，按 `sourceRef` 或 `task` 与任务时间线对照。日志分别记录账号初始化、附件准备、输入校验、轮次启动或补充、执行失败及任务记录故障。在可取得时保留 `errorCode`、`rpcMethod`、`rpcCode`、`rpcFailure` 或 `modelErrorKind`。通过 `workerPid` 对照“Codex 进程诊断”的意外退出、RPC 超时或非 JSON 输出。未知的模型错误仍保留阶段和任务关联，避免将模型自由文本、命令、工作目录、任务正文或堆栈复制到共享日志。

私聊默认使用 QQ 的流式回复接口。需要停用时，安全停机后在本机 `runtime/config.json` 把 `qqStreamingEnabled` 设置为 `false`，再启动服务。审批找回和网络重试仍可使用。手机端验收需要从绑定的私聊发起一条持续输出的任务，核对同一气泡逐步增长、审批卡片能找回，以及最终文字与附件送达。

### 工作区路由发现失败

`workspace routing discovery failed` 是 Codex 返回的执行错误。对照历史中的失败时间，以及对应账号 `codex-home/sessions` 的 `task_complete`、`codex-home/logs_2.sqlite` 的路由与重试记录，区分任务仍在执行和已经失败。Codex 可能先重试 WebSocket，再回退 HTTP；切换传输后仍报同一错误时，检查共同的路由发现环节，不能仅据此判定图片解析或 QQ 网关异常。

`account/read` 显示已登录、QQ READY 或 HTTP 成功，都不能替代真实模型调用。用隔离测试会话验证文字、图片和后续请求，避免自动重放原任务或向 QQ 额外投递。当前调用恢复只证明当前可用；缺少当时连接或服务端错误时，不认定具体网络原因已修复。持续失败时，待任务和投递结束后，在控制台重新连接 Codex，再核对账号登录及网络。

## 更新和回滚

### 编辑账号人格

在控制台左侧打开“人格设置”，查看各账号当前使用的 Markdown，点击“编辑 Markdown”后保存。未自定义时展示随项目提供的默认人格；自定义内容保存在 `runtime/users/<账号哈希>/persona.md`，不修改源码中的技能模板，也不会被账号进程重新启动覆盖。该文件属于账号私有运行数据，备份时包含账号目录，不纳入 Git。

保存从对应账号下一新轮对话起使用，新旧会话均会加载，已在执行的任务及其补充继续使用开始时的人格。人格不再拼入表情技能：`defaults/qq-persona.md` 提供默认内容，账号自己的 `persona.md` 提供自定义内容，两者择一注入；这里编辑称呼、语气、角色和交流方式。表情工具的调用规则、账号隔离与工具权限仍由桥接管理。Humanizer 仅检查表达，保留账号人格的语域与篇幅偏好。不同账号各自保存，不共享人格。

切换分区、状态轮询和重新加载人格会保留未保存的编辑草稿。其他页面修改造成版本冲突，或保存超时、断线时，先点击“重新加载”核对当前内容；界面不会自动重发保存。确认草稿后再保存，或点击“取消编辑”回到已读取的人格。

### 部署源码

1. 保存可回滚的源码改动，按 [开发约定](../CONTRIBUTING.md#验证怎么选) 完成与本次范围匹配的检查；部署不重复已通过的相同测试。
2. 确认活动任务、审批、媒体投递和历史导出全部结束，用 `Stop.ps1` 安全停机。
3. 涉及运行配置、持久化数据或数据库结构变更时，备份受影响数据及恢复所需的配套状态，再执行更新。仅改源码且不改变数据兼容性时，无需复制整个 `runtime/`；保留已有账号配置、目录和授权。
4. 运行 `Start.ps1` 恢复；涉及安装入口或计划任务升级时改用 `Install.ps1 -NoBrowser`。检查 `/health`、守护、QQ READY 及改动涉及的真实入口。

服务启动时缓存 `public/` 的前端文件，页面变更也需重新加载服务。仅刷新浏览器不足以读取新源码。

回滚前同样安全停机；涉及运行数据变更时先备份配套状态。选择已知 Git 提交恢复源码；涉及数据库结构时先核对迁移兼容性，不假设旧代码能读新数据库。保留用户的未提交工作。

## 发布通知

只有 QQ 端用户能感知的功能或行为变化，才属于发布通知范围，例如 QQ 指令、回复、附件、审批或结果投递的实际变化。QQ 用户感知不到的本机维护、无窗口启动、管理界面、消息历史界面、纯重构及文档改动不通知；无法说明具体 QQ 端影响时也不发送。配置为 `releaseNotificationsEnabled=true` 不代表每次改动都要通知。

符合上述范围的改动完成检查、上线及健康验证后，还需本机 `releaseNotificationsEnabled=true` 才能通知绑定账号。正文说明具体 QQ 端变化，不包含账号私有信息，使用唯一稳定的发布 ID；新发布通过 `--title` 指定简洁明确的主题：

```powershell
node notify-release.mjs 20261016-example-change runtime/release-notice.txt --title "图片与文字合并" --preview
node notify-release.mjs 20261016-example-change runtime/release-notice.txt --title "图片与文字合并"
```

上例 ID 仅为格式示例，每次实际发布确定自己的稳定 ID。根 `notify-release.mjs` 保留原调用方式，实际实现位于 `scripts/ops/notify-release.mjs`。预览确认正文、人数和启用状态后，再发送。

通知入口会自动添加统一标题和栏目，正文文件只写具体改动及需要说明的生效方式，不重复添加标题。例如：

```text
【QQ Codex Bridge 更新通知】
主题：每日睡眠记忆整理

更新内容：
• 每天香港时间 03:00 整理前一天的对话。
• 提炼有原文依据的长期事实、偏好和经验。
```

主题限 1–60 字且不可换行；完整通知（包含标题）限 1400 字，并需能排为单条 QQ 消息。纯文本回退也保留相同标题与栏目。未指定主题的兼容调用使用“功能更新”。HTTP `/api/releases` 接受可选 `title`，同样由服务端生成格式，预览读取相同生成逻辑及既有发布记录，不产生投递或写入。新发布会保存最终正文，同一 ID 的正文或已指定主题不能更换；旧格式记录继续保留原文，不为补标题重发、改写记录或换 ID。

脚本调用已登录本机管理 API，不另开 QQ 网关。状态保存在 `runtime/release-notifications.json`，历史保留各账号投递记录。同一发布 ID 不重复投递；失败或待核实不能通过换 ID 绕过去重。平台返回成功也不能证明用户已读，服务重启不自动广播旧通知。

## 验证资料与目录清理

| 位置 | 内容 |
| --- | --- |
| `exports/<账号目录键>/` | 管理页导出的会话 JSON |
| `exports/verification/reports/` | 实际 Codex、媒体、菜单等验证报告 |
| `exports/verification/screenshots/` | 私有页面验收截图 |
| `exports/verification/logs/` | 归档验证日志 |
| `exports/launchers/` | 本地快捷方式副本 |
| `runtime/*.log`、`runtime/history.sqlite` | 在线服务日志与历史审计 |

源码之外的资料按用途归档，不删除原始证据；上述导出与运行资料均不提交。结构整理不移动账号工作目录，也不清空 `runtime/`。`npm test` 是离线检查，`scripts/probes/` 会实际调用模型并写报告，运行前先阅读，不能为了查状态盲目重跑。

## 备份与恢复

源码用 Git，运行数据用私有备份。完整备份包括 `runtime/`、需要保留的 `exports/`，以及配置指向的所有账号工作目录。运行目录含 AppSecret、管理凭据、Codex 登录、记忆和聊天内容，备份应限制为本机用户可访问。

SQLite 使用 WAL。整目录备份应在安全停机后进行，避免只复制主数据库而遗漏 WAL；在线备份需使用 SQLite 一致性备份机制。恢复时保持配套配置、数据库、账号状态及工作目录一致，验证权限与路径。备份与恢复演练仍列在 [BACKLOG](BACKLOG.md)。

## 换机或重新安装

按[跨平台前台启动](#跨平台前台启动)安装并检查依赖。从旧机器恢复数据时，先在新系统登录 Codex，再核对 `usersRoot`、每个账号的工作目录及其他显式绝对路径。启动后分别检查控制台、QQ READY 和真实文字任务结果。媒体功能按实际使用范围验收。

运行 `./Install.ps1` 自动安装或更新启动任务及快捷方式，记录本机 Node 路径，无须手工复制开始菜单入口。恢复旧数据后也重新运行安装入口，以新机器路径为准，再用 `Status.ps1` 和新机器的真实任务结果验证。不要把 Git 克隆当作已配置完成的机器人：凭据、授权、账号工作数据和媒体环境不在仓库中。

已安装自启的实例需要移动目录时，先在原路径运行 `./Uninstall-Autostart.ps1` 安全停机并卸载任务，成功后再移动，在新路径运行 `./Install.ps1` 重建任务和快捷方式；随后核对允许目录及配置中的绝对路径。不要直接在新路径覆盖旧任务：归属检查会拒绝操作其他目录的任务，以避免误停或误改已有实例。
