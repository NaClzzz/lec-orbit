# Orbit v0.2.9 全量迁移 `@lec-space/ui` 与五大规范重构复盘文档

> **适用分支**：`release/v0.2.9`（基于 `v0.2.8` / `7eec128`，核心代码重构提交 `2030250`）  
> **目标组件库**：`@lec-space/ui@0.7.0`（彻底替代并卸载 `@lec-space/liquidglass@1.1.0`）  
> **参考规范**：`@lec-space/ui` 五大 Apple HIG / Liquid Glass 工程规范  
> **文档目的**：完整沉淀本次桌面端 UI 与交互全量重构的前因背景、迁移前深度审计、关键架构决策（ADR）、改造方案、M0 → M5 实施验收过程，以及后续维护红线。

---

## 1. 前因与重构动因

在 `v0.2.8` 之前，Orbit 渲染层一直基于旧版 `@lec-space/liquidglass@1.1.0` 与大量手工样式/自绘组件演进。随着功能扩展到 12 个主窗页面分支、10 个队长管理区、5 类 `BrowserWindow` 与 3 类原生 `WebContentsView`（LecDoc、成员博客、工坊小程序），原有 UI 架构积累了五个结构性痛点：

1. **视觉与材质失衡**：旧库 `Card` 底层直接挂载 `.lg-glass` 滤镜，导致公告流、表单卡、值日分组等多处出现“长正文套玻璃”甚至“外层 `Card` 叠内层 `Glass`”的玻璃堆叠问题；全仓存在 25 处分散 `backdrop-filter`、20 处 `< 11px`（8/9/10px）微字号热点与 42 处局部 `z-index` 竞态。
2. **私有样式强耦合**：全仓 6 个 CSS 文件中存在 53 处直接覆写旧库 `.lg-*` / `.lgX*` 私有类名的 hack（其中日程模块 [Schedule.module.css](../src/pages/schedule/Schedule.module.css) 独占 42 处，队长管理 [CaptainAdmin.module.css](../src/pages/captain-admin/CaptainAdmin.module.css) 占 5 处），样式升级极其脆弱。
3. **交互模式与无障碍缺口**：
   - Store 与 Preload 虽预埋了 `commandPaletteOpen` 与 `onCommandPaletteRequested`，但主窗一直未挂载应用内 `⌘K` 命令面板；
   - 公告编辑器插链接使用阻塞式 `window.prompt`，公告撤回行按钮无确认直接触发不可逆删除，工坊统计用 `Empty` 表示加载中并在无日序列时直接隐藏整块图表；
   - 悬浮球存在 2s 无限 CSS pulse 与 0% 进度强行画 6% 假弧度的问题；邮件编辑器大量图标按钮仅靠 `title` 缺少 `aria-label` 与 Tooltip。
4. **数据可视化碎片化**：工坊 14 天趋势靠手绘 SVG、35 天热度靠手绘 DOM 色格，账本收支靠原生 `<progress>`，成长记录缺少周考核可视化趋势，普遍缺乏尾缘 Y 轴、双通道色盲编码、键盘逐项读数与等价数据表。
5. **统一组件库升级契机**：`@lec-space/ui@0.7.0` 已正式发布至 npm，提供双层材质架构（共享单 WebGL2 上下文的 `@lec-space/ui/glass` + 零 WebGL 内容原语 `@lec-space/ui/primitives` + 12 种零 WebGL2 HIG 图表 `@lec-space/ui/charts` + `@lec-space/ui/form` + `@lec-space/ui/icons`），完整覆盖 Apple HIG 五大规范。

因此，在 `release/v0.2.9` 启动**全量迁移**：所有能平迁的组件一律迁至 `@lec-space/ui`，无法直接平迁的复杂业务视图（排程器、热力日历、首页网格、Tiptap 邮件画布）在遵循五大规范的前提下以 `@lec-space/ui` 原语重新组合，最终 100% 卸载 `@lec-space/liquidglass`。

---

## 2. 迁移前现状审计与五大规范差距分析

重构前对 `src/` 全部 140 个文件（73 TSX / 37 TS / 30 CSS）及 `electron/` 壳层进行了全量静态审计，清点出 59 个文件中共计 **52 个旧库符号**，并识别出 6 个决定重构能否成功的高风险架构点：

