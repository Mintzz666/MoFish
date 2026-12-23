# MoFish 当前状态

2026-12-23（UTC） · [协作与发版规则](../AGENTS.md) · [本机验收记录](V0.3-ACCEPTANCE.md)

- **主干与版本**　默认分支为 `main`。GitHub 最新正式标签 [v0.3.0](https://github.com/Mintzz666/MoFish/tree/v0.3.0) 对应 `7949baa`。12 月 12 日验收记录中的“未发布”描述当时的测试构建。线上站点版本须独立核实。
- **活跃分支**　Windows 的 [t3/feat/v0.3-living-aquarium](https://github.com/Mintzz666/MoFish/tree/t3/feat/v0.3-living-aquarium) 从 `7949baa` 分出，核对时为 `8f540ae`，尚未合入主干。Mac 接收交付时先核对最新提交和七项交接单，再复测存档兼容、交互和显示。
- **验收范围**　0.3 本机验收覆盖离线恢复、浏览器操作和模拟共养。真实云端双账号、邮件，以及实体设备的功耗与声音体验仍需另验。

## 历史阶段与环境定位

- [A · 身份与云存档](PHASE-A-ACCEPTANCE.md) 已验收，原服务 `mofish` 保持独立。
- [B · 单人 3D 与造景](PHASE-B-NEXT-CHAT.md) 的开发与复核分支为 `hermes/single-player-3d`、`codex/phase-b-review-polish`。`mofish-phase-b` 保留为冻结对照。
- [C · 多人共养](PHASE-C-ACCEPTANCE.md) 对应 `codex/phase-c-shared-aquariums`。`mofish-phase-c` 与 B 共用独立测试数据库，服务各自隔离。0.3 本机验收时该测试项目已暂停，本轮未复查在线状态。

以上旧分支的提交已包含在 `main`。历史记录只用于追溯，恢复测试前须重新核对环境与迁移记录。
