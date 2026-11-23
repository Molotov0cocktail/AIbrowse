# AIbrowse 第一阶段 详细设计（定稿）

> ✅ 状态：**定稿**（2026-08-13，任务 T1）。本文件是浏览器核心的**唯一契约源**，
> 取代此前草案；实现任务：T2（§2–§7 除 PageReader）、T3（§3 UI 侧接入）、T4（§8 PageReader/采集）。
> T2/T4 实现后，所有签名必须用 `grep -n "^export"` 与实际代码核对回填到 AGENTS.md §5。
> 需求源：First_stage.md §五/§七/§八/§九/§十；决议记录见本文 §12。

## 1. 文件布局（基线实际状态 + T2/T4 新增）

```
src/
├── main/
│   ├── index.ts                 # 入口（基线已有）：窗口创建、IPC 装配（T2/T3 扩展）
│   ├── logger.ts                # 日志（基线已有）
│   └── browser/                 # （T2 新增，除标注外）
│       ├── browser-controller.ts  # 浏览器能力统一入口 + 错误兜底 + dispose
│       ├── tab-manager.ts         # WebContentsView 创建/销毁/bounds/事件→TabInfo
│       ├── tab-state.ts           # 纯逻辑（零 Electron 依赖）：状态迁移 + 激活选择
│       ├── session-manager.ts     # persist:aibrowse 分区（多 Profile 预留）
│       ├── page-reader.ts         # （T4）快照编排：注入 + 降级阶梯
│       ├── snapshot-script.ts     # （T4）注入脚本源（自安装 IIFE 字符串，保持 TS 检查）
│       └── snapshot-normalize.ts  # （T4）脚本输出校验纯函数（页面视为敌手）
├── preload/index.ts             # bridge 扩展（T3）：tabs/nav/page/ui 白名单方法
├── renderer/                    # React UI（T3/T4）：顶部工具栏/标签栏/地址栏/调试面板
└── shared/
    ├── types/
    │   ├── app.ts               # 基线已有：AppInfo / AibrowseBridge（T3 扩展 bridge）
    │   ├── browser.ts           # （T2 新增）TabInfo/TabState/TabsState/PageSnapshot/meta
    │   └── ipc.ts               # （T2 新增）IPC channel 常量 + payload 类型
    └── url.ts / url.test.ts     # 基线已有：地址栏输入判断（15 用例）
```

分层方向不变（不可反向或跳跃）：`UI → BrowserController → TabManager / PageReader / SessionManager → Electron APIs`。

## 2. 接口契约（定稿）

### 2.1 BrowserController（浏览器能力统一入口）

```ts
// src/main/browser/browser-controller.ts
export interface BrowserController {
  createTab(url?: string): Promise<TabInfo>;
  closeTab(tabId: string): Promise<boolean>;
  activateTab(tabId: string): Promise<boolean>;
  navigate(tabId: string, url: string): Promise<boolean>;
  goBack(tabId: string): Promise<boolean>;
  goForward(tabId: string): Promise<boolean>;
  reload(tabId: string): Promise<boolean>;
  getTabs(): Promise<TabInfo[]>;
  getActiveTab(): Promise<TabInfo | null>;
  getPageSnapshot(tabId: string): Promise<PageSnapshot | null>;
  dispose(): void; // 窗口关闭前全量清理（销毁全部 view 与监听器，不触发「最后 Tab 自动新建」）
}
```

定稿语义（与草案的差异见 §12 变更记录）：

- **失败语义可观测**：动作类方法返回 `boolean`（成功 `true`；tabId 不存在 / 无法执行 → `false`，
  不抛异常——越界安全返回）。未来 AI Tool Layer 可直接据此判断动作是否生效。
- `navigate` 的 `url` 必须是**已规范化** URL（main 侧 IPC handler 统一调用 `shared/url`，
  见 §9）；controller 对空串/明显非法输入仍做防御性 `false` 返回。
- `createTab` 不因 URL 无效而失败：无参数或空字符串时创建 URL 为 `about:blank` 的真实
  `WebContentsView`（空字符串另记 warn），但延迟首次 `loadURL('about:blank')`；显式传入
  `about:blank` 或其他合法 URL 仍立即真实加载。仅未预期内部异常才 reject（明确豁免，由 IPC 层兜底记录）。
- `getPageSnapshot` 返回 `null`：tab 不存在、页面已销毁，或默认空白页在尚无任何真实主框架提交时
  物化失败（降级阶梯 L3，§4）；不得在 generation 0 上伪造 DOM/readyState。
- `dispose()`：应用退出路径统一调用；实现须保证重复调用幂等（防重复清理）。

### 2.2 PageSnapshot（结构化快照，First_stage.md §七 + meta 定稿）

```ts
// src/shared/types/browser.ts
export type SnapshotDegradation = 'none' | 'partial' | 'main-process-only';

export interface SnapshotMeta {
  capturedAt: number; // 主进程侧盖章（epoch ms），不信任页面时钟
  readyState: 'loading' | 'interactive' | 'complete' | 'unknown';
  degraded: SnapshotDegradation; // 降级阶梯：L0 none / L1 partial / L2 main-process-only
  warnings: string[]; // 中文警告（iframe 跳过、截断、部分采集失败等）
}

export interface PageSnapshot {
  url: string;
  title: string;
  viewport?: { scrollX: number; scrollY: number; width: number; height: number };
  selection?: string;
  visibleText?: string;
  headings: Array<{ level: number; text: string }>;
  links: Array<{ id: string; text: string; href: string }>;
  buttons: Array<{ id: string; text: string }>;
  inputs?: Array<{ id: string; type: string; placeholder?: string; value?: string }>;
  tables?: Array<{ headers: string[]; rows: string[][] }>;
  meta: SnapshotMeta; // 必填：调试面板与未来 Tool Layer 都依赖 degraded/warnings
}
```

- 不返回完整 DOM；过滤 script/style/noscript/隐藏元素（§8）。
- `elementId` 在一次快照生命周期内对应真实 DOM 元素（Q1 决议，§8.4）。
- `meta` 为定稿新增必填字段（草案无此字段）：错误/降级信息结构化而非散落空集合，
  调试面板能区分「页面确实没有链接」与「采集失败所以没有链接」。

### 2.3 TabInfo / TabsState（定稿）