| 规范维度 / 风险点 | 迁移前 Orbit 现状 | 核心冲突与改造要求 |
| --- | --- | --- |
| **① 视觉与基础（HIG Foundations）** | 主窗最小 960×640，侧栏 160–280px / 82px，右侧小程序伴随栏 320–640px；多处 8/9/10px 字号、硬编码色值、无统一降低透明度/增强对比度降级。 | 保留 Electron 平台标题栏与外层几何，内部全面切换 `--lg-*` 令牌、8px/4px 栅格、同心圆角、全量 `tabular-nums` 与 64 组浅/深色 × 无障碍媒体偏好验证。 |
| **② 液态玻璃（Adopting Liquid Glass）** | 旧 `Card` 自带玻璃，`DutyScheduleCard` 存在 `Card → Glass` 叠层；博客工具栏未分组胶囊；首页狂热态另起 `THREE.WebGLRenderer`。 | 落实“绝不万物皆玻璃”：正文/卡片流/表单/表格/弹窗一律改 `plain-card` / `primitives` 实面；仅悬浮功能工具栏等克制使用 `glass`；狂热火焰激活时禁止双 WebGL2 并存。 |
| **③ 交互模式（HIG Patterns）** | 命令面板未挂载；`window.prompt` 插链接；公告直删无确认；首页小组件编辑无撤销；浮层遮挡链存在轻浮层盲区。 | 挂载全局 `OrbitCommandPalette` 并打通原生子视图快捷键转发与焦点归还；接入 `useUndo` + Toast 撤销、`OrbitAlertDialog` 不可逆确认、源锚定 `OrbitPopover` 链接校验。 |
| **④ 动画与物理（Fluid Motion）** | 悬浮球签入点 2s 无限 pulse；部分过渡用定长 CSS；原生拖拽与 `setBounds` 需防每帧抖动。 | 清除装饰性无限动画，保留首页网格/侧栏/悬浮球 1:1 跟手拖拽与完整取消清理；统一响应 `prefers-reduced-motion: reduce`。 |
| **⑤ 数据图表化（HIG Charting Data & Charts）** | 工坊手绘 SVG/DOM、账本原生 `<progress>`、成长无周趋势图、悬浮球 0% 假 6% 弧度、缺测/零值/失败三态混杂。 | 接入 `@lec-space/ui/charts`（`LineChart`、`HeatMap`、`ComposedChart`）与单值原语（`Statistic`、`Progress`、`Rating`、`Steps`），补齐零基线、尾缘轴、键盘读数、等价数据表与三态分离。 |
| **⑥ Electron 工程边界与双库冲突** | ① 两代组件库存在 10 个基础令牌 + 1 个 Avatar 令牌重名，其中旧库未分层 `--lg-muted`（次要文字色）会覆盖新库 `@layer lg.base` 的 `--lg-muted`（L1 背景面）；② 目标库仅 6 类模态组件自动调用 `useOverlayRegistration`，`CommandPalette` 及所有轻浮层（`Popover`/`DropdownMenu`/`ContextMenu` 等）均不触发，容易被 Electron 原生 `WebContentsView` 硬遮挡。 | 过渡期用 Vite 插件隔离旧库重名令牌至 `--orbit-legacy-*`；建立多源原生视图遮挡合并器 + 薄封装 `avoidNativeView` 协议；在 M5 彻底卸载旧库后移除过渡插件。 |

---

## 3. 关键架构决策记录（ADR）

