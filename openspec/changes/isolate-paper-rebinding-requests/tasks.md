# Tasks

## 1. 核对中的撤单和改价

- [ ] 1.1 更新 `docs/investment-goals.md` A04 目标和 `docs/investment-acceptance.md` 失败基线。在仓库黑盒夹具中分别延迟撤单与改价的委托读取，模拟仅撤权、撤权再配对、直接换绑、其他计划撤权和正常返回。运行 `node test/blackbox/broker-paper-operator.mjs`，确认原实现有旧申请进入待审的失败，记录请求、审批状态及替身写次数。
- [ ] 1.2 在同一黑盒中让新配对的新申请先得到逐笔批准，再释放旧执行的读取。分别核对直接和逐笔路径的拒绝码、批准可用性、原单状态与替身调用次数；记录实测结果，不把推断当作已复现。仅使用合成账户和可控响应，保证异常退出清理。
- [ ] 1.3 在 `index.js` 保留首次配对核验，核单返回后在申请入列或占用批准之前重验，保留原有提交前校验。复跑上述黑盒及 `node test/unit/agent-paper-confirmation.mjs`、`node test/unit/agent-paper-binding.mjs`；旧请求不入列、不消耗新批准，正常新请求显式执行一次，重复不再发出。同步更新 A04 命令与结果。

## 2. 管理草稿的列表和本人确认

- [ ] 2.1 在 `test/unit/agent-paper-management.mjs` 与操作员黑盒分别覆盖暂停计划和关闭团队；用不同旧草稿验证列表与跳过列表直接确认，交叉撤权后立即重配、期间查看列表、直接换绑及恰好到期。先跑两套测试，将修复前的失败和 A04/B03 预期写入目标与验收文档。
- [ ] 2.2 在 `index.js` 和 `lib/team/agent-paper-management.js` 绑定创建时的管理资格，要求列出、取用均验证原配对与当前范围。运行 `node test/unit/agent-paper-management.mjs` 和 `node test/blackbox/broker-paper-operator.mjs`，断言旧编号拒绝、计划及团队不变、新编号只生效一次、其他计划不受影响、非本人被拒且列表脱敏；记录结果和未验证边界。

## 3. 综合复验

- [ ] 3.1 在隔离进程分别暂时移除核单后和管理草稿原配对检查，确认对应测试确实失败，恢复后比对文件摘要并复跑。用系统 Node 和桌面内置 Node 交叉验证仓库黑盒，确认旧请求无替身写入、已有未知结果不重发。记录反向探针、版本与退出状态。
- [ ] 3.2 确认上述回归纳入离线验收命令，执行 `node scripts/verify-investment.mjs --record`、`node scripts/verify-investment.mjs --check <新凭证文件名>` 和 `openspec validate isolate-paper-rebinding-requests --strict`，在验收记录补新凭证和范围说明；不接触实际券商、实盘、外部模型或运行中配置。
