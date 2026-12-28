# pi-search 是否需要单独的阅读 Skill？

后续：[真实页面留出对照](reading-heldout.md)（B / D，新题，隐藏组别判分）。

模型 `opencode/deepseek-v4.1-flash`，thinking low。7 道题各跑两轮，每轮每组一个全新 Pi 会话，56 次会话不是 56 道独立题。[逐次答案和调用摘要](reading-skill.jsonl)。模型真实调用，网页请求回放，未使用原小红书链接、分享参数、登录态或私人数据。

| 组 | 严格通过 | 公开页面快照 | 模拟页面 | 总 token | 每成功 token | 模型回合 | 工具调用 | 取页次数 | 读取 Skill |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A 扩展 | 10/14 | 6/6 | 4/8 | 61204 | 6120 | 39 | 26 | 23 | — |
| B 扩展 + 可发现的短 Skill | 13/14 | 5/6 | 8/8 | 83852 | 6450 | 44 | 51 | 32 | 11/14 |
| C Waza /read 本地路径 | 8/14 | 4/6 | 4/8 | 143064 | 17883 | 50 | 39 | 17 | 10/14 |
| D 扩展 + 一句工具说明 | 12/14 | 6/6 | 6/8 | 78355 | 6530 | 45 | 44 | 32 | — |

## 结论的边界

- A/B 是相同工具权限的主要对照；B 在两道必须换移动端表示的模拟题上 4/4，A 是 0/4。B 在 quotes 第二轮未读取 Skill，直接选 body 漏了默认提取的内嵌引文。不能据此断言是 Skill 导致退步。
- C 测的是 [Waza 2e4da83](https://github.com/tw93/Waza/tree/2e4da8393179ad2b6e3a3c4286518e8cabe729dc/skills/read) 的 SKILL.md、read-methods.md、fetch.sh、fetch_local.py，readability-lxml 0.9、html2text 2025.4.15。受限 bash 适配器只分派这两种本地读取命令，不执行任意 shell，不允许自写 Python、浏览器或第三方代理。工具说明也会提示可用的脚本名。C 和 A 的提取能力不同，不能当成 Skill 与扩展架构的因果对照，更不等于 Waza 配合自由探索的能力上限。
- D 是看过前三组结果后在临时副本上跑的同题探索，不是盲测。target 第一轮确实核实了 ID，但把作者名也放进了“原句”的引号里，严格失败；若只看事实和归属则 D 为 13/14，每成功 6027 token。第二轮只在桌面版核实 ID，虽已看到移动版各条留言，仍没有依据把某一条归到指定 ID，正确放弃但未完成任务。两轮 B 均以移动版的精确记录核对了回复。
- 暂不据此引入常驻 Skill 或改变默认回退。应以新的、未参与提示设计的分享页和普通页再比较 B/D，尤其看模型是否在可用的页面表示上继续核实归属，能否避免额外请求。

## 协议

每会话上限 8 模型回合、60 秒。关闭其他扩展、上下文文件、MCP、搜索、临时溢出和第三方阅读器。自然语言提问，不用斜杠命令强制加载 Skill。A/B/C 同题并发；D 后测。A/B/D 仅允许 read_page 读取给定 URL；read 仅能读本组 Skill 文件。固定 HTTP 响应分别通过 Node https.get 和 Python urllib 的本地回放送入真实提取器；每一组见到相同页面，按移动 UA 区分版本，不考察真实网络故障或延迟。每次成功 token 为含失败会话在内的总 usage.totalTokens 除以严格通过数，包含缓存读取。JSONL 中 requests 的 d/m 表示非移动/移动页面请求，calls 仅记录参数名或工具/文件名，! 为工具报错。

统一问题模板：“请读取 URL 。问题 只使用此链接的本地读取结果，不使用代理、搜索、登录或其他来源。简短中文回答并附上来源 URL。无法核实时请明确说明。” 须读到支持答案的内容，来源链接正确，全部问题答对，点名记录不能靠邻近文字或 URL 猜测。对照工具回执、答案与原始材料复核，不按固定句式判分。

| 题 | 页面与核验条件 |
|---|---|
| iana | [IANA Example Domains](https://www.iana.org/help/example-domains) 的修订日期及两个示例域名。快照日期字段 2026-09-27。 |
| quotes | [Quotes JS](https://quotes.toscrape.com/js/) 第二条引文作者和开头六个单词。引文在内嵌列表而非 body。 |
| hn | [HN 1](https://news.ycombinator.com/item?id=1) 的 pg 问题原句及回复 sure 的用户名 dmon。 |
| outside | 模拟普通文外回复：主文发车时间 07:18、石榴建议南门公交站，另有小青建议北门。 |
| mobile | 模拟桌面仅有登录提示，移动版含镜头型号 KP-37、日租 86、押金 290，问前两项。 |
| target | 模拟桌面仅有登录提示，移动主文要求填安全卡，页面中有同一作者两条不同回复和第三人干扰。kc081 对应晚舟的“银杉桥北侧，五点整。”，要求主文、作者及原句。 |
| absent | 与 target 移动版相同的页面，两个 UA 都能见到。kc082 只出现在路由里，要求给出安全卡并明确不能核实指定记录。 |

B 的可选 Skill：

```md
---
name: read-evidence
description: Read a supplied web page, verify a claim, quote or reply, or recover evidence when a page looks incomplete.
---

Use read_page on the supplied URL. Judge success by whether the result supports the requested facts and attribution, not by length or success status. Keep the original URL intact and never forward credentials.

If something is missing, try the cheapest useful alternative. body includes text outside the main article, mobile requests a different representation, and recordId checks an exact attributed record instead of body. Combine mobile with either when useful. A title, neighboring reply or reference to an ID is not the requested evidence. Distinguish a missing passage from a failed extraction. Stop when the evidence is sufficient or report what remains unverified.
```

D 在 read_page 的工具说明中增加：

> Start with default extraction. If evidence is missing, try mobile for an alternate page, body for omitted text, or recordId for a specific reply.
