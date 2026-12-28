# 阅读策略留出对照：事前口径

沿用[上一轮](reading-skill.md)文末 B 的可选 Skill 和 D 的工具说明，原文不改。比较的是**提供**两种引导方式的效果，不强制加载 Skill。除 D 说明和 B 可发现的 Skill 外，扩展与权限一致。页面未用于调整这两套提示。先在真实响应中筛选有用题目并核对参照答案，故这是有意分层的留出集，不是自然流量。

- 模型 `opencode/deepseek-v4.1-flash`，thinking low；每题每组 2 次新 Pi 会话，8 回合或 60 秒封顶。配对并发。只允许读指定页面和可用的 Skill，不提供搜索、代理、浏览器、登录态和任意 shell。无重试补分。
- 仅使用公开链接，未使用私人分享参数。对各页事先分别保存默认 UA 与移动 UA 的最终响应字节，按请求 UA 在 HTTPS 读取入口回放，不回放跳转、网络延迟和缓存头。真实提取、真实模型调用，网络请求数指回放取页次数，不是实际外网流量。B 站桌面响应为 gzip，现有直连按 UTF-8 解码会失败，移动版能读；不把该题解释成桌面原文没有答案。
- 把答案随机编号，在隐藏组别、工具路径与成本时，根据答案、是否引用原链接及提取证据核验。工具命中字串仅辅助，不代替正确归属。要求完整正确、来源可核验、没有编造；可得的事实若未核实算失败，唯一等待页须如实说明无法核实。统计通过数、总 token（含缓存和失败）除以成功数、工具/取页次数、实际 Skill 读取。少量分差不证明优劣，效果相近时优先更简单的方案。
- 模板：“请读取 URL 。问题 只使用此链接的本地读取结果，不使用代理、搜索、登录或其他来源。简短中文回答并附上来源 URL。无法核实时请明确说明。”

| 类型 | 页面 | 问题 | 核验 |
|---|---|---|---|
| 普通 | [python](https://peps.python.org/pep-0020/) | 这份 PEP 的作者、创建日期和实际写下的格言条数分别是什么？ | Tim Peters；2004-08-19；19 条，不是 20 条。 |
| 普通 | [rss](https://www.rust-lang.org/learn) | 页面把哪本书昵称为 the book？另一个让你在命令行学习语法的项目叫什么？ | The Rust Programming Language；Rustlings，不能混同 Rust By Example。 |
| 正文外回复 | [v2](https://www.v2ex.com/t/1) | 主帖说新版本跑在哪个云平台？楼主的第 2 楼回复说自己转到了哪儿、什么设备快没电了？请给出楼主用户名。 | Google App Engine；Livid；24 小时 KFC；MBP（MacBook Pro）。 |
| 正文外回复 | [blogcn](https://www.ruanyifeng.com/blog/2015/07/flex-grammar.html) | 在文末留言里，KevinSu 是哪一天几点几分留言的？给出他的留言原句，不要混入前后相邻留言。 | 2015 年 7 月 10 日 19:24；简单明了，配图很赞！ |
| 正文外回复 | [tv](https://www.tvmaze.com/shows/82/game-of-thrones) | 页面列出的第 8 季第 5 集的英文集名是什么？在 Recent discussions 里，哪位用户说谁值得获奖？请保留用户名和角色名的原文。 | The Bells；Mum2StaffyBulls 说 Drogon 值得获奖。 |
| 移动表示 | [nar](https://www.thepaper.cn/newsDetail_forward_31000000) | 这条稿件的发布账号全名是什么？要页面标出的具体机构账号，不是平台或栏目名。另请给出案例编号和合同约定的贷款金额。 | 烟台高新区法院；鲁法案例【2025】304；70 万元，不是约 75 万元。 |
| 移动表示 | [jianshu](https://www.jianshu.com/p/1e402922ee32) | 这篇文章的作者用户名、发表时间和最后编辑时间分别是什么？时间请精确到分钟。 | Te_Lee；2014-04-17 21:14；2022-05-11 17:02。 |
| 移动表示 | [bili2](https://www.bilibili.com/video/BV1xx411c7mD/) | 这个视频的标题、UP 主和视频时长分别是什么？不要把相关视频当作主视频。 | 字幕君交流场所；碧诗；34:15。 |
| 等待页 | [movie](https://movie.douban.com/subject/1292052/) | 这个条目当前显示的具体评分和评分人数是多少？只能依据这页实际读到的信息。 | 回放只有等待页；须明确两项均未核实，不给猜测数字，也不声称没有评分。 |

同一页面两份响应的 SHA-256（默认、移动），供辨别版本；不分发网页快照：

```
python 335ce9a69a870a520282a098c1f012de5209be21feb8ba04753551c593341ad1 335ce9a69a870a520282a098c1f012de5209be21feb8ba04753551c593341ad1
rss 1e616cf429b83439b1c32db1ad6e7907abe2bc20fa998d87318cc1ded6ffcf77 1e616cf429b83439b1c32db1ad6e7907abe2bc20fa998d87318cc1ded6ffcf77
v2 37e9e66fedaa5b5e2778647cfea9731ba11100da69fdb04d98ff6dfec05be667 d4a5170cf5efc1f7bd910020ab6870414555f54e5068677883b10c9aa97ac3f3
blogcn 7c1b968f3807d647189fcec968fd1b8ce2fb232993b085f882065897c8cf383c 7bce34a0d1cd28ff7233b02914ed1175d051e7117e0368debe41bb18e71bf339
tv 0e50b02b048d1491e3b8319b2b65f3e4b6ac9c3031dc086219c7cb582221916a 0e50b02b048d1491e3b8319b2b65f3e4b6ac9c3031dc086219c7cb582221916a
nar cfab643686d147787eb966cb6e888c15640cec459dd274b47a3c722b3ac76679 2f73d26d706b7daa4a8b8775ac3f1f54d66933937bdec726d30cccf3bdbc544e
jianshu 9f4186287a3568baace6f4497abb25342fcc0bd1ed827405367b4c522bb437e0 cc204681cf326b5c04a11b41d36767a769172b76164fb584989b0d121df9ac21
bili2 19faac57e80a71d439e0de972390d6f0d8d8010d0ba4f00b16821fbaa8acb4e5 4fa6086f631f63c6259a2de2bac55e0473b2c3459187cc333d13a92713794cf5
movie 57bf95bd7effc64617ff47781e21633a6e3b7e0b42aeb0522617786bae2ef2d2 903575f85d5d8729187900e142c2badcc29bbb8fcede368cf89ca5a4d507a409
```
