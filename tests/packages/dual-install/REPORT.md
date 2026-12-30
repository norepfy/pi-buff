# F · 双安装离线 SDK 对照

**单装和同来源双装必须通过；受信任项目混用 npm 与 Git 的已知上游冲突单列为失败，不计通过。** 仍须查看全矩阵，其他失败、漏测或越权均不能按此例外处理。

## 当前验收（Codex 0.3.0、Lark 0.11.0、Peer 0.10.0）

- Pi 1.10.0 和 1.12.0，均测启动、恢复和重载。`--supported` 共 32 个场景、96 个阶段：单装 48/48、同来源双装 36/36、跨来源的不受信任项目隔离 12/12 通过。未改任何单阶段判定。
- 默认全矩阵仍以非零退出：40 个场景，**24/120 失败**，0 个不完整。失败限于受信任的 npm/Git 混装（含直接信任对照）。Pi 按 npm 包名和 Git 仓库分别确定身份，同一版本也会重复加载；即使只有同名技能、没有扩展代码也会冲突。
- 另用隔离 HOME、真实 Pi 伪终端和 Lark worker 验证三个候选包一起加载。两版 Pi × npm/Git × 仅全局/仅项目/同来源双装 × 终端/聊天 × 启动/恢复/重载，72/72 阶段通过。核对命令来源、动作提供方数量、Peer 列表调用、聊天授权和结果次数。使用回环模型和模拟控制端的 Unix 套接字，未连接线上飞书或真实消费。离线 SDK 结果本身不能替代入口测试。

## 发版复核：逐包排除干扰

在主仓 `522dfd3` 的扩展代码上，全矩阵重跑仍是 24/120 失败，0 个不完整场景。另保持受信任项目的八个包不变，全局只多装一个不同来源的同名扩展，分别测试五个有运行时代码变化的包。每包 12 个仅项目对照阶段全部通过；混装的 12 个阶段（两版 SDK × 两个安装方向 × 启动、恢复、重载）全部失败。

| 唯一多装的包 | 与仅项目安装相比的差异 |
|---|---|
| Peer | `--peer-name` 冲突，裸命令缺失，第二份争用会话 |
| Lark | `/lark` 缺失，演示动作有两个提供方 |
| Codex | `/codex` 缺失，查询动作重复注册，两个轮询器 |
| Compact | `session_recall` 工具冲突 |
| Wake | 同名技能冲突，`/wake` 缺失，两个轮询器 |

在下方复跑命令的 `"$base"` 参数后追加 `--mixed-only peer`（或 `lark`、`codex`、`compact`、`wake`），每次换输出文件。该诊断不替代全矩阵。Pi 的 `getPackageIdentity` 分别按 npm 名和 Git 地址去重，在扩展工厂之前已选择两个包。只修改一个包的启动逻辑不能消除第二个来源、注册冲突和独立发现的技能；不应修改用户的安装配置或隐藏冲突来宣称通过。

## 修复后

- 选中的会话启动时才为 `example.pick` 和 `example.source` 订阅事件。被信任检查淘汰的副本不再注册；重绑先取消旧订阅，关闭时注销。复制出的示例也使用相同的生命周期。没有修改 Lark 对多个提供方的拒绝规则。
- [修复后原始记录](after.json)：主矩阵 **12/96 失败**，直接指定信任状态的额外诊断 **12/24 失败**。同来源双装共 **36/36 通过**（主矩阵 24，额外诊断 12）。每个同来源双装阶段两个演示动作均只有一个提供方，选饮品执行一次、提示两次。所有单装和不受信任场景与各自预期一致。
- 剩余 **24/120 失败**全部是受信任的跨来源双装。两个方向的 npm 与 Git 包均被当作不同身份。这些结果不能称为跨来源兼容。不能隐藏报错、绕过项目权限或放宽会话锁。
- 两轮结果均记录 `packages` 下各扩展实际复制内容的哈希。后一次判定额外检查演示提示次数和源码提供方数量。

## 修复前：[原始记录](results.json)

主矩阵 20/96 失败，额外对照 12/24 失败，合计 32/120。

每个场景一起装八个扩展，npm、Git 均测，跨来源测两个方向。每次启动后保存合成用户消息，退出；新进程用 `SessionManager.open` 校验原 ID 和消息，以 `resume` 绑定，随后在该进程执行 `session.reload()`。

| 场景（两个版本合计） | 失败阶段 / 总阶段 | 结果 |
|---|---:|---|
| 仅全局或仅项目，两种信任状态 | 0/48 | 不信任时不载入项目包；只有项目包时为空。全局 peer 在不信任时不开放工具及命令。 |
| 双装，不信任 | 0/24 | 与仅全局相同。 |
| 双装，信任，同来源 | 8/12 | 最终均只有项目版，但启动、恢复的 Lark 演示不可用；重载恢复。 |
| 双装，信任，跨来源 | 12/12 | 每阶段项目 8 份在前、全局 8 份在后，全部进入运行器。 |
| 额外对照：直接信任，同来源 / 跨来源 | 0/12、12/12 | 跳过信任预加载只消除了同来源的异常；不代表主矩阵通过。 |