| 编号 | 决策主题 | 最终选型 | 决策理由与权衡 |
| --- | --- | --- | --- |
| **D1** | 组件库接入方式 | 直接安装 npm 正式包 `@lec-space/ui@0.7.0`（置于 `devDependencies`，与渲染层打包方式一致） | 消费发布包 `dist/styles.css` 产物，零 Sass 依赖，锁定版本且与 `electron-vite` 构建链完全解耦。 |
| **D2** | Electron 主壳与原生视图遮挡协议 | **保留 Orbit 自定义外层 Grid 与平台标题栏几何**，内部接入 `@lec-space/ui`；建立 `OrbitUIProvider` + 四源遮挡合并器 | 避免通用 `AppShell` 与 macOS `hiddenInset` 红绿灯 `(16,14)`、Windows 36px 三键、拖拽区及 `WebContentsView` 边界同步产生摩擦；`useOrbitStore` 将 `uiProviderOverlayCount`、`activeOverlayCount`、`loginModalOpen`、`commandPaletteOpen` 合并为单一布尔态下发 `doc.setOverlayVisible`，并加异步失败重试保护。 |
| **D3** | 狂热火焰与悬浮球渲染策略 | **方案 A**：保留 `GlyphEmber` 狂热火焰，狂热激活时首页焦点区自动降级为纯实面（避免与液态玻璃并存双 WebGL2 上下文）；悬浮球保持原生透明 + 纯 CSS 语义令牌 | 既保留工作室特色狂热视觉，又规避 Electron 单页双 WebGL2 上下文与透明小窗无法通过 DOM 快照采集桌面壁纸的技术限制。 |
| **D4** | 过渡期双库隔离与排程器迁移时机 | M0–M4 用 Vite `pre` 插件重写旧库与遗留宿主 CSS 的 11 个冲突 `--lg-*` 为 `--orbit-legacy-*`，M4 集中攻克组合式 `OrbitScheduleCalendar`，M5 彻底卸载旧库并删插件 | 保证 M0→M4 每个里程碑都能独立编译、跑测试且浅/深色零串色，同时先把底座、壳层与高频页稳住，再集中拔除最大旧库依赖（排程器与 42 处 `.lg-*` 覆盖）。 |

---

## 4. 核心改造全景

### 4.1 宿主底座与薄适配层（`src/components/ui/`）
- **[OrbitUIProvider.tsx](../src/components/ui/OrbitUIProvider.tsx)**：四类渲染窗口共用，配置 `locale="zh-CN"`、`syncDocumentTheme={false}`（避免与 Orbit 既有 `data-theme` / `nativeTheme` / Doc 主题桥双写冲突）；仅主工作台开启 `syncNativeOverlay` 绑定 `onOverlayChange -> setUiProviderOverlayCount`，卸载时自动归零。
- **[orbitToast.ts](../src/services/orbitToast.ts)**：全面迁至 `@lec-space/ui/toast`，保留 3 秒同内容去重与自动过期清理、旧 `tone`（含 `danger -> error`）及 `duration: 0 -> Infinity` 兼容，新增 `deduplicate?: boolean`（确保可撤销布局编辑携带不同快照的 Toast 不被相同文案吞掉）；通过 `--orbit-toast-top` / `--orbit-toast-right` 联动 36px 非 macOS 标题栏与伴随栏宽度避让，消除 `.lg-toast-viewport` hack。
- **薄适配封装**：
  - [OrbitModalDialog.tsx](../src/components/ui/OrbitModalDialog.tsx) / [OrbitAlertDialog.tsx](../src/components/ui/OrbitAlertDialog.tsx)：基于 `@lec-space/ui/dialog` / `alert`，自动由 `UIProvider` 登记遮挡并在退场动画结束（`onOpenChangeComplete`）后释放，**严禁重复调用 `useOrbitOverlay`**。
  - [OrbitOverlayLayer.tsx](../src/components/ui/OrbitOverlayLayer.tsx)（`OrbitPopover`、`OrbitDropdownMenu`、`OrbitContextMenu`）：提供 `avoidNativeView?: boolean`，打开时自动调用 [useOrbitOverlay.ts](../src/components/ui/useOrbitOverlay.ts)，补齐轻浮层可能被原生 `WebContentsView` 遮挡的盲区。
  - [OrbitSearchField.tsx](../src/components/ui/OrbitSearchField.tsx) & [OrbitColorSwatchPicker.tsx](../src/components/ui/OrbitColorSwatchPicker.tsx)：统一内容区搜索（支持 `Esc` 清空与外部 `ref` 聚焦）与预设色板选择。