```ts
// src/shared/types/browser.ts
export type TabState = 'idle' | 'loading' | 'ready' | 'error';

export interface TabInfo {
  id: string; // crypto.randomUUID()，程序内唯一；与 webContents.id 解耦（避免 id 复用）
  title: string; // 页面标题；空串时 UI 显示兜底「新标签页」
  url: string;
  active: boolean;
  state: TabState;
}

export interface TabsState {
  tabs: TabInfo[];
  activeTabId: string | null;
}
```

- 草案的 `isLoading` 由 `state === 'loading'` 派生，不再单独存（单一事实源）。
- `destroyed` 不是 TabInfo 状态：关闭即从列表移除并销毁 view（§5）。
- 无参数/空字符串创建的默认空白 view 初始化为 `ready`，表示它已经挂载、可见、可聚焦并可立即
  `navigate`，不表示已有可采集 DOM，也不伪造 `did-finish-load`。首次 snapshot/reload/scroll 会先
  物化真实 `about:blank` 文档；`PageSnapshot.meta.readyState` 只取实际页面返回值。

### 2.4 SessionManager（Q3 决议）

```ts
// src/main/browser/session-manager.ts
export interface SessionManager {
  // 本阶段仅 'main'；未来多 Profile（Personal/School/Work）时按 profile 名映射 persist: 分区
  getSession(profile?: string): Session;
}
```

- 分区常量 `PERSIST_PARTITION = 'persist:aibrowse'`；所有 Tab view 的
  `webPreferences.partition` 使用该常量；实现内部用 `session.fromPartition(...)` 懒加载单例。
- 本阶段不实现多 Profile、不做 Cookie 管理 UI；持久化由 persist: 分区默认行为保证。

### 2.5 PageReader（T4 实现，编排职责）

```ts
// src/main/browser/page-reader.ts
export class PageReader {
  // Main-process-only result; the controller checks navigation before accepting a binding.
  snapshot(webContents: WebContents, documentId: number): Promise<CollectedPageSnapshot>;
  acceptSnapshot(webContents: WebContents, collected: CollectedPageSnapshot): void;
}
interface CollectedPageSnapshot {
  snapshot: PageSnapshot;
  token: string | null; // Never included in the public PageSnapshot or renderer bridge.
}
```

### 2.6 纯逻辑模块（零 Electron 依赖，可单测）

```ts
// src/main/browser/tab-state.ts —— 状态机纯函数（§5；T2 实现 + 测试）
export type TabStateEvent =
  | { type: 'start-loading'; isMainFrame: boolean }
  | { type: 'finish-load'; isMainFrame: boolean }
  | { type: 'fail-load'; isMainFrame: boolean; errorCode: number };

export function transition(state: TabState, e: TabStateEvent): TabState;
export function selectNextActive(
  tabs: readonly TabInfo[],
  activeTabId: string | null,
  closedTabId: string,
): string | null;

// src/main/browser/snapshot-normalize.ts —— 输出校验纯函数（§8.6；T4 实现 + 测试）
export function normalizeSnapshot(
  raw: unknown,
  fallback: { url: string; title: string },
): PageSnapshot;
```

## 3. IPC 与 preload bridge 最小权限清单（定稿）

### 3.1 Channel 常量与 payload（shared 单一事实源）

```ts
// src/shared/types/ipc.ts —— 通道名常量 + payload 类型（renderer/main 共用）
export const IPC = {
  // renderer → main（invoke）
  TabsList: 'tabs:list',
  TabsCreate: 'tabs:create', // payload: { url?: string }（原始地址栏输入，main 侧规范化）
  TabsClose: 'tabs:close', // payload: { tabId }
  TabsActivate: 'tabs:activate', // payload: { tabId }
  NavNavigate: 'nav:navigate', // payload: { tabId, input }（原始输入）
  NavBack: 'nav:back',
  NavForward: 'nav:forward',
  NavReload: 'nav:reload',
  PageSnapshot: 'page:snapshot', // payload: { tabId }
  AppGetInfo: 'app:get-info', // 基线已有
  // renderer → main（send，单向无回执）
  UiContentBounds: 'ui:content-bounds', // payload: { x, y, width, height }（§6）
  AppRendererReady: 'app:renderer-ready', // 基线已有
  // main → renderer（事件推送）
  TabsUpdated: 'tabs:updated', // payload: TabsState（全量）
} as const;

export interface ContentBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
```

### 3.2 UI bridge（window.aibrowse，白名单扩展自基线）

```ts
// src/shared/types/app.ts（AibrowseBridge 扩展）+ src/preload/index.ts 实现
export interface AibrowseBridge {
  getAppInfo(): Promise<AppInfo>; // 基线已有
  notifyRendererReady(): void; // 基线已有
  tabs: {
    list(): Promise<TabInfo[]>;
    create(url?: string): Promise<TabInfo | null>;
    close(tabId: string): Promise<boolean>;
    activate(tabId: string): Promise<boolean>;
    onUpdated(listener: (state: TabsState) => void): () => void; // 返回退订函数
  };
  nav: {
    navigate(tabId: string, input: string): Promise<boolean>;
    back(tabId: string): Promise<boolean>;
    forward(tabId: string): Promise<boolean>;
    reload(tabId: string): Promise<boolean>;
  };
  page: {
    snapshot(tabId: string): Promise<PageSnapshot | null>;
  };
  ui: {
    reportContentBounds(bounds: ContentBounds): void;
  };
}
```

最小权限定稿：

- **远程网页无应用 bridge**：Tab保持 `nodeIntegration=false`、`contextIsolation=true`、`sandbox=true`。
  普通用户Tab仅允许固定资格脚本隔离preload（见`doc/design/qualified-scripts-idm.md`），任务Tab无preload；
  网页不能指定preload。PageReader采集走固定world1001隔离注入（§8），与应用bridge无关。
- `tabs:updated` **全量推送**（整个 `TabsState`）而非增量事件：渲染层幂等更新，
  避免增量事件乱序/丢失导致 UI 与主进程状态漂移。
- `onUpdated` 返回退订函数；preload 内部对同一通道只注册一次 ipcRenderer 监听、
  由 JS 侧管理 listener 列表（防重复注册；渲染层卸载时退订）。
- **sender 校验**：main 侧每个 IPC handler 校验 `event.sender` 为主窗口 webContents 且为主帧，
  否则拒绝并 warn（纵深防御：UI 是唯一合法调用方）。