- **同来源不等于只初始化一次。** `DefaultResourceLoader.reload({resolveProjectTrust})` 先加载全局版，回调内 `example.pick` 已有 1 个 offer。最终只有项目版收到 `session_start`，加载诊断为空，但 `pi:command:v1` 的 `example.pick`、`example.source` 各有 2 个 offer。实际调用项目版 `runFlow` 执行演示得到 “Command provider unavailable or ambiguous. No action taken.”，0 次处理、0 次提示；仅项目、直接信任和重载均为 1 次处理、2 次模拟提示。相同总线上的 `codex.quota` 仍是 1 次处理，正确返回未登录。与 Pi 的 `core/resource-loader.js` 中预加载、最终选择共用运行时和事件总线，以及 Lark 在工厂期、Codex 在启动期注册的差别一致。不能只查最终路径或冲突日志。
- **跨来源是两个宿主包身份。** 每阶段 4 个工具冲突（browse、session_recall、search、read_page）、1 个 peer-name 标志冲突、1 个 pi-wake 技能冲突。启动后 8 个工具名各注册两份，运行器取项目版；6 个命令均变为 `:1`、`:2`，原名全部查不到。两份各收到 7 次启动回调、1 次 compact 的合成 turn_end；页脚设置及浏览器授权读取器提议各 2 次。演示和 Codex 查询各 2 个 offer、0 次执行。分别调用两个 peer 列表，第二个报告 “This peer session is already open.”；恢复和重载在调用列表前也已报错。没有屏蔽冲突或强行释放锁。
- **重复轮询不等于重复投递。** 跨来源可见两个 300 秒 Codex 周期计时器、两个 1 秒 wake 计时器。每个 wake 轮询器手动驱动三次（弹窗期间、弹窗结束、模拟消息及结算后），共 396 次；108 个有扩展的阶段每次一个合成事件，各有 1 次后台事件和 1 次触发回合的 `sendMessage`，忙时 0 次、收件文件已清除。其余 12 个无扩展阶段未投递。关闭后被观测的周期计时器残留 0。未计所有 timeout、watcher 或真实异步竞争。

## 最终树复跑

仓库根目录执行。Linux、libseccomp、Python 3、Node 22.24.0；参数指向已有的只读 SDK 环境，含 `{110,112}/packages/node_modules` 及扩展依赖。不运行安装命令。

```sh
base=/path/to/isolated-sdk-copies
out=$(mktemp -d /tmp/pi-dual.XXXXXXXX)
env -i HOME="$out" PATH="$base/bin:$PATH" python3 -ISB tests/packages/dual-install/run.py "$base" --supported > "$out/supported.json"
# Terminal and worker (requires Linux PTY and loopback)
env -i HOME="$out" PATH="$base/bin:$PATH" python3 -ISB tests/packages/dual-install/entry.py "$base"
# Full diagnostics: inspect every failure independently of the supported run.
env -i HOME="$out" PATH="$base/bin:$PATH" python3 -ISB tests/packages/dual-install/run.py "$base" > "$out/results.json"
```

两次运行分别记录退出码：0 表示该次所测范围通过，1 表示检测到差异或失败，2 表示子进程异常或阶段不完整。先保留输出再核对，不要把失败转成成功。检查生成的 JSON：

- `packages` 记录两个来源的真实标识、版本、入口和各包所复制文件的 SHA-256 汇总。两处同一份代码快照，分别预置到 Pi 管理的 npm 或 Git 缓存。两级 settings 只配包标识，不传扩展路径；按实际 `sourceInfo` 的来源、作用域、origin 及解析路径核对。
- `rows[].case` 是 [SDK, 全局来源, 项目来源, 信任方式]；`direct` 是额外诊断。各阶段的 `bootstrap`（预加载路径）、`loaded`（最终路径和包身份）是 `paths` 的零基索引；`observation` 索引 `observations`，标准流索引 `logs`。G/P 为全局/项目。相同值共用记录，未合并试验；临时根、依赖路径和 PID 已归一化。双装的 `issues.vsSingle`（issues 数组中的对象）列出相对同版本首选单装的差异，预加载输入不参与差异判定。例：`rows[7]` 同源、`rows[10]` 跨源。

## 隔离和边界

每场景独立临时 HOME、agentDir、cwd 和会话。父进程在启动线程前用 seccomp 禁止 socket、connect、io_uring_setup；子进程使用白名单环境、空 PATH、Pi 离线模式和 Node 权限，仅读临时根和指定依赖树，仅可写临时根，不允许子进程。首次试跑被 Node 读权限阻止 Pi 向上搜索祖先技能目录（`findGitRepoRoot`）；最终用空的临时 `.git` 边界及 `noContextFiles`，没有扩大权限。

真实 SDK 加载、注册、事件分发、会话和重载；`mode: "tui"` 只配模拟 UI。按扩展包装回调计数，虚拟化回调中的全局 setInterval，只推进 1 秒轮询；在 SDK 消息入口截获投递，不启动模型。Lark 调用真实 flow，审批、身份检查和传输为本地替身；只实际处理演示及未登录查询，其他动作只统计提议。未连接 Chrome、Herdr、飞书或账号，未测试真实投递、授权/消费、终端交互、并发时序、真实安装/升级、混合版本、禁用过滤或逐包独立组合。