### 4.2 全局命令面板与原生子视图焦点协议
- **[OrbitCommandPalette.tsx](../src/components/OrbitCommandPalette.tsx)** + **[orbitCommands.ts](../src/components/orbitCommands.ts)**：接入 `@lec-space/ui/command-palette`，按登录态与队长角色动态聚合页面导航、最近访问文档（`docRecents`）与快捷动作（主题/侧栏/设置/登录），受控接入 `commandPaletteOpen` 自动联动原生视图避让。
- **[electron/windows/commandPalette.ts](../electron/windows/commandPalette.ts)**：在主进程监听 `web-contents-created` → `before-input-event`，当主窗内可见原生子视图（LecDoc / 博客 / 小程序）获焦时拦截 `⌘K` / `Ctrl+K` 聚焦主窗并拉起面板，且在所有遮挡解除且原视图仍可见时自动归还焦点。

### 4.3 四类非直接平迁复杂组件的组合重构
1. **日程排程器 → [OrbitScheduleCalendar.tsx](../src/pages/schedule/OrbitScheduleCalendar.tsx)**：
   - 以 `@lec-space/ui/scroll-area`、`SegmentedControl`、`Button`、`OrbitPopover(avoidNativeView)` 搭配 Orbit 既有 [overlapLayout.ts](../src/shared/overlapLayout.ts)、[freeBusy.ts](../src/shared/freeBusy.ts)、[calendar.ts](../src/shared/calendar.ts)、[schedule.ts](../src/shared/schedule.ts) 重组，完整支持日/周/月三视图、周一起始/周日起始、跨午夜切片、重叠分列、全天区、月视图溢出展开、roving tabindex 方向键导航与槽位点击创建，**彻底清零 `Schedule.module.css` 中 42 处 `.lg-*` 私有覆盖**。
   - 右侧迷你月历换 `@lec-space/ui/calendar`（含事件圆点标记），删除操作经 [useScheduleConfirmation.tsx](../src/pages/schedule/useScheduleConfirmation.tsx) 统一走 `OrbitAlertDialog`。
2. **成长记录热力与周趋势 → [GrowthCalendar.tsx](../src/pages/punch-growth/GrowthCalendar.tsx) + [growthData.ts](../src/pages/punch-growth/growthData.ts)**：
   - 以 `@lec-space/ui/calendar` 的 `renderDay` + `aria-describedby` 实现按日专注热力选日、键盘方向键切日与重复激活当日重开明细；搭配零 WebGL2 的 `LineChart` 展示 12 周实际/目标双序列趋势与等价数据表；详情侧栏在窄视口自动切为 `@lec-space/ui/drawer`。
3. **首页小组件与狂热态 → [punch-today](../src/pages/punch-today/index.tsx)**：
   - 10 类卡片全面实面化（`plain-card` + `Statistic`/`Progress`/`Avatar`/`Tag`/`Badge`/`SegmentedControl`/`Switch`），保留 localStorage 布局兼容与 1:1 拖拽引擎；抽屉迁至 `Drawer`，增删/预设/重置布局接入 `useUndo` + 可撤销 Toast；成员筛选换 `OrbitPopover(avoidNativeView)`；落实狂热态单 WebGL2 策略。
4. **邮件富文本编辑器 → [captain-admin/Mail*](../src/pages/captain-admin/MailRichEditor.tsx)**：
   - 保留 Tiptap 3 文档内核与变量扩展，外壳全面迁至 `@lec-space/ui`，为全部纯图标格式按钮补齐 `aria-label` 与 `Tooltip`，色板接入 `ColorPicker` / `OrbitColorSwatchPicker`。

