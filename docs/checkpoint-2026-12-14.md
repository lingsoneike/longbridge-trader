# 长桥助手进度归档｜2026-12-14

这是开发快照，不是发布版或运行账户备份。上次代码基线为 `08bdc17099ee82acc539fa15bab675d4ecf7c5e1`。本次保留代码、构建产物、测试、设计与失败记录，不包含本机账户数据库、登录会话、凭证、模型授权、已安装的运行程序或个人配置。检出提交不会恢复交易权限或定时任务。

## 从这里继续

| 项目 | 当前状态 | 接续入口 |
|---|---|---|
| 工作台与双模拟 | 已有隔离研究、人工审核、接管、对账与冷启动测试。双实例停止检查在同一进程内完成，两种运行时各 6/6。真实模型、完整界面和跨进程接管仍待验。 | [目标与边界](investment-goals.md) · [逐步验收记录](investment-acceptance.md) |
| 港股收盘复核 | `verify-paper-session-close` 6/6，已完成，保留原 OpenSpec 状态。12 月 14 日北京时间 23:51，港股盘中 290/330，09:30–10:10 缺记录，盘后 471/471；美股盘中 81/81。不能据此证明跨日或整周连续。 | [收盘任务](../openspec/changes/verify-paper-session-close/tasks.md) |
| Agent 重新配对 | `isolate-paper-rebinding-requests` 0/7，只有提案和失败基线。10 组离线诊断中 3 组不符合预期，旧申请或草稿可能重新出现。替身无新增委托写入。下一步从 1.1 开始，不视为已修复。 | [复现记录](../openspec/changes/isolate-paper-rebinding-requests/design.md) · [任务](../openspec/changes/isolate-paper-rebinding-requests/tasks.md) |
| 评估与学习 | 本地模拟只有 1 个回合、1 个学习样本，未有可计分预判。合成样本只验证计算和拒绝条件，不能证明盈利或支持应用模型。 | [验收凭证目录](evidence/) |

## 复验

先恢复与 [SDK 清单](../vendor/longbridge/package.json) 对应的原生模块。Git 不跟踪 `node_modules`。本次 Windows x64 复验把可信的 `longbridge-win32-x64-msvc@5.6.0` 包目录复制到 `vendor/node_modules/longbridge-win32-x64-msvc/`，确保目录直接包含 `package.json` 及 `longbridge.win32-x64-msvc.node`，后者 SHA256 为 `81834e5b3d1f5bf6322cad78c52d439636b3761983f2051baad7d66a3a51b536`。可用 PowerShell `Get-FileHash vendor/node_modules/longbridge-win32-x64-msvc/longbridge.win32-x64-msvc.node` 核对。其他平台按清单选择相应模块，不使用 Windows 文件。

仓库根目录，Node 24。第一条只核对[最近一份离线凭证](evidence/run-2026-12-14T15-20-33-562Z.md)与源码；第二条重跑 15 项目标所覆盖的 65 条命令。通过不代表覆盖上述配对问题。OpenSpec 使用 CLI 2.4.1。

```sh
node scripts/verify-investment.mjs --check run-2026-12-14T15-20-33-562Z.md
node scripts/verify-investment.mjs
openspec validate --changes --strict
openspec list --json
```

独立验证脚本按验收记录引用及其本地依赖留存，见 [SHA256 清单](../validation/SHA256SUMS)。为保留原始指纹，不改脚本的相对路径。需要复跑时，在一个新目录内将仓库检出为 `longbridge-trader`，再将仓库内 `validation/longbridge-v2-validation` 整个目录复制到仓库旁边，勿覆盖已有验证目录。进入仓库后可执行 `node ../longbridge-v2-validation/research-two-hosts.mjs`。桌面集成另需对应 Windows/DSH 环境。不要批量运行部署或安装脚本；测试用补丁仅用于一次性隔离环境。
