# agent-beat

[English](README.md) · [快速试用](#快速试用) · [接入工具](#接入工具) · [升级前必读](docs/v1.0.0.md) · [MIT 许可证](LICENSE)

**从 AI 改过的文件，找到当时的决定。看过结果再改主意，沿新分支继续。**

[1.1.0 版本说明](docs/v1.1.0.md)支持分步创建提案、预览生效条件和就地确认。待办可以标记完成、说明原因后免除，或重新打开。沿用 [1.0.1 的核验说明](docs/v1.0.1.md)，看到“目标待核对”时请对照实际文件和所选方案。

销量报表的总数是对的，却少了一种商品。原来，生成报表时把 `00127` 和 `127` 都当成了整数。用 agent-beat 可以从 `report.json` 查到这次选择，预览改选会影响哪些文件，再换成按原编号统计，对照两次结果。

![命令行示例图解。按整数合并时只有一行 100 件，保留前导零后分别是 40 件和 60 件，两次选择都保留在决策树里。](.github/media/fork-zh.gif)

## 快速试用

准备好 Git 和 Node.js 20 以上版本（含 npm），在交互式终端里运行下面三行。[这个示例](examples/fork-demo.js)用脚本模拟报表生成，使用临时目录，无需安装依赖或配置模型密钥。

```sh
git clone https://github.com/DrizzleGig/agent-beat.git
cd agent-beat
npm run demo:fork
```

在这个临时示例中，按提示逐次输入，每次输入后按回车。

| 输入 | 观察结果 |
| --- | --- |
| `auto` | 允许示例自动采纳推荐的编号规则。两种商品合成一行，`127` 售出 100 件。 |
| `revert d-0001` | 核对回退预览后确认。示例恢复原报表，保留旧选择，并建立新分支。 |
| `2` | 选择「保留原始文本」。 |
| `yes` | 确认后重新生成报表。`00127` 售出 40 件，`127` 售出 60 件。查看末尾的两条路线。 |

示例退出时会清理临时目录。想自己点点看，可以用浏览器打开本地的 [src/panel/tree.html](src/panel/tree.html)，筛选 `report.json`，再点原路线和改选路线。这个只读示例多了订单范围和汇总方式两个节点，编号与命令行示例不同。

## 接入工具

| 你想做什么 | 从这里开始 |
| --- | --- |
| 先看提案、推荐理由和依据，再决定怎么做 | [本地面板](README.md#live-panel-decision-confirmation-read-only-views-and-controlled-revert) · [命令行](README.md#work-in-a-project) |
| 让 Agent 提交选项、查询历史、预览改选影响 | [MCP 服务](README.md#use-from-an-mcp-client) · [Skill](skills/agent-beat/SKILL.md) |
| 在写入前检查受支持的文件修改 | [Codex CLI 和 Claude Code](README.md#claude-code-and-codex-host-status) · [DSH 工作台](docs/phase-11-workbench.md) |
| 查看改选后的文件差异、继续未完成的工作 | [分步执行与结果对照](docs/execution-and-results.md) · [对话恢复能力](docs/host-conversation-rollback-matrix.md) |

首次安装命令行可运行 `npm install -g agent-beat@1.1.0`。从源码接入 MCP 时，在仓库根目录运行 `npm ci`。已有项目先备份工作区和账本，阅读[升级与恢复指南](docs/v1.0.0.md)。启用跨文件分步后，旧版本无法读写 v6 账本。

## 在自己的项目里使用前

- **记录范围**　账本记录显式提交的选择、依据和登记过的文件结果。写入检查取决于宿主实际转交的操作，覆盖范围见[写入检查说明](docs/write-review.md)。
- **隐私**　`.agent-beat/` 可能包含完整文件快照，请加入 `.gitignore`，避免上传或公开分享。
- **回退范围**　多条决策路线共用一个工作目录。先看影响预览，再确认恢复。已经发出的消息、外部请求等操作无法随文件一起撤销。对话能从哪一步继续，取决于宿主支持。

如果这个工具帮你找回过一次关键选择，欢迎[给仓库点个 Star](https://github.com/DrizzleGig/agent-beat)。遇到问题可以[提交 Issue](https://github.com/DrizzleGig/agent-beat/issues/new)，写明使用的工具、卡住的步骤和预期结果。请先去掉密钥、私人路径和文件原文。