### 4.4 数据可视化与业务交互规范升级
- **工坊游玩统计（[MiniAppEngagementDialog.tsx](../src/pages/hub/MiniAppEngagementDialog.tsx) + [engagementData.ts](../src/pages/hub/engagementData.ts)）**：14 天双折线（`LineChart`，圆/方符号 + 虚线双通道 + 尾缘 Y 轴）+ 35 天日历周矩阵热力（`HeatMap`，区分 0 值与缺测 + 固定 0~5+ 色阶）+ `Rating` + `Statistic` + `Skeleton`/错误重试/空态三态分离；启动流程换 `Steps` + 支持未知总量的 `Progress`。
- **财务账本趋势（[LedgerAdminPanel.tsx](../src/pages/captain-admin/LedgerAdminPanel.tsx)）**：移除原生 `<progress>`，接入 SVG `ComposedChart`（收入/支出分组柱 + 净额折线含零线与负值空间，分→元统一格式化，支持键盘读数与完整等价数据表）。
- **通知中心（[inbox/index.tsx](../src/pages/inbox/index.tsx) + [announcementLink.ts](../src/pages/inbox/announcementLink.ts)）**：公告流实面化；移除 `window.prompt`，改为保留选区的源锚定 `OrbitPopover` + HTTP(S) URL 校验；撤回公告补齐 `OrbitAlertDialog` 确认。
- **悬浮球（[floating-ball/index.tsx](../src/pages/floating-ball/index.tsx) + [progress.ts](../src/pages/floating-ball/progress.ts)）**：移除 0% 强画 6% 假弧度与 2s 无限 pulse，保留原生 DIP 边界与跨 DPI 拖动控制器。
- **登录与授权（[login/index.tsx](../src/pages/login/index.tsx)、[approve/index.tsx](../src/pages/approve/index.tsx)）**：接入 `PasswordInput`、6 位 `OTPInput`（与备用码切换隔离不裁剪字符）、`CopyButton` 与标准 `Checkbox`/`Callout`。
- **设置与值日（[settings/](../src/pages/settings/index.tsx)）**：移除 `DutyScheduleCard` 嵌套玻璃，修复 `WifiFingerprintCard` 在 261px / 226px 窄栏三档缩放下的阈值控件溢出。

---

## 5. 分阶段实施与验收记录（M0 → M5）

整个迁移按 6 个顺序里程碑推进，每一阶段均经过独立代码审查、规范核对与串行自动化门禁复跑：

| 里程碑 | 范围 | 关键核查与单测演进 | 状态 |
| --- | --- | --- | --- |
| **M0** | 安装 `@lec-space/ui@0.7.0`、双库令牌隔离插件、`OrbitUIProvider`、多源遮挡合并器、`orbitToast` 与薄适配层 | 10+1 重名令牌四窗浅深色 100% 匹配；单测 **327 pass** | 已通过 |
| **M1** | 主壳层、`OrbitCommandPalette` + 原生子视图快捷键转发、`doc-workspace`、`blog-hub`、`product-nav`、`login`、`approve`、`MemberMention`、`UpdateChangelogDialog` | M1 旧库导入清零（仅余 `App.tsx` 过渡 `ConfigProvider`）；`remember-device` E2E 补齐 6 位 TOTP 与备用码切换；单测 **330 pass** | 已通过 |
| **M2** | `punch-today`、`punch-growth`、`floating-ball`；移出 `PunchToday.module.css` 过渡清单 | 落实方案 A 单 WebGL2、首页 `useUndo` + `deduplicate: false` Toast、成长热力日历与 12 周趋势图、悬浮球去假弧度与去无限脉冲；单测 **334 pass** | 已通过 |
| **M3** | `hub`（含三容器壳层、启动弹窗、后台托盘、图表标杆）与 `inbox` | 工坊 `LineChart` + `HeatMap` + `Rating` + `Steps` 落地，通知中心去 `window.prompt` 并补公告撤回确认；单测 **339 pass** | 已通过 |
| **M4** | 组合式 `OrbitScheduleCalendar`、`schedule` 全套弹窗/右栏/忙闲、`punch-cards`、`punch-studio` 与 4 个共享弹窗 | 彻底替代旧 `ScheduleCalendar` 并清空 42 处 `.lg-*` 覆盖；`card-conversion` 与新增排程器/钱包 E2E 通过；单测 **343 pass** | 已通过 |
| **M5** | `captain-admin` 全部 10 区、`settings`；删除 `OrbitDialog.tsx`、`ConfigProvider`、旧样式入口、Vite 隔离插件并卸载 `@lec-space/liquidglass` | 全仓零残留审计通过；修平 `WifiFingerprintCard` 窄栏溢出使 `responsive-panels` 转绿；全部 6 项 E2E 与 64 组无障碍校验通过；单测 **343 pass** | 已通过 |

> 最终合并改动规模（提交 `2030250`）：**159 个文件变更，`+8447 / -8584` 行**（在新增组合排程器、命令面板、多类图表与专项 E2E 回归的同时，代码净减少 137 行；卸载旧库后生产构建主 CSS 从 `661.62 kB` 降至 `489.01 kB`）。

---

## 6. 终极验收证据汇总（Node `v24.14.1` 串行复跑）

