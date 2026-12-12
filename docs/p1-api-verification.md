# Orbit P1 接口与查询验收记录

P1 在桌面端 UI 更新工作树的 P0 基线上接入五个聚合接口。请求次数来自本机自动化测试，数据库行数为测试数据结果。线上流量、PostgreSQL 执行计划和生产延迟尚未实测。

## 12 月 6 日第二轮复验的 A、B、C 修复

先在原实现上运行 7 个新增用例，全部在预期的请求计数或缓存断言处失败。修复后，`hubQueryFlow`、`p1Realtime` 和 `p1Panels` 三个文件合计 33 项通过。用例挂载真实页面或驱动真实 Store，分别通过 Axios 适配器和本地 IPC 测试替身控制返回顺序。

| 场景 | 修前实测 | 修后实测 |
| --- | --- | --- |
| A · 驻留工坊，本地目录 IPC 先失败，聚合随后 404 | 旧目录、在线、排行调用分别为 0、0、0 | 分别为 0、1、1。页面显示 1 人在玩和综合榜作品，同时保留本地目录错误。已有离页用例仍为 0、0、0。 |
| B · 同身份认证推送及 WS 首连先于启动 IPC 完成 | 首连成功读取通知中心，释放 IPC 后累计 2 次 | 释放前后累计均为 1 次。启动读取先完成、换号、注销再登、断线重连用例也通过。 |
| C · 考勤离页或切到记录核查后，聚合才返回 404 | 两种场景中，旧成员和周时长均各读 1 次 | 整个面板卸载后两个请求均为 0。仅切到记录核查时仍有名单订阅者，成员读 1 次，周时长为 0。 |
| C · 面板卸载后才收到成员名单 | 聚合成功和旧成员请求成功两种结果都写入了 60 秒缓存 | 两种结果均保留空缓存。随后挂载成员页均新增 1 次成员读取，展示新名单。 |
| C · 账本明细探测在途，切到趋势后卸载，再释放 404 | 旧汇总、明细、趋势分别读 2、1、1 次 | 三个旧接口均为 0 次。 |

工坊按目录任务和本次页面访问分别判断是否允许回退。冷启动按账号代际记录通知中心是否已尝试读取。考勤名单与账本聚合各自持有查询订阅，最后一个消费者离开后，在途结果失去回填资格。共用查询 hook 现在传递有效性回调，钱包订单和凭证编辑的应用目录通过无参函数继续使用原有请求默认值。

### A、B、C 串行验收

在 macOS、Node v24.14.1、Bun 1.3.14 下按表中顺序执行。

| 范围 | 命令 | 结果 |
| --- | --- | --- |
| 服务端 | `bun run typecheck`、`bun run build` | 均通过 |
| 服务端 P1 专项 | `bun test specs/p1-*.spec.ts` | 4 个文件，24 通过、0 失败 |
| 服务端全量 | `bun test specs/ -t '^(?!.*DirectMail 明确拒绝建连时允许队列退避重试).*$'` | 35 个文件，183 通过、23 跳过、0 失败。按名称仅排除指定 DirectMail 用例。 |
| 桌面端 | `bun run typecheck`、`bun run test`、`bun run build` | 类型检查和构建通过。65 个文件，470 通过、1 跳过、0 失败。macOS 跳过 Linux basic_text 用例。 |
| Electron 主题 | `./node_modules/.bin/electron --user-data-dir=<临时目录> test/e2e/verify-ui-tokens.cjs` | 4 类窗口 × 2 套主题 × 8 组媒体偏好，共 64 组通过 |
| Electron 交互 | `bun run test:e2e:panels`、`bun run test:e2e:card-conversion`、`bun run test:e2e:attendance-records` | 三项通过。卡牌兑换运行中 Chromium 输出 GPU 诊断，脚本断言通过并以 0 退出。 |
| Git | Orbit 和平台分别执行 `git diff --check`，组件库子仓执行 `git status --porcelain` | 两处空白检查通过，组件库子仓工作树干净，平台已有子模块指针差异。 |

