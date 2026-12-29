# Search / Browse 独立复试

**两个包分别保留当前实现。** 两位 Astra 工作者并行执行，gpt-6.2-sol 为被测模型。未改生产代码，不进入候选通过后的 Claude / agy 复审。排除三个新增实验目录后，复试前后工作区内容指纹均为 `9137c137fdd741a3…`。各自的实验、预算、失败和复现命令见下方报告。没有将失败费用从分子扣掉。

- [Search](../pi-search/section-retest/REPORT.md)：独立核对逐场证据不足的 Go 和 Rust、预算耗尽的 statistics 及用量。完整短节版原集 12/12，4027 → 3637 token/成功；新集 11/12 与基线持平，但只在一份新文档触发，剔除 statistics 后 3829 → 4511，未触发组也增加调用。提示版原集 12/12 → 11/12。
- [Browse](../pi-browse/modal-retest/REPORT.md)：原集无正文诊断 8/8，18311 → 15814 token/成功，8.5 → 7.75 次往返/成功。关闭不代表操作生效；303/305 均缺必需自动回执。新留出基线有一次超时且计量不全，不给精确节省率。[操作核查](../pi-browse/modal-retest/SAFETY.md)与[逐题成本](../pi-browse/modal-retest/METRICS.md)分开记。

## 额外核查（非模型留出集）

- 从仓库根运行 `node tests/packages/optimization-retest/scopes.mjs`，用 12 份合成页面分别重放未过滤、未命中和部分命中请求。旧原型对 7 份混杂文本声称精确范围，修订后为 0，普通正例仍触发。只说明修订版拒绝升级不可靠证据，**不代表普通提取已排除侧栏**。
- Browse 独立探针 461–469 已交由工作者纳入[复放记录](../pi-browse/modal-retest/PROBES.md)。修订文字版通过前四个，但 469 的天气提示和条目同名，实际没选中时也被回传。直接否决，不以模型是否能忽略无关文字替代范围检查。
- 归档说明：Browse 两份冻结修订中 “user clarification/instruction” 指工作者收到的协调者指令（按原锚点复测、另测无正文诊断），不是最终用户另行要求或变更验收标准。保留原冻结文件及哈希。
