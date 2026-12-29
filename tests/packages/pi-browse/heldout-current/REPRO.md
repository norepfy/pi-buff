# pi-browse：当前版端到端留出评测

见 [结论与口径](REPORT.md)、[逐样本和分组复算](METRICS.md)、[预先冻结的计划](PLAN.md)。运行器与脱敏数据都在本目录；没有部署候选。按 DOM 节点身份收窄后的结果单列于[后续探索](IDENTITY-REPORT.md)，不与主结果合并。与本轮无关的旧版 [DeepSeek 记录](../bench/OVERLAY.md)仅作参照。

## 不消耗套餐：复算和固定动作

在 pi-buff 根目录运行：

```sh
cd tests/packages/pi-browse/heldout-current
node report.mjs discovery-*.jsonl {overlay,dynamic,long,multi}-{401,402}.jsonl anchor-403.jsonl
node --test ../bench/metrics.test.mjs
node run.mjs preflight
node run.mjs probe --seed 303 --order AB --out replay-modal.jsonl
node run.mjs probe --case counterexample --seed 305 --order AB --out replay-counterexample.jsonl
```

前两条只读，后面三条只打开本地测试 Chrome。固定动作经浏览器真实桥接器操作，不走模型。使用 Bash 的 brace expansion，输出文件必须不存在。所有浏览器、运行目录与临时数据都在本目录内，脚本退出时清除 scratch。失败的初版探针 `probe.jsonl`、`probe-v2.jsonl`、`probe-ok.jsonl` 无模型消耗，保留以区别随后成功的 `probe-final.jsonl`。

## 消耗套餐：复现实测

需要带未过期 OpenAI Codex 套餐授权的现有 Pi 1.12.0、Node v26.12.1、Chrome 159.0.8154.107、Linux `unshare`、`ip`、`mount`、`setpriv`，以及 Pi 安装中的 SDK 和 TypeBox。浏览器需要支持 `Extensions.loadUnpacked` 与 Chrome 自身沙箱。基线需为干净 pi-browse 子模块 `d872fabe107f720b44a9363c21f9c64806fda818`（0.2.14）；不要为了这个评测在自己的产品工作区切档。工具发现使用本机 `pi`，不下载安装第三方包。不运行原 benchmark 的 `pi.mjs` 认证路径。

以下示例只在本次授权范围内单独执行；每个进程内部两臂串行，外层循环也串行。若授权不可用、模型不可用或额度不足，脚本记录并退出；绝不刷新授权或替换模型。输出文件换用新前缀。

```sh
# Optional discovery replication (model calls; separate from held-out scores)
node run.mjs discovery --seed 301 --out rerun-discovery-dynamic.jsonl
node run.mjs discovery --case overlay --seed 303 --out rerun-discovery-overlay.jsonl
node run.mjs discovery --case anchor --seed 304 --out rerun-discovery-anchor.jsonl

# Independent comparisons (model calls)
set -e
for seed in 401 402; do
  for kind in overlay dynamic long multi; do
    node run.mjs pair --case "$kind" --seed "$seed" --out "rerun-$kind-$seed.jsonl"
  done
done
node run.mjs anchor --seed 403 --out rerun-anchor-403.jsonl
node report.mjs rerun-*.jsonl
```

每个配对相同种子、任务及预算，先后顺序由种子奇偶决定（401 AB，402 BA）。`--order AB|BA` 可显式固定。没有模型随机种子，实测用量和时延可波动。为控制套利用量，可以只选一个配对；请不要用补跑替换失败行。所有阶段均不含 idle/search 测试。

## 文件

- [run.mjs](run.mjs)：Pi SDK 推理和真实 usage，内存会话；工具只经测试 IPC 调代理，禁用其他内置工具及 codemode 模型转发。
- [worker.mjs](worker.mjs)、[chrome.sh](chrome.sh)：独立网络/挂载/PID 命名空间、全新 Chrome 数据目录、真实扩展和原生桥。无外网，不继承推理环境。
- [cases.mjs](cases.mjs)：任务和终态/事实判分，原始派工 fixture 和 usage meter 从 `../bench` 复用。
- [prototype.mjs](prototype.mjs)：只在临时拷贝修改 `chrome/page.js`，未改变调度、权限或写入核对栏；评测后销毁。
- [report.mjs](report.mjs)：逐调用、逐样本及分组复算；只保存模型用量、动作分类、时间、布尔判分和请求计数，不留解答、页面内容、脚本参数、原始报错、Cookie 或凭据。