三项时序修复由本机组件、Store 和 Axios 回归验证。Electron 本轮覆盖主题和上述三项交互，未重放第二轮独立审计的 CDP 故障注入流程。

## 12 月 6 日阻断项回归

以下七项均先在修复前运行失败断言，再更改实现。桌面端测试使用真实 Store、页面组件或 Axios 适配器，服务端工坊测试通过真实控制器、目录和排行服务读取固定数据。

| 场景 | 修前观测 | 修后断言 |
| --- | --- | --- |
| 通知中心单段失败 | 只让公告或通知失败，另一段仍保留旧值，服务变为离线 | 两个失败方向分别验证。成功段更新，失败段保留当前数据，下轮可重试。两段均失败才离线。 |
| 工坊在线快照失败 | 错误同时包含在线和排行 | 仅在线段报错。目录和排行保留 8 位玩家、4.5 分、2 条评分和本人评分数据，在线人数归零。 |
| 工坊切回综合榜 | 进页、切到最高评分、切回综合推荐累计读取 1、2、2 次 | 聚合可用时首次仅 1 次 HTTP，两次切换后累计 2、3 次，页面显示最新综合排名。 |
| 今日专注页冷启失败后首次建连 | 首次建连使通知中心读取数从 1 变为 2 | 首连保持 1 次，下轮陈旧检查才变为 2 次。断线重连仍立即补齐。 |
| 工坊离页后收到 404 | 目录、在线、排行各多发 1 次旧请求 | 迟到的 404 仍被记忆，离页后三条旧请求均为 0，工坊无错误提示。复访仅发三条旧请求并更新目录。 |
| 博客迟到写回 | 托管、外部博客保存后注销，两种结果都覆盖已清空的博客 | 两种保存均在注销后完成，个人博客保持为空，目录刷新、成功通知、关闭弹窗均为 0 次。解绑、同步、恢复和下架共用身份代际校验。 |
| 撤销队长细分角色 | 保留管理员后，身份代际和排班缓存键均不变 | 真实排班鉴权读取 `organizationRoles`。撤销 `lec-studio:captain` 后代际递增，缓存项立即清空。作用域也覆盖 `roles`，两组角色分别规范化、排序和去重，组织标识保留大小写。 |

### 本轮串行门禁

macOS 环境使用 Node v24.14.1 和 Bun 1.3.14。以下按执行顺序列出，退出码均为 0。Electron 使用独立测试配置目录。

| 范围 | 命令 | 结果 |
| --- | --- | --- |
| 服务端 | `bun run typecheck`、`bun run build` | 类型检查、构建通过 |
| 服务端 P1 专项 | `bun test specs/p1-*.spec.ts` | 4 个文件，24 通过 |
| 服务端全量 | `bun test specs/ -t '^(?!.*DirectMail 明确拒绝建连时允许队列退避重试).*$'` | 35 个文件，183 通过、23 跳过、0 失败。名称过滤只排除指定的 DirectMail 环境用例。 |
| 桌面端 | `bun run typecheck`、`bun run test`、`bun run build` | 类型检查、构建通过。65 个测试文件，463 通过、1 跳过、0 失败。跳过项为 Linux 的 basic_text 后端用例。 |
| Electron 主题 | `./node_modules/.bin/electron --user-data-dir=<临时目录> test/e2e/verify-ui-tokens.cjs` | 4 类窗口 × 2 套主题 × 8 组媒体偏好，64 组通过 |
| Electron 交互 | `bun run test:e2e:panels`、`bun run test:e2e:card-conversion`、`bun run test:e2e:attendance-records` | 面板、卡牌兑换和考勤表格均通过 |
| Git | Orbit 与平台工作树分别运行 `git diff --check` | 均通过；`packages/ui` 子仓工作树干净，平台已有的子模块指针差异保留 |

本轮变更位于 `apps/lec-orbit`，未提交、推送或发布。七项问题的业务回归在本机测试环境验证，本轮未使用线上账号或外部 PostgreSQL、Redis。

## 前后端读取对比

