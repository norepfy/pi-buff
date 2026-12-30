# pi-search

免登录检索公开网页，给出可核验的出处，区分正文、指定回复及作者。GitHub 优先用 gh，登录和交互交给浏览器。

- 保留全部 11 个搜索来源：Exa MCP、Exa Lite、Parallel MCP、Parallel Fast、Keenable 免登录版和 API 版、Perplexity Fast、Brave LLM Context、DeepSeek、Codex 订阅、OpenAI API。
- 多查询、多源并行，搜索与提取分别按序回退。`/setup-search` 控制启用来源、顺序和返回量。
- 用户控制哪些带参数或 GitHub 链接可交给托管提取器。保留原文访问参数，分享凭据不外传。密钥不进模型上下文、日志和结果。

**对比基线**：相同模型、任务、预算及可比搜索源下，分别与 [pi-web-search-lite](https://github.com/setwhite/pi-extensions/tree/main/packages/pi-web-search-lite) 和 [pi-web-access](https://github.com/nicobailon/pi-web-access) 重复对照。比较可核验正确率、请求数、往返、耗时和每次成功的 token，计入失败与重试。默认源参考 [NEEDLE 排行榜](https://keenableai.github.io/needle/#top)，以实测为准。
