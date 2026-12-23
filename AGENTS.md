# MoFish collaboration and release policy

## User communication style (non-technical, user-first)

The user is developing MoFish out of personal interest and is not a coding or software-engineering specialist. Always follow these communication rules when talking with the user in chat:

- Speak from the **user and product experience perspective** in plain, natural everyday Chinese (what the screen looks like, what buttons to click, how the fish/water/sound feel).
- **Do NOT** list code file paths (such as `web/aquarium/fish.js`), function/variable names, command lines, commit hashes, or narrow programming jargon (such as WebGL, CanvasTexture, DOM, schema, RPC) in replies to the user unless they explicitly ask for technical details.
- When asking the user to make a decision, explain the options with simple visual descriptions or everyday examples so choices are immediately clear.
- Keep technical details, file paths, and detailed test metrics inside internal developer documents (such as `docs/HANDOFF.md`) for agent-to-agent continuity rather than cluttering chat replies.

## User-approved version hook

The user requested this workflow: only when they accept a version, invoke the release hook to manage it on GitHub. This instruction persists across chats working in this repository.

- Routine edits, previews, and ordinary commits do not trigger a release or version tag.
- Explicit acceptance such as “这个版本可以了，发版”, “确认当前版本”, or an unambiguous “这个版本可以了” about the current build authorizes this hook. Do not ask for the same approval again.
- A question, tentative feedback, or “继续改” is not version acceptance. If the target version is genuinely ambiguous, resolve it before releasing.
- Before the hook, inspect the diff for unrelated changes or secrets, run relevant verification, and commit the reviewed application changes with a descriptive message.
- Run `npm run release -- --dry-run` for a preview of the release. This checks tests, static build and Git history, but does not create commits, tags or pushes.
- On acceptance run `npm run release -- --message "<short summary>"`. If the user specifies a version, add `--version 0.2.0` (example). Without a version the first release uses package.json's version; later releases increment the patch number.
- The hook pushes reviewed HEAD to `origin/main` and an annotated `vX.Y.Z` tag atomically. Never force-push, delete a published tag, or silently merge conflicting remote changes.
- If a push fails, preserve the pending local tag and retry the same version after resolving connectivity. Report the failure; never claim a release without verifying GitHub.
- Report the version number, GitHub tag/commit link, and validation result after success.
- GitHub versioning and Sites deployment are separate. Acceptance for versioning does not by itself require publishing a new Site. If deployment is requested, deploy the exact release commit and report it separately.

## Repository

[Mintzz666/MoFish](https://github.com/Mintzz666/MoFish) · [当前状态](docs/STATE.md) · [产品路线与验收依据](docs/ROADMAP.md)

`npm start` runs the local preview. `npm test` runs model tests. `npm run build` writes static output to `dist/`.

Keep the product name MoFish and preserve local-first play, save compatibility, shared aquarium permissions and email sign-in without a ChatGPT login gate. Scope changes to the requested milestone. A roadmap entry or a completed review does not establish user acceptance.

## 三端协作

- **Mac mini · 本地 Codex** 负责主开发、macOS 原生构建（如适用）与实机验收。本仓库的主干为 `main`。只有 Mac 可在验收通过后合入主干。正式标签和发版只由 Mac 按上方版本钩子执行，站点部署需另行授权。
- **Windows · T3code3（Opus）** 负责独立盲审、修复和 Windows 跨平台回归。交付使用 `t3/fix/*` 或 `t3/feat/*`。
- **Linux · 云端 Antigravity** 负责 Linux/Web 开发修复、浏览器巡检、独立盲审和 PR 整理。交付使用 `cloud/fix/*` 或 `cloud/feat/*`，禁用 `agy/` 分支前缀。

两远端均不得合并主干、打正式标签或线上发版。受托审阅时，默认只读核对指定分支和提交，记录实际审阅的提交。只有明确要求修复时才改代码。保护已有工作区，必要时隔离检出。

## 分支与交接

- 同一分支同一时间只由一端写入。Mac 独占送审快照 `review/<topic>`。Windows 和云端只读 `review/*`，需要修改时从指定提交切出各自的交付分支，禁止回推快照。盲审交给未参与该改动的另一端，不自审。
- 派发云端任务前，Mac 先核对 GitHub 上的基线分支和提交，缺失时先按授权推送。若有不宜入库的背景，可在仓库外单独准备简短、无密钥的 `cloud-handoff.md`，由 Mintzz 上传到对应 Antigravity 项目。
- 每个任务优先通过 GitHub PR 交接，可先开 Draft PR。PR 正文按以下七项填写，缺少证据时写明原因。

1. **任务与基线**　目标、基线分支和提交。
2. **交付产物**　交付分支、提交和可核对的产物。
3. **改动清单**　改了什么、影响哪些行为。
4. **已验证项**　验证平台、方法、结果及证据。
5. **未验证项**　未覆盖的场景和原因。
6. **需 Mac 复测清单**　操作步骤和预期结果。
7. **约束与风险**　权限、兼容性、已知风险和回退办法。

根目录 `AGENTS.md` 只保留长期规则。主干、阶段或活跃分支变化时，覆盖更新 [docs/STATE.md](docs/STATE.md)，详细过程留在 PR 和专项验收记录中。状态页与交接材料不得包含密钥、凭据或 `.env` 内容。

## 项目与环境保护

- [旧交接记录](docs/HANDOFF.md)与历史任务说明仅供追溯，不再逐轮追加。既往授权、分工和部署记录不授予本轮操作权限。
- 保护用户存档、正式服务、冻结对照、已有站点、无关项目与凭据。恢复测试前先核对目标环境、访问权限、费用和迁移记录，避免重复建项目或重放迁移。新增费用须先确认。账号开通和私密凭据配置由用户处理。本流程不配置云端 DeepSeek Worker。
- 三端任务说明都须包含下方工作区与资源清理要求。

## Local workspace and resource hygiene

Every future Hermes task prompt must include local file/process management and end-of-task cleanup. Preserve source, lockfiles, user data, useful caches and necessary review evidence. Keep temporary browser profiles, screenshots, logs and test databases in a unique task-scoped directory; record paths and owner process IDs. Reuse the normal project directory rather than creating duplicate source trees or suffixed backup copies. Do not commit node_modules, dist, secrets, personal saves or large diagnostic artifacts.

Run bounded checks; avoid repeating unchanged passing checks or leaving installations running in the background. Shut down only browser instances, preview servers and database processes started by the task. Delete only confirmed disposable task-owned files; never broadly clean a user's Downloads, workspace, caches, other apps or databases. Use a dedicated disposable test database; no destructive schema reset against an arbitrary external connection string. Keep a concise handoff of results, retained evidence, cleanup performed and any remaining processes/artifacts. Code review and deployment worktrees may be retained while needed for pending findings, then removed through Git worktree commands once clean and no longer needed.