- 原始 `ipcRenderer` 永远不暴露给 renderer（基线约定保持）。

## 4. 错误处理契约与快照降级阶梯（Q4 决议）

统一原则（AGENTS.md §3「越界安全返回」）：**参数/状态问题一律安全返回，不抛异常**；
只有未预期内部异常走「IPC 兜底 catch + error 日志 + 失败语义返回」，进程不崩。

| 类别                                                | 契约行为                                              | 日志                     |
| --------------------------------------------------- | ----------------------------------------------------- | ------------------------ |
| 参数无效（未知 tabId、空规范化 URL、非法 bounds）   | `false` / `null` / 忽略；不抛异常                     | warn（含方法名 + tabId） |
| 页面销毁/导航竞态（关闭后调用、快照时正在导航）     | `false` / `null` / 尽力快照                           | info / warn              |
| 采集受限（跨域 iframe、页面未加载完、渲染进程崩溃） | 降级快照（L1/L2，meta.degraded + warnings）           | warn + 分类计数          |
| 未预期异常                                          | IPC 层兜底 catch → error 日志（含堆栈）→ 返回失败语义 | error                    |

### 快照降级阶梯（`getPageSnapshot` 返回 `PageSnapshot | null`）

| 级别 | 触发条件                                                                           | 返回内容                                                         | meta.degraded         |
| ---- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------- |
| L0   | 脚本执行成功且 `readyState === 'complete'`                                         | 完整快照                                                         | `'none'`              |
| L1   | 脚本成功但页面仍在加载 / 存在被跳过的 iframe                                       | 完整快照 + warnings                                              | `'partial'`           |
| L2   | `executeJavaScript` 失败（页面冻结/崩溃/上下文失效）                               | 仅主进程侧 url/title + 空集合 + warnings（明确写出采集失败原因） | `'main-process-only'` |
| L3   | tab 不存在 / webContents 已销毁 / 渲染进程已退出 / generation 0 的默认空白物化失败 | `null`                                                           | （无快照）            |

- `render-process-gone` 发生后：该 Tab 立即降级为 L2 语义（TabInfo.state → error，
  快照走 L2/L3 路径），并记 error 日志。
- 调试面板对 L1/L2 快照必须展示 warnings（用户能看出「少了内容是因为采集受限」）。

## 5. Tab 状态机与关闭策略（定稿）

```
createTab(无 URL/空字符串) ──► ready（真实 view、未加载 DOM）
  ├─navigate(url)───────────────────────────────► loading ──► ready
  └─首次 snapshot/reload/scroll ──loadURL(about:blank)──► loading ──► ready
createTab(显式 URL，含 about:blank) ──────────────► loading ──► ready
ready ──reload/navigate──► loading        loading ──fail-load(主框架)──► error
error ──reload/navigate──► loading        任意状态 ──closeTab──► 从列表移除 + view 销毁
```

纯函数 `transition(state, e)`（§2.6）语义：

- `!isMainFrame` 的事件一律返回原状态（子框架加载不影响 Tab 状态）。
- `start-loading` → `'loading'`；`finish-load` → `'ready'`。
- `fail-load`：`errorCode === -3`（`ERR_ABORTED`，被新导航取代）→ 原状态（忽略）；
  其余主框架失败 → `'error'`。
- 事件→状态迁移仅上述三条；`TabInfo.title` 由 `page-title-updated` 更新、
  `TabInfo.url` 由主框架 `did-navigate` / `did-navigate-in-page` 更新；任一变化 → 推送 `tabs:updated`。
- Electron 事件适配（2026-09-07 修复）：`did-start-loading` 按 `isLoadingMainFrame()` 判断是否进入
  主框架 loading，同页/子框架 spinner 不改变状态；`did-start-navigation` 的主框架且非同页导航同时
  映射为既有 `start-loading`，覆盖子框架正在加载时不会再次发出 spinner start 的交错。两入口可幂等
  进入 loading；不新增 stop→ready 转换，不覆盖真实错误，也不改变同页导航的文档世代。
- 上述纯函数内仍只有实际 `finish-load` 能把加载中的文档置为 `ready`。默认空白 view 的初始
  `ready` 是创建时的 view 可用标记；其内部 `generation=0`，因此尚未产生快照绑定的 elementId。
  首次真实主框架提交后 generation 从 0 递增，click/fill 在 0 世代一律拒绝注入。
- 默认空白首次物化使用每 Tab 共享 Promise；并发 snapshot/reload/scroll 只发起一次
  `loadURL('about:blank')`。物化期间若收到 `navigate(url)`，controller 先停止空白加载并立即发起目标
  导航，以单调 load serial 忽略迟到结果；等待物化的读取改为等待当前目标导航，不能被迟到空白覆盖。
- 每个 Tab 保留最新 load Promise 及 succeeded/failed/cancelled 终态直至下一次 load 或销毁；同步异常也先
  写入最新失败终态，因此旧物化等待者不会把 `pending=null` 当成成功。generation 0 上当前 load 失败时，
  Tab 进入 `error` 并恢复为可重试的未物化空白状态；下一次 snapshot/reload/scroll 重新物化。当前调用中
  snapshot 返回 `null`，reload 返回 `false`，scroll 返回 `ok:false`，三者均不得在失败后继续注入或假成功。
  首次 load 即使 Promise resolve，仍须已经观察到真实主框架提交（generation > 0）才算物化成功。
- Electron `loadURL` 的 `ERR_ABORTED`（`errno=-3` 或 `code=ERR_ABORTED`）为 cancelled 终态。
  包括 reload、历史和页面自身导航取代旧 load 的情况，旧 Promise 不得将后继 loading/ready 改成 error，
  也不得恢复 deferredBlank 而覆盖正在加载的目标。其他当前 load 的同步/异步失败仍按上条显式失败。

`selectNextActive(tabs, activeTabId, closedTabId)` 策略（纯函数，T2 测试）：

- 关闭的不是活动 Tab → 返回原 `activeTabId`；`closedTabId` 不在列表 → 返回 `activeTabId`（无操作）。
- 关闭的是活动 Tab → 右邻优先，无右邻取左邻；列表只剩它一个 → 返回 `null`。
- 返回 `null` 时 controller 执行**最后 Tab 策略**：自动新建空白 Tab（`about:blank`）。
  窗口常驻、不退出应用（单窗口多标签桌面应用形态；`dispose()` 路径跳过该策略）。

