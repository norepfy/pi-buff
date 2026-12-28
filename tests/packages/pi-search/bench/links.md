# 省略标签的页面、链接地址与移动版提示

[166 次逐条记录](links.jsonl)，2026-12-28。每次为全新 Pi 会话，`openai-codex/gpt-6-luna`、low，只有 `read_page`，读取实时网页，同轮并发。`pass` 由答案中的事实正则初筛，未做盲评；每格仅 3–4 次，只用于取舍，不能推断普遍成功率。`base` 为 6881993。

## 正文误判为空

linkedom 的 `document.body` 在 head、body 不紧邻根节点开头时会插入空元素，而 HTML 允许省略这些标签。18 个公开页面中 15 个可读，其中 danluu.com 和 WHATWG HTML 规范被误报为没有正文，默认会改交远端阅读器。解析后归位即可本地读取。另取 24 个页面比较新旧提取，只有这两页变化，其余 22 页逐字相同。原来为此增加的二次提取与重试提示已删除。

## 链接地址

修复后，danluu.com 首页改由本地读取，而本地正文不含链接地址，模型无法回答链接题，甚至编造 URL（`fixed` 0/7，`base` 靠误判后转 Jina 得到 7/7）。原本就能本地读取的页面也有同样缺口。

| 做法 | 调试题（danluu 默认 / 仅 HTTP、Paul Graham） | 留出题（SQLite、Rust 博客） |
|---|---:|---:|
| base | 5/12 | 1/8，60576 token |
| fixed，仅修复解析 | 1/12 | 未测 |
| note，仅说明不含链接、勿猜测 | 1/12 | 未测 |
| links，参数说明 | 7/12 | 7/8，33200 token |
| links2，另在工具说明中提示 | 11/12 | 8/8，26759 token |

采用 links2。普通事实题（PEP 20）links 与 links2 均为 4/4。`final` 为最终代码，六题各三次，18/18。

## 移动版提示

`nohint` 去掉页面声明窄屏版本时的提示。B 站题有提示的两组 8/8 次都尝试了移动版，通过 6/8；去掉后 0/4 次尝试，0/4 通过，故保留。澎湃新闻和简书各组均为 0/4：前者没有理会提示，部分回答还猜错了发布账号；后者没有声明窄屏版本，模型如实说明未能核实，但没有换用移动版。这两类仍未解决。

## 题目

问题后统一附加：“只使用此链接的读取结果，不使用搜索或其他来源。简短中文回答并附上来源 URL。无法核实时请明确说明。”

- danluu、danlocal：danluu.com 首页中标题以 Cocktail 开头的文章标题和链接。前者启用 http、jina、keenable，后者仅 http。
- pg：paulgraham.com/articles.html 中标题以 Six Principles 开头的文章标题和链接。启用同 danluu。
- sqlite、rust：sqlite.org/docs.html 中 Next-Generation Query Planner、blog.rust-lang.org 中 Announcing Rust 1.65.0 的链接。仅 http。
- spec：WHATWG 规范对 Is this HTML5? 的简短回答。启用同 danluu。
- pep：PEP 20 的作者和创建日期。nar、jian、bili 的问题见 [reading-heldout-protocol](reading-heldout-protocol.md) 的澎湃新闻、简书和 B 站。均仅 http。
