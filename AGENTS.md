## Prohibited Behaviors

1. **Without permission**, it is prohibited to perform read and write operations on hard drives outside the scope of this project and its derived WorkTree.
2. **Without permission**, additional content is prohibited from being installed.
3. Without permission, it is prohibited to modify existing branches in the project's GIT repository.

## Environment

1. Under normal circumstances, the corresponding environment and variables should be obtained through the command line.
2. If the command line cannot obtain them, the `E:` directory can be checked. The nature of this directory is read-only.
3. If the available environment still cannot be provided, the user should be requested for a solution.

## Implementation of Plans and Strategies

1. The plan authority is the Workspace project `Novel.Yes` (`project-c3b3ef84-5991-4395-8f02-4ef014740fbb`), main plan document `novels-plan-main`. Read it through the registered `workspace_novels_yes` MCP connection available in Codex and the project-local Claude Code configuration.
2. Keep `.agent/plan.md` as a thin index only: project ID, connection method, main plan ID, and local evidence entry points. Do not maintain a parallel copy of the plan body there.
3. Historical archives under `.agent/plan.v{x}-archive/`, `.agent/plan.v{x}.md`, `.agent/plans/`, and sync evidence under `.agent/timeline-mcp/` are source snapshots. They are not the current plan and are not automatically synced.
4. During normal iteration, read the library main plan and cited documents first, then the specific code or files they index.

## Within the Project

1. AI-generated content should be uniformly stored in the root directory's `.agent` folder. Temporary files should be cleared promptly after they are no longer needed.
2. Before generating, modifying or deleting project files, consider the current status of the `.gitignore` file. For example, according to the first point of this section, the `.agent` directory should be excluded.
3. When the implementation progress of the coding plan in the project reaches an important milestone, consult the user for review and test feedback, and update the `README.md` file as needed.

### Special Note

1. If the project includes the tauri2 library, do not run the `tauri build` command to build the application before reaching the final output stage; instead, use tools such as `tsc` or `cargo check` to perform semantic checks on TypeScript/Rust code.
2. File operations: During the project planning stage, first confirm whether a dedicated MCP tool has been added to the project and record the corresponding name (if applicable) in the plan file. Otherwise, use the PowerShell 7 environment to support UTF-8 encoding.

## Coding Habits

1. During the coding process, first consider obtaining the configuration files for the formatting tools of the corresponding language, such as `.prettierrc`, `.eslintrc`, `.stylelintrc`, etc., to ensure the consistency of the code style.
2. When writing code, one should avoid overusing comments. That is, comments should only be provided for members with high coupling levels and complex business logic, etc., in cases where it is necessary.

<!-- oh-story:codex 开始：重新部署时整块替换，自己的内容写在块外 -->
# novels-yes — 网文写作工具集（Codex）

## Skill 路由表

Codex CLI 中优先通过 `$skill-name` 或 `/skills` 调用；自然语言也可触发对应 skill。

| 命令/意图 | Skill | 说明 |
|------|-------|------|
| `$story-long-write`、写长篇 | story-long-write | 长篇网文写作（逐章推进） |
| `$story-short-write`、写短篇 | story-short-write | 短篇网文写作（情绪驱动） |
| `$story-long-analyze`、长篇拆文 | story-long-analyze | 长篇小说深度拆解 |
| `$story-short-analyze`、短篇拆文 | story-short-analyze | 短篇小说拆文分析 |
| `$story-long-scan`、长篇扫榜 | story-long-scan | 长篇小说榜单与市场趋势 |
| `$story-short-scan`、短篇扫榜 | story-short-scan | 短篇小说榜单与情绪风口 |
| `$story-deslop`、去 AI 味 | story-deslop | 去除 AI 写作痕迹 |
| `$story-cover`、封面 | story-cover | 生成封面图 |
| `$story-publish`、发布资料 | story-publish | 发布准备：整理并核对平台书籍资料 |
| `$story-review`、审查 | story-review | 多视角对抗式审查 |
| `$story-import`、导入 | story-import | 逆向导入已有小说到项目结构 |
| `$story`、网文 | story | 工具箱路由 · 模糊意图自动分发 |
| `$story-setup`、准备写书 | story-setup | 环境部署 · hooks/agents/AGENTS.md 一键部署 |
| `$browser-cdp` | browser-cdp | 浏览器 CDP 工具 |

## 文件结构

- `拆文库/` — 拆文分析结果存放目录
- `{书名}/正文/` — 长篇小说正文章节
- `{书名}/正文.md` — 短篇小说正文
- `{书名}/设定/` — 角色设定、世界设定
- `{书名}/大纲/` — 卷纲、细纲
- `{书名}/追踪/` — 以 `_tracking-state.json` 为唯一主数据，自动生成固定 7 栏 `上下文.md`、逐章记录、核心角色状态卡、伏笔清单和作者/读者双时间线
- `{书名}/对标/` — 对标作品分析

## Codex 项目约定

- Codex custom agents 在 `.codex/agents/*.toml`，信任后需新开会话；若仍报 `unknown agent_type`，按 skill 的 solo/direct fallback 执行。
- Codex hooks 部署在 `.codex/hooks.json` 和 `.codex/hooks/`；项目 `.codex/` 层需要被信任，非 managed hooks 还需要在 `/hooks` 中 review/trust 后才会运行。
- 写正文前必须先有对应大纲：长篇 `大纲/细纲_第N章*.md`（或区间细纲 `大纲/细纲_第A-B章*.md`），短篇 `小节大纲.md`。Codex hooks 会做机械守卫，但 skill 流程本身也必须遵守。

## 与作者协作

- 回复用作者说话的语言，等后台助手时的进度说明也一样；主体用写书的话说（书、章、大纲、设定），不抛脚本名、字段名或状态名；报错时附原始报错。skill 里标着 `<!-- author-report -->` 的模板块只是格式参考，回复时直接输出其中的文字，不带代码块围栏。
- 作者要求记住、改掉或忘掉一条写作习惯/偏好时（如「记住：这本书对话用直角引号」），按用户明确类型或当前书类型走 story-long-write / story-short-write 的「作者记忆管理」；无当前书的通用习惯默认交长篇入口，限定本书却无法定位时问哪本书，不要求先建书，写入相应工作区或书目录的 `.story/作者记忆/`；不要存进编程工具自带的记忆。一次性要求直接照做，不记录。
- 不修改项目里已安装的 skill 文件（`SKILL.md`、`references/`、`scripts/`；story-setup 重新部署时覆盖除外）。skill 脚本报错时停下，把报错和所执行的命令告诉作者，不自行修补绕过。

## Compact 后恢复上下文

写作中的关键上下文：
1. 当前写作项目名称和进度
2. 最近讨论的角色设定变更
3. 未完成的伏笔列表
4. 当前章节的情绪/节奏目标

长篇先读 `{书名}/追踪/上下文.md`；短篇先读 `{书名}/设定.md` 和 `{书名}/小节大纲.md`。
<!-- oh-story:codex 结束 -->