监听器与清理（生命周期纪律，First_stage.md §十二）：

- 每个 Tab 的 webContents 监听器在创建时注册、在 closeTab/dispose 时**逐一移除**；
  TabManager 维护 `tabId → { view, info, cleanupFns }` 单一登记表。
- 事件清单：`did-start-navigation` / `did-start-loading` / `did-finish-load` / `did-fail-load` /
  `page-title-updated` / `did-navigate` / `did-navigate-in-page` / `render-process-gone` /
  `destroyed` / `setWindowOpenHandler` / `will-navigate`（§9）。
- 应用退出路径：`before-quit`/窗口 `closed` → `browserController.dispose()`（幂等）。

## 6. WebContentsView 管理（Q2 决议）

窗口结构：主 BrowserWindow 承载 React UI（chrome）；每个 Tab 一个 `WebContentsView`，
全部 `win.contentView.addChildView(view)`（追加序即 z 序，**保持稳定**）。

- **可见性切换用 `setVisible`，不用 removeChildView**：`setVisible(false)` 即不渲染不遮挡，
  避免重挂载开销、焦点抖动与 z 序变化。活动 Tab：`setVisible(true)` + 应用最新 bounds +
  `webContents.focus()`；其余全部 `setVisible(false)`。
- **bounds 上报**：渲染进程用 ResizeObserver 测量真实内容容器的完整矩形，
  回调直接经 `ui:content-bounds`（send）上报 `{x,y,width,height}`，窗口 resize 亦触发；
  2026-10-12 移除额外 50ms renderer 定时防抖，避免侧栏展开后原生网页视图迟滞遮挡（Stage2 §11.2）。
  main 收到后应用到**当前活动** view（全量覆盖式，切换标签时用最近一次值）。
  窗口首次显示前 view 先按窗口尺寸兜底设 bounds，收到上报后校正。
- **生命周期**：view 随 Tab 创建/销毁；closeTab → `removeChildView` → `webContents.close()` →
  移除全部监听器 → 删除登记表条目。窗口关闭 → `dispose()` 全量清理。
- 默认空白延迟加载只省去其初始 renderer 物化，不省略 view：每 Tab 仍创建并挂载真实
  `WebContentsView`，沿用默认 GPU，且保持 `nodeIntegration=false`、`contextIsolation=true`、
  `sandbox=true`、无 preload。Electron 43 实验已验证构造、挂载、显示和 focus 后可保持 renderer PID 0，
  显式 `loadURL` 后产生真实 renderer 与 DOM；该恒定底座优化本身不代表 H3b 趋势阈值通过。
- **单窗口假设**：本阶段仅一个 UI 窗口；BrowserController 不处理多窗口（未来扩展点）。

## 7. Session 分区（Q3 决议）

- 所有 Tab view 的 `webPreferences.partition = 'persist:aibrowse'`。
- **理由**：显式 persist: 前缀语义明确（重启后 Cookie/登录状态持久，满足 First_stage §九）；
  defaultSession 虽默认持久但语义隐式、未来切多 Profile 需迁移，显式命名分区
  就是多 Profile（Personal/School/Work）接口落点（§2.4 `getSession(profile?)`）。
- **权限安全默认值（2026-08-13 安全补丁，§11）**：分区首次创建时由 SessionManager 统一注册
  `setPermissionRequestHandler` + `setPermissionCheckHandler`（官方要求两者同时实现才是完整权限
  处理），当前统一由 `installSessionSecurity` 装配，未知权限/畸形来源安全拒绝；所有 profile
  派生分区自动获得同一默认值。2026-10-30 用户要求恢复网页视频全屏，新增以下窄例外。
- **HTML 全屏**：仅已登记且存活的活动可见普通用户 Tab，在已提交 HTTP(S) 文档上发生实体输入后
  可请求 `fullscreen`。主进程按 WebContents 身份复核授权；后台、任务 Tab、AI 操作和无输入请求拒绝。
  iframe 仍受 Chromium 用户激活与 Permissions Policy 限制；不放行 `automatic-fullscreen`、键盘锁、
  指针锁或其他敏感权限。全屏不进入模型工具/IPC能力接口。
  Controller 将全屏所有者视图铺满窗口内容区，退出恢复常规布局；Esc、导航、切换、隐藏、关闭及崩溃
  均清理全屏状态。主进程不接受网页提供的任意窗口参数或执行脚本。
  Windows的全屏/resize事件可能早于最终客户区布局，因此监听实际contentView bounds-changed重采尺寸。
  主动关闭先撤销全屏再摘除/销毁视图，意外销毁即时清权并离开析构调用栈后恢复窗口；隐藏/最小化
  必须保持用户要求的状态，防止Windows退出全屏时重新显示窗口。所有原生监听随controller对称清理。
  Electron 43.8.4拒绝全屏权限时可能不结束网页的requestFullscreen Promise；安全判定以主进程实际拒绝
  和DOM/窗口/视图未进入为准，不承诺平台拒绝回调能转换为网页Promise拒绝。正例仍要求实际用户输入
  与完整进入/退出行为，不绕过用户激活限制。
- 本阶段不做 Cookie 管理 UI / 清空会话功能（非第一阶段范围）。

## 8. PageSnapshot 采集算法（Q1 + 采集细节定稿；T4 实现）

### 8.1 流程

1. BrowserController 守卫：tabId → 登记的 view/webContents 存在且未销毁 → 否则 L3 `null`；若是
   未物化的默认空白 view，先通过共享 Promise 实际加载 `about:blank`，完成后再次核对 Tab 所有权与存活状态；
   物化链失败则返回 L3 `null`，不执行采集脚本。
2. 主进程侧兜底数据：`webContents.getURL()` / `getTitle()`（L2 时使用；`isCrashed()` 检查）。
3. `webContents.executeJavaScriptInIsolatedWorld(1001, [{code}], false)` 向主文档的独立世界注入固定模板，
   world 1001 与网页 world 0、Electron preload world 999 分离，不赋予 Node/IPC/preload 能力。
   固定包装器按实际 Document 首次生成 128 位随机 token，同文档并发/后续采集复用；包装器内部执行
   `snapshot-script.ts` 的自安装 IIFE。Document 替换后只能生成新 token，旧快照不得向新文档写入旧 token。
