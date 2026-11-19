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

GitHub: https://github.com/Mintzz666/MoFish

`npm start`: local preview. `npm test`: model tests. `npm run build`: static output in dist/.

Keep MoFish as the product title. Preserve local-first operation. Phase A was accepted and closed on 2026-10-18 after real-cloud checks and user-confirmed device tests; see docs/PHASE-A-ACCEPTANCE.md. This chat explicitly keeps acceptance closure separate from release: do not merge main, tag, or run the release hook for this closure. Phase B (complete single-player 3D/aquascaping/growth) was implemented on `hermes/single-player-3d` and reviewed/polished on `codex/phase-b-review-polish`; it is NOT merged or tagged and has passed real HTTP checks and is deployed to its independent QA Worker; device/user acceptance remains pending. B migrations are installed only on the independent QA project `gbcfyqtbezkgkstrfbzn`; the existing A project is unchanged. The user reordered the remaining work on 2026-10-18: B is the complete single-player visual/3D/animation/aquascaping upgrade (former C+D), and C is multiplayer sharing (former B). The Hermes long-run brief covered B only. On 2026-10-19 the user explicitly authorized Codex + Luna max to proceed with C before B device acceptance; see docs/PHASE-C-PROGRESS.md. See docs/HERMES-POST-A-LONG-RUN-PROMPT.md.

## Authorized independent Phase B QA environment

On 2026-10-19 the user selected the recommended MoFish organization and authorized proceeding with the independent B environment at zero added quoted cost. The project was quoted at $0/month and created as `MoFish-Phase-B-QA` (`gbcfyqtbezkgkstrfbzn`, `ap-south-1`). Its three migrations are installed and real SQL checks pass; real HTTP checks pass 64/64 and the separate `mofish-phase-b` Worker is deployed. The local Project uses a Git-ignored `.env.phase-b` and existing Wrangler OAuth; no Codex Cloud setup is required. Continue this already-authorized QA work without asking again for the same project/deployment approval. Any nonzero new quoted cost needs confirmation. Preserve A project `jxqlzuvpuaqwcdvgxnle`, Worker `mofish`, Tibo, old Sites and existing tokens. Read `docs/PHASE-B-NEXT-CHAT.md` for exact state, configuration and migration-version mappings; do not create the project twice or blindly replay migrations. No main merge, release or tag is authorized. The later explicit C authorization below supersedes the earlier multiplayer hold.

## Authorized Phase C QA continuation

On 2026-10-19/20 the user explicitly requested existing-version optimization, multiplayer C, full self-checks, and an overall aesthetics/interaction upgrade with Luna max assistance. They authorized C migrations on the existing QA project `gbcfyqtbezkgkstrfbzn`, an independent `mofish-phase-c` Worker and its exact Auth redirect. No new paid resource is authorized. Keep the B Worker as a frozen comparison and preserve the A project/Worker, Tibo, Sites, tokens and user saves. C device/email/audio/thermal/aesthetic acceptance remains separate from automated checks and release. Read `docs/PHASE-C-PROGRESS.md` and `docs/PHASE-C-ACCEPTANCE.md` for current evidence and migration history; never blindly replay migrations. Use the local ignored `.env.phase-c` and existing Wrangler OAuth. No Cloud environment configuration is needed.

## Hermes / Codex handoff

Read `docs/HERMES-COLLABORATION.md` and `docs/HANDOFF.md` when working on a Hermes development task or reviewing its results. Hermes uses a separate `hermes/<task>` branch and updates the handoff with actual verification evidence. Ordinary development branch pushes are not releases. Do not merge main, tag a product version or deploy during a routine handoff.

When the user asks Codex to assess Hermes's current work, default to read-only review of the specified GitHub branch/commit. Fetch it without overwriting existing local changes; use an isolated checkout/worktree when needed. Report findings and recommendations; modify code only if requested. Record the exact reviewed SHA because an unpushed local Hermes workspace cannot be read here.

## Approved roadmap and role division

The user has requested email/password auth, cloud saves across devices, later shared aquariums, and then improved UI/3D/motion/aquascaping. Read `docs/ROADMAP.md` for sequence and acceptance criteria. Hermes implements the scoped milestone; Codex guides, reviews and manages accepted releases. Do not implement all milestones in a single pass. Email auth must work without a ChatGPT login gate. The recommended initial stack is independent Cloudflare static hosting plus Supabase Auth/Postgres; no home server or extra D1 database is needed for the initial milestone. No cloud features are claimed complete merely because they appear in this roadmap.

The user also authorizes Codex to delegate Phase A fixes to Luna workers with max reasoning, then independently review the changes and manage the development branch. Hermes remains available for user-forwarded implementation tasks. Do not configure a cloud DeepSeek worker for this workflow. Worker completion is not user acceptance of a version.

The user has now requested that Codex and Luna finish Phase A, including the independent cloud entry and real integration checks. This authorizes configuring and deploying the MoFish test entry once the required account access is available; preserve the unrelated Tibo project and the existing private Sites deployment. Supabase account creation/connection and private credential setup stay with the user. This request does not accept a product version or authorize merging main or running the release hook.

## Local workspace and resource hygiene

Every future Hermes task prompt must include local file/process management and end-of-task cleanup. Preserve source, lockfiles, user data, useful caches and necessary review evidence. Keep temporary browser profiles, screenshots, logs and test databases in a unique task-scoped directory; record paths and owner process IDs. Reuse the normal project directory rather than creating duplicate source trees or suffixed backup copies. Do not commit node_modules, dist, secrets, personal saves or large diagnostic artifacts.

Run bounded checks; avoid repeating unchanged passing checks or leaving installations running in the background. Shut down only browser instances, preview servers and database processes started by the task. Delete only confirmed disposable task-owned files; never broadly clean a user's Downloads, workspace, caches, other apps or databases. Use a dedicated disposable test database; no destructive schema reset against an arbitrary external connection string. Keep a concise handoff of results, retained evidence, cleanup performed and any remaining processes/artifacts. Code review and deployment worktrees may be retained while needed for pending findings, then removed through Git worktree commands once clean and no longer needed.
