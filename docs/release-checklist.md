# GitHub + npm 首次发布检查清单与发布记录

日期：2026-12-15。**状态：已发布 `agent-beat@0.1.0-alpha.0`（GitHub prerelease + npm dist-tag `alpha`）。**

## 1. 发布配置

- 包名 `agent-beat`，版本 `0.1.0-alpha.0`，许可证 MIT。
- GitHub 公开仓库：<https://github.com/DrizzleGig/agent-beat>（默认分支 `main`）。
- npm 公共包：`agent-beat`；`alpha` tag → `0.1.0-alpha.0`；`latest` 仍为占位版本 `0.0.1`。
- `package.json` 已含 `repository` / `homepage` / `bugs` / `author`，bin 路径使用 npm 规范化的 `bin/...` 形式。

## 2. 发布前门禁（通过）

- `npm test`：**263/263**
- `npm run check`：**144 个 JavaScript 文件**
- `npm pack --dry-run --ignore-scripts --json`：**118 文件**
- `node scripts/verify-package.js`：`ok:true`、`packageFiles:118`、`dshEntryLoadable:true`
- `npm run git-metadata:check`、`git diff --check`：通过
- `npm run release:check`：在干净提交后 **READY**（仅保留 prerelease 使用显式 dist-tag 的提示）
- 发布命令前确认目标 npm 版本未占用；npm 登录由用户本人在浏览器完成，未在仓库/对话中读取或保存令牌。

## 3. 执行结果

- 首次发布提交：`dee7e02`；bin 路径规范化修复：`ddd2609`。
- tag `v0.1.0-alpha.0` → `ddd2609`（annotated tag `edff3ec`）。
- GitHub prerelease：<https://github.com/DrizzleGig/agent-beat/releases/tag/v0.1.0-alpha.0>。
- npm publish：`npm publish --registry=https://registry.npmjs.org --tag alpha --access public`（显式官方 registry）。
  - tarball 118 文件；发布后 manifest 的五个 bin（`agent-beat`、`agent-beat-mcp`、`agent-beat-panel`、`agent-beat-claude-hook`、`agent-beat-codex-hook`）均已规范化保留。
  - npm 提示 `npm pkg fix` 会把 `./bin/...` 规范化为 `bin/...`；已应用并提交（`ddd2609`）。
- Registry 安装复核：在全新临时目录 `npm install agent-beat@0.1.0-alpha.0 --registry=https://registry.npmjs.org` 成功；`.bin` 链接齐全；安装后的 CLI `--help` 退出 0、`init` 退出 0，且 `agent-beat/conversation-probes` 与 `agent-beat/conversation` 子路径导入成功。
- 发布后 registry：`latest: 0.0.1`，`alpha: 0.1.0-alpha.0`。

## 4. 后续注意

- 本机默认 npm registry 是 `registry.npmmirror.com`；后续发布必须显式 `--registry=https://registry.npmjs.org`。
- `latest` 仍是占位包 `0.0.1`；要把它晋级为正式稳定版需另行决定版本、重新验收并发布（不能覆盖已发布版本）。
- 真实账号/模型/真人确认仍后置；Antigravity/Kiro 真实适配器、Gemini 交互 `/rewind`、Claude/OpenCode UI 级 rewind/fork、POSIX/断电验证仍是后续项。
- 发布不等于完成这些边界；不要把 mock 验证写成真实用户验证。

## 5. 发布后不改变的事实边界

- 宿主 e2e 是真实 CLI + 本地 mock 模型。
- 本轮发布未读取或复制真实凭据；npm 网页登录在用户浏览器会话中完成。