4. 脚本只读遍历 DOM 采集（§8.2–§8.4），返回**纯 JSON**（结构化克隆，不含函数/节点引用）。
5. 主进程 `normalizeSnapshot(raw, fallback)` 校验/强制转换（§8.6）→ 组装 meta；Controller 在返回前
   再次核对条目所有权、存活、文档 generation、主框架跨文档导航序号及程序化 load serial。
   任一导航标识变化则丢弃本次结果并重新采集一次；第二次仍跨越导航则返回 `null`，不重盖旧内容的 documentId。
   只有稳定结果的 token 才与该 documentId 绑定进 PageReader 主进程 WeakMap；公开返回值只有 PageSnapshot。
   token 不进共享 schema、模型、DOM 属性、日志、数据库或会话文件。click/fill 的执行前文档防线见
   `doc/stage3/detailed-design.md` §5.2；固定平台的 BFCache 资格同时适用。

### 8.2 采集内容与过滤

- 基础：`location.href` / `document.title` / `document.readyState` /
  viewport（`window.innerWidth/innerHeight` + `scrollX/scrollY`）/
  selection（`window.getSelection().toString()`，≤ 10 000 字符）。
- `visibleText`：`document.body?.innerText`（布局感知，天然跳过 display:none 文本），
  空白折叠后 ≤ 100 000 字符截断。
- headings：`h1`–`h6`；links：`a[href]`（href 取解析后的绝对 URL `el.href`）；buttons：`button`、
  `input[type=button|submit|reset]`、`[role="button"]`（input 类按钮取 `value` 为可见文案）；
  inputs：`input:not([type="hidden"])`、`textarea`、`select`（value 取当前值、
  **`type=password` 除外——敏感信息不进快照**，select 取选中项文本）；tables：`table` 与 `[role="table"]`。
- inputs.value 的类型语义是当前控件状态，不是网页原文Evidence；值可能来自用户、站点脚本或输入翻译。
  共读和Agent启动上下文的inputs节由程序固定标记`current-ui / source-unverified`，保留当前值与现有预算；
  browser_read继续不回显value，browser_find命中只说明控件位置。Research/Watch的闭合正文投影不接收inputs。
  不凭value相等或一次可信input事件声称恢复原文归属；输入翻译的旧值只用于私有有界操作保护，不进历史或模型。
- **可见性粗筛**（逐个元素，O(n) 且零副作用）：`offsetParent === null` 且
  `getClientRects().length === 0` → 跳过；`aria-hidden="true"`、`hidden` 属性 → 跳过；
  script/style/noscript/svg 内文、不可见 input 类型不采集；文本一律 `textContent.trim()`（空白折叠）。
- **限额**（防超大页面打爆内存，超限截断 + warnings）：headings ≤ 1 000；links/buttons ≤ 2 000；
  inputs ≤ 500；tables ≤ 100（每表 ≤ 500 行）；单元格文本 ≤ 1 000 字符；href ≤ 2 000 字符。
- **iframe**：v1 仅采集主文档（同源 iframe 递归留未来扩展）；统计 iframe 总数，
  无法读取内容的记 warnings（如「跳过 3 个 iframe（其中 2 个跨域）」），对应 L1。
- **表格**：表头取首行 `th`/`[role=columnheader]`（缺失则以空串占位、列数对齐；该行不再重复计入
  数据行）；行取每 `tr` 的 `td/th/[role=gridcell]/[role=columnheader]` 文本，`:scope` 限定
  直接行/单元格（嵌套表格不混入）；行列对齐由 normalize 补齐/截断。

### 8.3 观察性采集与不污染承诺（First_stage §七.5）

- 脚本以**观察性采集**为主：不注册页面事件、不修改业务数据、不执行 Node API；普通快照可写
  `data-aibrowse-el` 诊断属性，译文来源投影快照不写该属性，避免影响 DOM epoch。属性不承担身份授权（§8.4）。
- 固定脚本在独立 world 执行：无 preload、无 Node 集成、无 IPC 通道，页面无法借快照执行
  Node.js / Electron 特权 API（First_stage §七.7）。

### 8.4 elementId 映射（Q1 工程修订：私有映射为唯一身份源）

- 扫描交互元素时只从上次私有 Map 复用同一个真实 Node 的 id；新 Node 使用文档级单调计数器，
  不读取页面提供的烙印，不回绕复用旧 id。id 仍为 `el-<n>`（1–10 位数字）；空间耗尽安全拒绝。
  同一元素在多个集合中复用同一 id。网站复制/伪造 `data-aibrowse-el` 不会取得旧元素身份。
- 注入上下文维护 `Map<number, Element>`（`window.__aibrowsePage` 内）：
  **每次快照重建 Map，仅包含本次快照元素** → Map 有界（等于本次快照元素数）、无泄漏；
  快照生命周期 = 交付后至下一次快照/导航（页面世界重置时 Map 随世界销毁，自动释放）。
- 交互只经 isolated world 1001 私有 Map 取元素，并同步复核 connected、ownerDocument、可见性及动作语义。
  导航后必须重新读取并取得新文档绑定，不通过 DOM 属性找回旧身份；世代/token 拒绝语义见第三阶段§5.2。
- 本修订保留用户点击/填写效果，避免译文投影为保护 epoch 不写属性时无法执行动作，也阻止伪造属性劫持 ID。
- **页面是敌手**：页面仍可篡改共享 DOM 与元素属性，所有内容继续经 §8.6 校验；独立 world 内的
  Map 和文档 token 不可通过网页同名 window 属性读写。交互执行前仍实时定位并复核元素类型和权限语义。

### 8.5 降级与失败（Q4 决议，阶梯见 §4）

- `executeJavaScript` reject（页面冻结/崩溃/导航竞态导致上下文失效）→ L2：
  主进程侧 url/title + 空集合 + warnings（写明失败原因）+ `readyState: 'unknown'`。