| 场景 | 原 HTTP 次数 | 已支持聚合 | 旧服务首次 / 此后 | 行为 |
| --- | ---: | ---: | ---: | --- |
| P1-1 工坊首次加载 | 3 | 1 | 4 / 3 | 目录、在线、排行共享一次过滤后的在线快照，本机数据并发刷新。服务端默认热门，桌面端首次沿用综合榜，切榜只刷新排行榜。 |
| P1-1 通知中心 | 2 | 1 | 3 / 2 | 保留公告 HTML、纯文本、回执和通知完整载荷。 |
| P1-2 Punch 今日摘要 | 10 | 2 | 11 / 10 | 九段业务合为一次，设备网络策略另发一次。单段失败保留其余结果，401、缓存、托盘和同步时间沿用原读取处理。 |
| P1-3 管理考勤时长页 | 2 | 1 | 3 / 2 | 按冷缓存统计。聚合成功回填 60 秒成员缓存，切到成员页可省一次。 |
| P1-3 财务账本 | 2 | 1 | 3 / 2 | 合法日期仅取汇总和当前明细或趋势。日期倒置时零请求，记账、作废或冲正后重新加载。 |

能力按基址和路由在本次运行内记忆，仅 HTTP 404、405、501 触发散接口回退。401、403、500、502、503、超时和离线均保留原错误语义。聚合成功响应内的单段 404 只影响该段。并发能力探测只共享是否支持的结果，各调用仍使用自己的参数和身份。

五个聚合接口经过真实 Nest HTTP 入口及守卫测试，普通成员访问两条管理接口均返回 403。服务端委托原读取处理分页、时区、称号、积分等规则。正式成员的目录、在线、排行、公告回执和账本均有测试账号过滤覆盖。

## 实时与数据库

| 项目 | 改造前 | 改造后与验证口径 |
| --- | --- | --- |
| P1-4 工坊在线 | 页面可见时每 15 秒轮询 | 仅在工坊页通过 WS 触发在线补拉。今日页首连、重连、普通在线推送和跳号推送均为零次在线请求；进入工坊由目录聚合读取。工坊页断线重连立即补拉一次，连续覆盖后轮询间隔可延至 60 秒。 |
| P1-4 通知中心 | 使用原陈旧检查时钟 | 连续覆盖时补拉上限为 120 秒。今日页启动读取与首次建连共用一次通知中心请求。若读取在建连前已完成，维持常规轮询直至连接内成功补齐；若读取在连接内完成，可在握手后延长轮询。断线重连立即补拉一次，缺号和超阈恢复可见也会触发补齐。不同账号分别建连并隔离晚到消息。Punch 沿用原时钟，打卡中每 180 秒心跳，包括主窗口隐藏时。 |
| P1-5 工坊历史 | 每个应用读取所有历史版本 | 按时间和 ID 选活跃、最新、有效待审、最近撤回，每个应用最多 4 条。测试的 1 / 10 / 50 条历史分别只返回 1 / 2 / 2 条，并与使用完整历史构造的 DTO 逐字段比对。全草稿目录不生成活跃版本筛选或绑定，内存数据库验证最新、待审和撤回版本仍正确返回。 |
| P1-5 公告回执 | 对每条公告执行相关计数 | 对本页可见公告的回执按公告 ID 分组，再关联结果。总人数查询和公告查询仍为两次，正文完整，按置顶、创建时间和 ID 稳定排序。 |
| P1-5 邮件 | 列表和批次读取实体全部 29 列 | 摘要只取 24 列，跳过 HTML、纯文本、模板变量和两个锁字段。详情读取全部正文，批次计数口径保持一致。 |
| P1-6 考核准入 | 250 名活跃成员逐人执行 250 次插入 | 去重后每 100 人一块，执行 100、100、50 共 3 次。空名单和无活跃成员零写入，冲突忽略保留原注册时间。 |

## 初次 P1 交付的门禁记录

环境为 macOS、Node v24.14.1、Bun 1.3.14。先在旧读取上建立回归基线，再加入新行为断言并实施改动。最终门禁在 Node 24 下串行运行。