- **零残留审计**：
  - `src/`、`electron/`、`test/`、`package.json`、`bun.lock`、`electron.vite.config.ts` 中 `@lec-space/liquidglass` 代码导入、样式与依赖记录均为 **0**（仅 `src/shared/products.ts` 保留面向用户的外部产品导航文字）。
  - 全仓 `src/` 下 `.lg-` 私有样式覆盖为 **0**；`src/components/OrbitDialog.tsx` 与 `window.prompt` 均已清除。
- **静态检查与构建**：
  - `bun run typecheck`：0 错误通过。
  - `bun run build`：main、3 个 preload 与 renderer 全部构建成功，React 单例无重复。
- **自动化测试（全绿）**：
  - `bun run test`（`bun test --isolate test/`）：**343 pass / 1 skip（Linux 专属）/ 0 fail**（54 个测试文件）。
  - `bun run test:e2e:invites`：**PASS**
  - `bun run test:e2e:panels`：**PASS**（窄栏缩放、包含关系、平台偏移、模态焦点全通过）
  - `bun run test:e2e:card-conversion`：**PASS**
  - `bun run test:e2e:attendance-records`：**PASS**（紧凑行高、单行时间/操作与 ≥44px 触控热区）
  - `node test/e2e/run-renderer-test.mjs remember-device`：**PASS**
  - `./node_modules/.bin/electron test/e2e/verify-ui-tokens.cjs`：**PASS**（主工作台 / 悬浮球 / 小程序独立窗 / SSO 授权窗 × 浅/深色 × `prefers-reduced-motion` / `prefers-reduced-transparency` / `prefers-contrast` 共 **64 组组合** + 0/320/400/640px 伴随栏 Toast 避让全通过）。

---

## 7. 后续维护红线与真机回归清单

### 7.1 后续开发必须遵守的 6 条红线
1. **按扁平子路径区分材质**：内容区按钮/卡片/选择框一律从 `@lec-space/ui/plain-*` 导入；仅悬浮导航壳层与悬浮工具栏使用 `@lec-space/ui/glass`，严禁玻璃叠玻璃，同屏 `tinted` 主按钮 ≤ 3 个。
2. **原生视图遮挡分工明确**：模态弹窗/抽屉/确认窗使用 `OrbitModalDialog` / `OrbitAlertDialog` / `Drawer`（由 `UIProvider` 自动登记，**禁止再调 `useOrbitOverlay`**）；凡可能压到 LecDoc / 博客 / 小程序 `WebContentsView` 的轻浮层一律使用 `OrbitPopover` / `OrbitDropdownMenu` / `OrbitContextMenu` 并开启 `avoidNativeView`。
3. **禁止覆写组件库私有类名**：改色、间距、圆角一律通过组件 Props 或 `--lg-*` 语义令牌完成，不得重新引入私有类名 hack。
4. **图表三态与无障碍完整**：新增数据图必须走零 WebGL2 的 `@lec-space/ui/charts`，区分「加载中（`Skeleton`）」「获取失败（`Callout` + 重试）」「无数据 / 全零」，提供单位、零基线与等价数据表。
5. **可逆与不可逆操作分离**：可逆的本地布局/配置优先即时生效 + `useUndo` + `notifyToast({ deduplicate: false, action: { label: '撤销', ... } })`；不可逆业务操作必须走 `OrbitAlertDialog` 明确后果。
6. **单 WebGL2 纪律**：不得在狂热火焰画布或透明悬浮球小窗中叠加 WebGL2 玻璃组件。

### 7.2 发版前真机体验检查表（无头测试不可替代项）
- [ ] macOS 与 Windows 实机标题栏、拖拽区、960px 最小窗及 125%/150% DPI 缩放；
- [ ] 悬浮球跨屏拖动、快速签到/2.8 秒二次签退及系统托盘同步；
- [ ] 普通首页 vs 狂热火焰激活首页静置与最小化后的实机 GPU / 帧率表现；
- [ ] 真实登录态下 LecDoc、成员博客、工坊小程序三容器（工作区 / 伴随栏 / 独立窗）切换与嵌套弹层遮挡恢复手感；
- [ ] macOS VoiceOver / Windows 讲述人真实读屏体验、Touch ID 授权、Wi-Fi 硬件扫描与签名安装包验证。
