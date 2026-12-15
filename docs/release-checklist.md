# GitHub + npm 首次发布检查清单

日期：2026-12-15。**状态：用户已授权执行发布；本文件记录发布前检查与执行顺序，最终结果在文末追加。**

## 1. 当前发布配置

- 包名 `agent-beat`，仓库版本 `0.1.0-alpha.0`。npm 上已有占位包；公开元数据 `latest` 为 `0.0.1`，早于本仓库版本。
- GitHub 仓库已新建为公开仓库：<https://github.com/DrizzleGig/agent-beat>；本地 `origin` 指向 `https://github.com/DrizzleGig/agent-beat.git`。
- `package.json` 已补 `repository` / `homepage` / `bugs` / `author`，许可证 MIT。
- 最新验证基线：`npm test` **263/263**、`npm run check` **144 JS**、`npm pack --dry-run` **118 文件**、`verify:package` okay、`git-metadata:check` / `git diff --check` 通过。
- 离线只读审计 `npm run release:check`（`scripts/release-check.js`）：提交前因工作树脏而阻断；提交并配置 remote 后应通过。该脚本不提交、不推送、不发布、不联网、不读凭据。

## 2. 发布前仍需完成（需用户授权或本人操作）

1. **npm 登录/2FA/OTP 与发布权限**：不在此对话、脚本或仓库里索取、保存令牌；需要在用户自己的终端/浏览器完成 `npm login` / OTP。
2. **显式 dist-tag**：`0.1.0-alpha.0` 是 prerelease；保留占位包 `0.0.1` 为 `latest`，使用 `npm publish --tag alpha`（或 `next`），不要默认移动 `latest`。若要稳定版，另提版本并重新验收。
3. **最终确认**：用户已授权在新仓库下完成 commit → push → tag → npm publish；执行前仍需通过全量验证且工作树干净。
4. 真实账号/模型/真人确认仍后置；发布不改变该边界。

## 3. 执行顺序（授权后）

```powershell
npm run release:check -- --json
npm test
npm run check
npm pack --dry-run --ignore-scripts --json
npm run verify:package

git add -A
git commit -m "feat: release agent-beat 0.1.0-alpha.0"
git push -u origin main

git tag -a v0.1.0-alpha.0 -m "agent-beat 0.1.0-alpha.0"
git push origin v0.1.0-alpha.0

# npm 登录/OTP 由用户本人在终端完成；prerelease 用显式 tag
npm publish --tag alpha
npm view agent-beat version dist-tags --json
```

发布后在一个全新临时目录执行 `npm pack agent-beat@0.1.0-alpha.0` 或安装 `agent-beat@0.1.0-alpha.0`，检查 CLI/MCP/DSH 入口并复核 `verify-package`。

## 4. 发布后不改变的事实边界

- 真实账号、真实模型、真人确认仍然后置；宿主 e2e 是真实 CLI + 本地 mock 模型。
- Antigravity/Kiro 真实适配器、Gemini 交互 `/rewind`、Claude/OpenCode UI 级 rewind/fork、POSIX/断电验证仍是后续项。
- 发布不等于完成这些边界；不要把 mock 验证写成真实用户验证。

## 5. 发布记录

（发布完成后在此追加 commit、tag、npm dist-tag 与安装复核结果。）