| 命令 | 实跑结果 |
| --- | --- |
| 服务端 `bun run typecheck`、`bun run build` | 均成功，退出码 0 |
| 服务端 `bun test specs/` | 182 通过、29 跳过、1 失败。唯一失败为基线已知的「DirectMail 明确拒绝建连时允许队列退避重试」，环境返回「DirectMail 请求未收到响应」，用例预期「DirectMail 建连失败」。 |
| 服务端按用例名排除上述一条后重跑 | 182 通过、23 跳过、0 失败。跳过数为 Bun 在名称过滤模式下的输出。 |
| 服务端单独运行四个 P1 专项文件 | 23 通过、0 失败 |
| 桌面端 `bun run typecheck`、`bun run test`、`bun run build` | 类型检查和构建成功。桌面端测试 451 通过、1 跳过、0 失败，macOS 跳过 Linux basic_text 用例。 |
| Electron `test/e2e/verify-ui-tokens.cjs` | 64 组通过 |
| `bun run test:e2e:panels`、`bun run test:e2e:card-conversion`、`bun run test:e2e:attendance-records` | 三项通过 |
| `git diff --check` | Orbit 和平台工作树均通过。组件库子仓工作树干净，平台主仓的 `packages/ui` 子模块指针已有差异，与开始时一致。 |

八个专项测试文件的用例数如下。服务端的 SQL 行数测试通过内存数据及查询构造器执行或断言，HTTP 测试使用本机 Nest 和测试仓储。本次没有连接外部 PostgreSQL 或线上服务。

| 文件 | 用例数 |
| --- | ---: |
| `server/specs/p1-assessment.spec.ts` | 4 |
| `server/specs/p1-overviews.spec.ts` | 10 |
| `server/specs/p1-queries.spec.ts` | 7 |
| `server/specs/p1-realtime.spec.ts` | 2 |
| `test/p1AppRealtime.test.tsx` | 1 |
| `test/p1Overview.test.ts` | 24 |
| `test/p1Panels.test.tsx` | 7 |
| `test/p1Realtime.test.ts` | 7 |

## 初次 P1 交付的改动文件

共 36 个文件（含本报告），均相对 `apps/lec-orbit/`。既有测试中的调整用于匹配新查询投影、CTE 和兼容读取路径，DirectMail 环境失败用例保持原逻辑。未提交、推送、发布或改动原主仓。

```text
server/src/common/overview.ts
server/src/modules/announcements/announcements.controller.ts
server/src/modules/announcements/announcements.service.ts
server/src/modules/mail/mail.service.ts
server/src/modules/miniapps/miniapps-engagement.service.ts
server/src/modules/miniapps/miniapps.controller.ts
server/src/modules/miniapps/miniapps.service.ts
server/src/modules/punch/punch-overview.controller.ts
server/src/modules/punch/punch-stats-assessment.service.ts
server/src/modules/punch/punch-team-ops.controller.ts
server/src/modules/punch/punch.module.ts
server/src/modules/realtime/realtime.hub.ts
src/app/App.tsx
src/pages/captain-admin/AttendanceAdminPanel.tsx
src/pages/captain-admin/LedgerAdminPanel.tsx
src/pages/hub/index.tsx
src/services/orbitServerApi.ts
src/services/overview.ts
src/services/punchApi.ts
src/services/queryCache.ts
src/stores/useOrbitStore.ts
server/specs/mail.spec.ts
server/specs/orm-refactor-behavior.spec.ts
server/specs/punch-ledger.spec.ts
server/specs/p1-assessment.spec.ts
server/specs/p1-overviews.spec.ts
server/specs/p1-queries.spec.ts
server/specs/p1-realtime.spec.ts
test/p1AppRealtime.test.tsx
test/p1Overview.test.ts
test/p1Panels.test.tsx
test/p1Realtime.test.ts
test/helpers/orbitQueries.ts
test/e2e/attendance-records-table/fixture.jsx
test/e2e/captain-admin-controls/fixture.jsx
docs/p1-api-verification.md
```
