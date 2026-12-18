# Tasks

## 1. 固定原行为与验收样本（Flash）

- [x] 1.1 在 `docs/investment-goals.md` 补充 A03/C03 研究反馈周口径、三组去向和两条守恒式；核对 H1–H10，并在 `docs/investment-acceptance.md` 记录基线及未验证边界。
- [x] 1.2 在 `test/unit/research-feedback.mjs` 用真实临时数据库复现 H4 两本合计相同、两周判断相反，补 H1/H2/H5/H6 明确期望；运行 `node --test test/unit/research-feedback.mjs`，记录旧实现因缺少周明细失败的断言，不以夹具异常代替。
- [x] 1.3 补 H7/H8、迁移前无日期与明确未分类并存、矛盾行、回拨及 SQLite 超大整数；分别断言两实例、审核和重启前后的原合计、授权、时间去向及读前后变化数，记录旧版结果。

## 2. 同批派生和本人范围（Flash）

- [x] 2.1 在 `lib/team/research-feedback.js` 和 `lib/team/research-drafts.js` 的原查询、分类与事务中派生八周、较早和无法归周的分类计数；跑 `node --test test/unit/research-feedback.mjs test/unit/research-drafts.mjs`，复核 H1–H8、全部六类逐项守恒、原反馈形状及 100/101 边界，记录结果。
- [x] 2.2 在 `test/blackbox/team-collaboration.mjs` 扩展本人列表回归：两模拟模式均有正例，403/409、跨范围、旧草稿、50/51 与摘要上限独立、响应键白名单、快照与工具不泄露、审核及订单无额外副作用；执行该脚本和 `test/blackbox/timed-research.mjs`、`test/blackbox/timed-research-records.mjs`，在验收记录列出实测结果与限制。

## 3. 轻量复盘展示（Flash）

- [x] 3.1 在 `ui/core/` 实现纯数据校验和展示投影并在 `test/unit/workbench.mjs` 加 H9/H10：缺字段、空周、错周、分类对调、附带敏感键、未决和截断。执行 `node --test test/unit/workbench.mjs`，核实畸形数据不输出周数字、可信旧提醒仍保留，不模拟 React 或 DOM。
- [x] 3.2 在 `ui/components/ResearchDrafts.js` 接入默认折叠的本人周明细，保持原失败清空及切换隔离；同步 `ui/core/locale.js`、`locale/zh.json` 和 `locale/en.json`。运行 `node scripts/build-ui.mjs`、`node scripts/build-ui.mjs --check`、`node --check client.js`，核对新增双语键及生成物一致。
- [x] 3.3 在验收记录写出 H9/H10 读取、展开、重读、切换及错误的用户路径和实际可验证范围；逐项对照无额外请求、无常驻面板、无操作入口变化。只在已获准且已加载本副本的现有认证页面做实测；否则记录视觉与交互待验，不得安装或替代渲染。

## 4. 独立复核和最终评测（主代理，开发者不得代勾）

- [x] 4.1 复用非 GPT 代理交叉检查时间、权限和独立 UX；主代理审查完整差异，在系统 Node 和桌面 Electron Node 各复跑 2.1、2.2、3.1 六套检查并独立复算跨周与 101 轮样本。逐个进程内验证 M1–M7 触发预期断言、复核还原指纹和原版 H4 反例，修复后再验，将证据和待验边界写入验收记录。
- [x] 4.2 主代理执行 `node scripts/verify-investment.mjs --record` 及 `--check <回执文件名>`，核对回执覆盖、`node scripts/build-ui.mjs --check`、`openspec validate --changes --strict`、`git diff --check` 和交付范围，记录实际结果；将功能回归和真实多周证据分开，不能宣称盈利、连续运行或调度已获授权。
