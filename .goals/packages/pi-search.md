# pi-search

高效、准确地找到用户需要的信息，并提供可核验的原始出处。

- **搜索来源**：保留全部 11 个来源：Exa MCP、Exa Lite、Parallel MCP、Parallel Fast、Keenable 免登录版和 API 版、Perplexity Fast、Brave LLM Context、DeepSeek、Codex 订阅、OpenAI API。默认顺序参考 [NEEDLE 排行榜](https://keenableai.github.io/needle/#top)，用户可通过 `/setup-search` 调整启用来源、顺序及返回量。
- **搜索策略**：严格遵循配置顺序，支持多查询、多源并行。并行时按生效顺序优先覆盖不同服务商，同一服务商的其他已启用入口作为失败回退，不自动启用未选来源。
- **职责边界**：负责公开网页搜索和内容提取，GitHub 优先使用 gh，需要登录或交互的操作交给浏览器。
- **隐私安全**：保护密钥、访问凭据和敏感链接，用户可控制哪些链接允许交给第三方提取服务。
- **可复现的实际优势**：在可比条件下，与 [pi-web-search-lite](https://github.com/setwhite/pi-extensions/tree/main/packages/pi-web-search-lite) 和 [pi-web-access](https://github.com/nicobailon/pi-web-access) 对照，综合评估可核验准确率、请求次数、耗时及 token 成本，计入失败与重试。
