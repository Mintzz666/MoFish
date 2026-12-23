# MoFish 当前状态

2026-12-23（UTC） · [协作与发版规则](../AGENTS.md) · [整窗鱼缸](https://github.com/Mintzz666/MoFish/pull/2) · [首页重开补丁与发布核验](https://github.com/Mintzz666/MoFish/pull/3)

## v0.3.2 · 整窗鱼缸与网页重开

- **发布**　主干为 `main`。本轮为 v0.3.2，基线为已发布的 [v0.3.1](https://github.com/Mintzz666/MoFish/tree/v0.3.1)（`5c68840`）。画面对照为 [v0.3.0](https://github.com/Mintzz666/MoFish/tree/v0.3.0)（`7949baa`）。Cloudflare Workers Builds 连接主干。v0.3.2 已单独获准在验证通过后同步原站点，实际结果见补丁交接单。站点保持游客本机保存，未配置正式云端账号。
- **首页重开补丁**　[PR #3](https://github.com/Mintzz666/MoFish/pull/3) 修复静态站点跳转后，浏览器可能拒绝用缓存首页刷新、打开第二页或断网重开的问题。原站点仍使用原网址。保留网站数据，切换入口前先导出存档。详见[部署后复测](NATIVE-REDESIGN.md#静态站点部署后复测)。
- **交付**　Mac 从 Windows 的 `t3/feat/native-redesign`（`a4d94dd`）切出 `codex/native-redesign-final`。已包含 `t3/feat/v0.3-living-aquarium`（`8f540ae`）和主干的 `dfac523`。两条 Windows 分支保留原状。画面、交互和兼容性取舍见 [设计说明](VISUAL-DESIGN.md) 与 [版本记录](../CHANGELOG.md)。
- **体验**　小像素鱼游在整扇窗口里，水深随窗口变化。滚轮直接拉近拉远，横向滚动平移。开关灯时工具栏文字和底色同步切换，水下保留渐变。关灯后重开或从平面切回立体，第一眼就是夜景。Mac 端修正了水面错位、手机抽屉转屏、全屏右键菜单、静静看中的详情与改名、快捷键和布景选择等问题。共养时，已经打开的选鱼窗口也会跟随权限和鱼缸余位更新。
- **存档**　保留 v2、鱼的种子、成长规则和造景位置。用 v0.3.0 新建的测试缸验证过隔离导入、重开和从新版离线文件导回旧版。修正了断网重开时离线就绪判断延迟和立体画面提示被盖掉的问题。导入后能立即导出被替换的本机原件。切换浏览器、独立应用或离线文件前要先导出备份。没有接触在用存档。
- **已验证**　[Mac 验收](NATIVE-REDESIGN.md#10-mac-验收) 列出真实 PostgreSQL、CPU 浏览器完整流程和 12 个专项、升级、断网重试与 15 分钟长测的结果。整窗鱼缸另测了 Mac Safari、水声、添加到程序坞、同缸性能对比、iPhone 竖屏与本机模拟双账号共养。补丁定版提交及 Mac、Linux 复跑结果见 [PR #3](https://github.com/Mintzz666/MoFish/pull/3)。
- **尚未验证**　实体触控板和持续手拖窗框、iPhone 真横屏与发热续航、iPad 真机、真实云端双账号、邮件和实时推送。Safari 自身的地址栏在本机保持浅色，添加到程序坞后的独立窗口标题栏可随灯光切换。后续复测按[第 7 节](NATIVE-REDESIGN.md#7-请在-mac-端复测)执行。

## 历史阶段与环境定位

- [A · 身份与云存档](PHASE-A-ACCEPTANCE.md) 已验收，原服务 `mofish` 保持独立。
- [B · 单人 3D 与造景](PHASE-B-NEXT-CHAT.md) 的开发与复核分支为 `hermes/single-player-3d`、`codex/phase-b-review-polish`。`mofish-phase-b` 保留为冻结对照。
- [C · 多人共养](PHASE-C-ACCEPTANCE.md) 对应 `codex/phase-c-shared-aquariums`。`mofish-phase-c` 与 B 共用独立测试数据库，服务各自隔离。0.3 本机验收时该测试项目已暂停，本轮未复查在线状态。

以上旧分支的提交已包含在 `main`。历史记录只用于追溯，恢复测试前须重新核对环境与迁移记录。