- 导航竞态说明：快照仍是点时刻尽力采样，不冻结页面；但采集内容与可信 documentId 必须来自同一文档。
  Electron 43.4.0 的两种 JavaScript 注入 API 都可能等待 `did-stop-loading` 后才注入，故采集前保存世代不足以保证
  绑定；采集返回后必须执行 §8.1 的稳定性复核，最多重采一次。同 URL 刷新同样使世代失效，同页和子框架
  导航不使文档世代失效。来源：[固定版本实现](https://github.com/electron/electron/blob/v43.4.0/lib/browser/api/web-contents.ts#L141-L170)。

### 8.6 normalize 校验（T4 单测重点）

- **脚本输出视为不可信数据**：逐字段类型校验/强制转换；非法条目（类型错、elementId
  格式非 `el-N`、层级错）丢弃；限额二次截断；warnings 合并去重后与 `capturedAt`
  （主进程盖章）、`degraded` 一起组装 meta。任何输入都返回合法 `PageSnapshot`，不抛异常。

## 9. 导航与地址栏（URL 判断接入，T3）

2026-10-12 浏览器布局修订：默认顶部只保留标签行与地址导航行（不含原生标题栏合计 ≤86 CSS px），
默认隐藏系统菜单行且可按 Alt 访问。移除独立品牌工作台行，快照调试默认不占位；AI、信源、研究、监控
保留紧凑直接入口，主题/诊断/监控此页/快照工具按需展开。原生窗口控制、本地数据异常告警和 L2 确认可达。
新建/激活标签、地址导航/前进/后退/刷新均返回浏览画布；已保存主题在工具区未展开时也应生效。

2026-10-14 地址栏交互修订：新建空白标签显示空字符串；活动标签身份改变时立即重置为该标签的实际
URL（`about:blank`显示为空），不得因输入框已聚焦而保留前一标签的草稿。只有同一标签的聚焦编辑
才保留草稿，失焦同步最新URL。鼠标左键单击全选以便粘贴替换；双击在点击位置恢复插入光标以便局部
修改。拖动选区、右键、键盘编辑和Enter提交原始输入保持可用，不增加导航或网页权限。

- **规范化位置定稿**：renderer 把**原始输入**交给 `nav:navigate` / `tabs:create`，
  main 侧 IPC handler 统一调用 `shared/url.resolveAddressBarInput`；
  返回 `''` → 动作返回 `false`（navigate）或创建延迟加载的默认空白 Tab（create），warn 日志。
  BrowserController 只接受规范化 URL（§2.1）。UI 不做 URL 判断（First_stage §十「不要散落在 UI」）。
- **无协议 IDN**：地址栏识别层允许包含真实有效 Unicode 标签的多标签域名，并在导航前由 WHATWG URL/IDNA
  转成 canonical punycode；同时接受 `。`、`．`、`｡` 三种点变体和既有 punycode。识别前拒绝空标签、首尾连字符、
  非字母/数字/组合标记/连字符标签及转换后不满足 LDH/长度约束的主机，这些输入保持搜索兜底。显式 HTTP(S)
  userinfo 与明显的裸 `user:password@authority`（包括反斜杠、空白或控制字符混淆）在控制字符/搜索分支前闭合为
  no-op `''`，不得导航、写日志或发送给第三方搜索；普通裸邮箱仍走搜索，路径中的 `@` 不按凭据处理。该扩展只
  属于地址栏启发式判断，不改变 BrowserController、网络策略或全系统 URL canonicalizer 的权限边界。
- **导航白名单**：每个 Tab webContents 的 `will-navigate` **与 `will-redirect`**（T5 R-02 加固，
  302 目标同样过白名单——程序化 loadURL 遇重定向时唯一拦截点）仅放行 `http:`/`https:`/`about:`，
  其余（`file:`、自定义协议等）`preventDefault` + warn 日志（First_stage §八「对导航做好合理处理」）。
- **window.open**：默认拒绝。2026-10-13按用户要求通用修复窗口关系，不使用站点特判；活动可见且已提交
  HTTP(S)文档的普通Tab，最近一次主进程实体鼠标/键盘输入签发一次性、最长1秒额度。无凭据HTTP(S)或
  精确about:blank请求，经Electron收编为应用内WebContentsView；Ctrl/中键保持后台。
  隐藏、失焦、切页、导航、崩溃及AI交互撤销额度，创建前复验来源与文档；任务Tab永不获得额度。
  保留Chromium原生window.open句柄、opener及rel=noopener/noreferrer、跨源postMessage、来源与表单POST；
  不手工提取/中转/记录令牌，不用URL重开替代已有原生guest。精确空白引导保留同步脚本导航的窗口关系。
  无guest的原生链接路径由固定Electron43.7.7主进程 `-new-window` 事件原生navigate闭包完成导航；适配
  仅同步匹配当前事件/目标/源世代且单次消费，版本或结构失配即拒绝，不降级到loadURL复制POST/来源。
  内核原始initiator、sandbox、referrer/Origin与POST由真实资格验证，不手工猜测。该非公开适配随Electron
  升级必须重新资格；网页/模型无调用通道。已创建普通Tab不因父导航/关闭被应用主动级联关闭。
  child使用相同session、固定sandbox/contextIsolation/webSecurity、关闭Node且无应用bridge；不接受网页
  偏好，release关闭DevTools。启动前固定Blink设置`allowScriptsToCloseWindows=false`，覆写Electron宽松默认；
  脚本关闭遵从Chromium的script-closable规则：网页创建的窗口或仅一个文档历史的顶层页允许关闭，
  多文档历史的手动Tab拒绝脚本关闭。中键/Ctrl等浏览器UI开页不等同网页脚本创建；普通无修饰键的
  target=_blank链接/表单与window.open按内核创建资格处理。不得误称所有手动Tab均不可关闭；任务所有权限制另行保持。
  自动关闭时摘除view/事件并恢复有效活动Tab；重复销毁、关闭父页、取消创建与应用dispose均须幂等。
  额度覆盖同一WebContents子frame，不声称API能证明只来自主frame；无手势、任务/AI、凭据URL、file及
  外部协议继续拒绝。同源和COOP由内核执行，不放松响应头。合成验证不等于真实账号最终登录通过。
- **UI 窗口自身导航保护**（T3，安全红线；**是 tabs/nav/page/ui bridge 扩展的硬前提**——导航保护
  必须先于或与 bridge 扩展同闭环落地，不得先暴露 bridge 再补保护）：React UI 所在窗口的 preload 会随
  该窗口的**任何**导航加载——若 UI 窗口主框架被导航到远程页面，远程页面将获得 `window.aibrowse`
  bridge（含 `page.snapshot`，可读取任意 Tab 内容）。保护覆盖两条路径，事件选择经
  Electron 43.4.0 实测定稿（2026-08-13，见 §12 补丁决议）：
  1. **页面发起的导航** → `will-navigate`：实测覆盖 `window.location.href`、`location.replace`、
     链接点击（均触发，`preventDefault()` 可阻止）；程序化 `loadURL`/`back` 与子框架导航不触发
     （无需额外按帧过滤）；不触发于页内导航（hash/pushState，不换文档、无风险）。
  2. **服务器重定向** → `will-redirect`：实测在页面发起与程序化导航两条路径下都会对 302 目标触发，
     `preventDefault()` 阻止整次导航（不单是重定向）。这是程序化导航遇到重定向时唯一的拦截点。
     两处 handler 共用同一「自身来源」判定：开发模式仅放行 `ELECTRON_RENDERER_URL` 的 origin
     （重定向目标同样过该判定）；生产仅放行 `file:` 入口文件 URL 精确匹配——scheme+pathname 相等，
     hash/query 变体视为同一文档放行；同目录其他文件、`..` 路径穿越、大小写变体一律拒绝
     （失败关闭。注意 file: 的 origin 在 Chromium 中恒为 'null'，绝不能用 origin 比较——
     那会把所有本地文件视为同源）。
     不采用 `will-frame-navigate`：对「主框架被导航走」这一威胁无增量覆盖（UI 窗口无远程子框架；
     子框架导航不影响主框架 preload），且其 isMainFrame 需按位置参数读取、易错。
     实现注意：TS 监听器首参 `details` 已并入 params（读 `details.url` / `details.isMainFrame`），
     位置参数已标 `@deprecated`。

### 9.1 统一设置与浏览资料（2026-10-12 用户授权）

标签区占用 Windows Window Controls Overlay 的标题栏内容区，保留原生窗口按钮及主进程关闭链。
依据 [Electron 标题栏文档](https://www.electronjs.org/docs/latest/tutorial/custom-title-bar) 使用
`titleBarStyle: hidden`、`titleBarOverlay` 与 CSS titlebar-area 环境变量；标题空白区可拖动，按钮和标签不可拖动。
主 UI 只可发送枚举 appearance，主进程选择固定原生颜色，不暴露通用窗口对象/任意样式或系统调用。

设置、历史、书签属于可信 renderer 工作区，进入时隐藏原生网页，返回/激活/新建/导航恢复浏览。
设置包含外观、AI配置、本地数据及高级工具；主题初始化与保存故障提醒独立于设置页挂载。
浏览资料通过独立 BrowserLibraryService/Repository 操作 browser.db，不扩展 BrowserController 的 AI 接口、
ToolRegistry 或 Source sharing。历史永久本地保留直至手动清除；书签与 Source 分离。

History 为逐次已提交访问 id/url/title/visitedAt；Bookmark 为 id/url/title/createdAt/updatedAt，URL 唯一。
只记录主进程判定的非 taskOwned 主框架 HTTP(S) 导航，标题更新绑定精确访问 ID；不持久化网页正文、
Cookie 或未提交地址。合法 URL query/fragment 保留，userinfo 拒绝。URL/标题只作为 prepared 参数和纯文本显示，
不进入模型、诊断或日志；列表 keyset 游标以时间/id 稳定排序，每页≤100，查询≤200、URL≤8192、标题≤1000。
新库纳入主进程维护/排水/退出及完整备份恢复；旧备份缺浏览资料时保留同一静止点的当前独立域，详见 Stage7 数据契约。

## 10. 测试规格（T2/T4 规划，红→绿纪律）

| 测试文件                                      | 用例要点                                                                                                                                      | 任务 |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---- |
| `src/shared/url.test.ts`                      | 基线已有（15 用例）                                                                                                                           | T0   |
| `src/main/browser/tab-state.test.ts`          | `transition` 全事件表（子框架忽略 / -3 忽略 / fail→error / 再加载→loading）；`selectNextActive`（关闭非活动/活动/首/末/唯一 Tab、未知 tabId） | T2   |
| `src/main/browser/snapshot-normalize.test.ts` | 不可信输入（非对象/错误类型/字段缺失）→ 合法快照且不抛；限额截断 + warnings；表格行列补齐/截断对齐；elementId 格式过滤；文本修剪/空白折叠     | T4   |

- Electron 胶水层（view 创建/bounds/IPC）不强 mock；纯逻辑与壳分层（§2.6）。
- T2 后扩展冒烟：多 view 创建/切换/销毁、最后 Tab 关闭自动新建、退出 dispose 无泄漏
  （复用 AIBROWSE_SMOKE 机制扩展场景，具体以 T2 任务为准）。

## 11. 安全基线核对清单（First_stage §八 → 落实位置，T5 逐项核对）

| 红线                                   | 落实位置                                                                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 远程网页 nodeIntegration=false         | Tab view webPreferences 显式声明（T2）                                                                                                                |
| contextIsolation=true                  | 同上（显式声明，不依赖默认值）                                                                                                                        |
| sandbox=true                           | 同上（显式声明）                                                                                                                                      |
| webSecurity 不关闭                     | 不设置 webSecurity（默认开启）                                                                                                                        |
| 远程网页无 Electron API / 文件系统访问 | Tab无应用bridge、无Node集成；普通Tab仅固定资格脚本隔离preload（§3.2）                                                                                 |
| ipcRenderer 不整体暴露                 | 应用preload仅白名单bridge（§3.2）；网页不能调用应用bridge                                                                                             |
| window.open 限制                       | UI deny；普通Tab仅§9实体输入门收编安全原生child并保留窗口关系，任务/AI/无手势拒绝                                                                     |
| 导航处理                               | Tab will-navigate + will-redirect 白名单 http/https/about（T5 R-02 加固，302 目标同过白名单）；UI 窗口 will-navigate + will-redirect 仅自身来源（§9） |
| 网页权限请求不得默认放行               | Session 双权限 handler 默认拒绝；仅 §7 所述活动用户页实体输入的 HTML 全屏例外，未知权限/畸形来源安全拒绝                                              |
| UI 与远程网页安全边界                  | UI 渲染进程 ≠ Tab WebContentsView（独立 webContents + preload 隔离）                                                                                  |
| IPC 最小权限                           | sender 校验 + 通道白名单（§3）                                                                                                                        |

## 12. 定稿决议记录（Q1–Q4 + 草案变更点 + 安全补丁）

### proposal Q1–Q4 拍板

| #   | 决议                                                                                                                                                                                                              | 理由                                                                                              |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Q1  | elementId 私有 Map 是唯一身份源（每次快照重建、有界）；DOM 烙印仅作诊断，修订详见§8.4                                                                                                                             | 同 Node 复用、新 Node 单调分配，不信任页面属性；交互复核 Document/世代/token 与实际动作语义       |
| Q2  | 全部 view 常驻 contentView，`setVisible` 切换可见性；bounds 由渲染层 ResizeObserver 上报（`ui:content-bounds`，布局观察回调直接上报）；closeTab → removeChildView + close + 清监听器；窗口关闭 → dispose 幂等全清 | setVisible 避免重挂载/焦点抖动/z 序变化；chrome 高度是 React 布局结果，渲染层测量是唯一事实源     |
| Q3  | 显式 `persist:aibrowse` 分区（SessionManager 持有，多 Profile 预留）                                                                                                                                              | persist: 语义明确（重启保登录态）；命名分区是多 Profile 接口落点；defaultSession 隐式语义不利迁移 |
| Q4  | 四级降级阶梯 L0/L1/L2/L3 + 必填 meta.degraded/warnings                                                                                                                                                            | 「空集合」与「采集失败」必须可区分（调试面板与未来 AI 工具都依赖）；参数/状态问题安全返回不抛异常 |

### 相对草案的变更点（定稿后生效，T2/T4 按此实现）

1. 动作方法 `void` → `boolean`（失败语义可观测，供未来 AI Tool Layer 判断）。
2. 新增 `dispose()`（生命周期纪律，幂等）。
3. `getPageSnapshot` 返回 `PageSnapshot | null`（L3 安全返回）。
4. `PageSnapshot` 新增必填 `meta`（capturedAt/readyState/degraded/warnings）。
5. `TabInfo.isLoading` → `state` 字段（单一事实源，可派生）。
6. `tabs:updated` 全量推送（幂等，避免增量事件乱序）。
7. 地址栏规范化位置定稿：main 侧 IPC handler（renderer 传原始输入）。
8. 新增 `ui:content-bounds` 通道（WebContentsView bounds 上报）。
9. 新增 UI 窗口自身 will-navigate 白名单（防 UI 窗口被导航到远程页面获得 preload bridge）。
10. `did-fail-load` 的 `errorCode === -3`（ERR_ABORTED，被新导航取代）忽略规则。
11. 最后 Tab 关闭 → 自动新建空白 Tab（窗口常驻不退出）；dispose 路径跳过。
12. 采集输出主进程 normalize 校验（页面视为敌手，不可信输入）。
13. 快照 v1 仅主文档；跨域 iframe 无法读取 → L1 降级 + warnings（明确限制）。
14. 单窗口假设写入设计（多窗口为未来扩展点）。

### 安全补丁变更点（2026-08-13 技术审查后补入，已实现/已定稿）

15. **网页权限默认拒绝**（已实现，本补丁）：Electron 官方安全文档明确「未注册 handler 时默认
    自动批准全部权限请求」。persist Session 现于分区首次创建时注册
    `setPermissionRequestHandler` + `setPermissionCheckHandler`（官方要求两者同时实现），
    初版一律拒绝；当前统一 SessionSecurity 装配以及用户全屏窄例外以 §7 为准，未知权限与畸形来源
    继续安全拒绝。权限策略和实际 Session 装配均须有反例测试，历史 T5 审核范围不扩张为当前证据。
16. **UI 窗口导航保护事件集定稿**（T3 实现，Electron 43.4.0 实证，2026-08-13）：
    实测矩阵（探针以本地 302 服务器 + 真实窗口驱动，结果如下）——

    | 导航场景                    | will-navigate | will-frame-navigate    | will-redirect                   |
    | --------------------------- | ------------- | ---------------------- | ------------------------------- |
    | 程序化 loadURL              | ✗             | ✗                      | ✗                               |
    | location.href（主框架）     | ✓             | ✓（isMainFrame=true）  | —                               |
    | location.replace（主框架）  | ✓             | ✓（isMainFrame=true）  | —                               |
    | 链接点击（主框架）          | ✓             | ✓                      | —                               |
    | 子框架导航                  | ✗             | ✓（isMainFrame=false） | —                               |
    | 页面发起导航 → 302 重定向   | ✓（初始 URL） | ✓                      | ✓（302 目标，isMainFrame=true） |
    | 程序化 loadURL → 302 重定向 | ✗             | ✗                      | ✓（302 目标，isMainFrame=true） |

    结论：`will-navigate`（页面发起导航，**含 location.replace**）+ `will-redirect`（服务器重定向，
    程序化导航遇到 302 时唯一拦截点）即可完整覆盖 UI 主框架威胁；`will-frame-navigate` 无增量
    覆盖且位置参数易错，不采用；三者 `preventDefault()` 均实测可阻止导航。§9 已按此定稿。

17. **Tab will-redirect 白名单加固（T5 实现，R-02 关闭，2026-08-13）**：Tab 侧同样存在
    决议 #16 的「程序化导航遇 302 无拦截点」问题（仅挂 will-navigate）。T5 补 `will-redirect`
    与同一 scheme 白名单，并以受控 302 实测验证（探针矩阵：`file:`/`data:`/`about:blank`
    目标被 Chromium 网络层先拦——ERR_UNSAFE_REDIRECT，**不触发** will-redirect；
    **自定义协议与 `mailto:` 会真实触发 will-redirect**——取自定义协议为禁止目标验证
    preventDefault 生效，允许目标 http→http 放行跟随）。当前项目未注册自定义协议，
    该防护为防御纵深（未来注册 `aibrowse://` 等协议时成为唯一拦截点）。冒烟断言：
    允许 302 到达目标页、禁止 302 当前文档不被替换（程序化与页面发起两条路径）+
    本次运行日志区间内出现拦截 warn（字节偏移切片读取）。

## 13. 实现顺序与范围边界（供 T2/T3/T4 参考）

- **T2**：§2（除 PageReader）/§3.1 IPC 常量与 main 侧 handler/§4 错误契约/§5 状态机/
  §6 view 管理/§7 session + `tab-state.test.ts`。
- **T3**：§3.2 bridge 与 UI 接入/§9 导航与地址栏（shared/url 接入）/§10 冒烟扩展。
- **T4**：§8 PageReader/采集脚本/normalize + `snapshot-normalize.test.ts` + 调试面板。
- 边界提醒：不提前实现 AI 工具、多 Profile、iframe 递归采集、收藏夹等（First_stage §十一）。
