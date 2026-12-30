# pibuff CLI

在任意项目用 `npx pibuff` 或 `bunx pibuff` 管理全局或项目资源。

- 实时获取上游目录，不随包分发。回退到缓存时标明。
- 扩展由 `pi` 管理，技能由 `skills` 安装到对应的 `.agents/skills/`。只覆盖选中的提示词。
- 展示动作和路径，只问未指定项。预选当前范围已装项，按勾选变化增删，可全部取消。
- `check` 只读；`update` 默认选中待更新的技能和扩展，回车即更新。
- 支持 `--project`、`--global`、`--skill`、`--prompt`、`--package`、通配、`--all` 和 `-y/--yes`。
