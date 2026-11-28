# 07 前端应用壳层 / 状态层 / 数据访问层 / 业务页面 / i18n / a11y 审查报告

- 审查日期：2026-11-28
- 审查范围：`frontend/src/app/**`、`stores/**`、`api/**`、`pages/**`、`components/**`、`i18n/**`、`lib/broadcast.ts`、`hooks/**`、`main.tsx`
- 审查方式：全量静态阅读 + i18n key 机器比对 + dockview 行为 jsdom 实测
- 审查性质：只读。本报告未修改任何源码。

---

## 一、结论摘要

整体质量高于同类 DAW 前端项目：三层契约在数据访问层有对应类型，`useComposerCommands` 的串行队列 + version 守卫设计正确，i18n 双语文案**逐 key 完全对齐（699/699）**，页面三态（loading/empty/error）覆盖较全，Toast/Empty/Loading 等基础组件均带 a11y 属性。

但存在三类结构性问题：

1. **草稿身份缺失导致的竞态**（P1）：命令响应与 UI 选择态都不携带"属于哪个草稿"，切换草稿后迟到响应会把工作区拉回旧草稿。这是本次审查最值得优先修的数据正确性缺陷。
2. **壳层缺乏容错边界**（P1）：全仓 0 处 ErrorBoundary，任一页面渲染异常即白屏，无恢复入口。
3. **Mock 层与真实契约漂移**（P2）：`X-Draft-Version` 未校验、草稿导出端点缺失、`voice-ref` 预览未提供服务，导致 409 冲突弹窗、导出、A/B 试听三条真实路径在 E2E 中**零覆盖**，Mock 无法作为并行开发的可靠支点。

统计：**P0 0 / P1 3 / P2 12 / P3 12（合计 27）**。

> 说明：审查中曾怀疑"工具栏重置布局按钮会因面板 id 冲突抛异常"（`Workspace.tsx:228` 缺少 `rebuildingRef` 守卫）。已用 jsdom + dockview-core 实测复现：兜底回调确实被触发 1 次，但新建面板落在正被销毁的分组内，`clear()` 结束时面板数为 0，**不会抛错**。该问题因此降级为 P3-1（仅误报 toast），不列为 P1。

---

## 二、问题清单

### P1（3）

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| P1 | `stores/composerStore.ts:52-72`<br>`features/compose/useComposerCommands.ts:46-47`<br>`features/compose/DraftLibrary.tsx:187-197` | **跨草稿迟到响应覆盖工作区**。`applyCommandResult` 不校验 `result.draft_id` 与当前 `state.draftId` 是否一致，`isStaleVersion` 拿两个不同草稿的 version 作比较，无意义。 | `composerStore.ts:61-67`：`if (isStaleVersion(state.version, result.version)) return state` 后直接 `draftId: result.draft_id ?? state.draftId`；`DraftLibrary.tsx:187` `handleLoad` 只 `setBusy` 本地态，不等待/不阻塞进行中的命令；`useComposerCommands.ts:47` `draftId` 在任务**执行时**才读取，排队命令会打到切换后的草稿上。复现路径：A 草稿连续两次编辑 → 立刻点 B 草稿 → A 的第二次响应写回 store，界面跳回 A。 | ①`applyCommandResult` 首行加 `if (result.draft_id && state.draftId && result.draft_id !== state.draftId) return state`；②`handleLoad`/`handleDelete` 前置 `await commandQueue`（或暴露 `flush()`）；③命令入队时快照 `draftId`，与当前不一致则丢弃并提示。 |
| P1 | `app/App.tsx:178-189`（全仓） | **无错误边界**：任一页面/面板渲染抛错直接白屏，且 React 18 会卸载整棵树，用户只能刷新。 | `App.tsx:184-188` 只包 `QueryClientProvider`；`Grep "ErrorBoundary\|componentDidCatch"` 在 `frontend/src` 命中 0 处。谱面渲染（`StaffScore`）、dockview 面板、i18n 缺 key 等任一异常均会放大为整页白屏。 | 在 `AppShell` 的 `<main>` 内容区与 `Workspace` 每个 dockview 面板内各加一层 ErrorBoundary；回退 UI 走 i18n（新增 `error.boundaryTitle/Desc/retry`），提供"重试渲染/回到作曲页"两个动作。 |
| P1 | `app/shortcuts/useGlobalShortcuts.ts:31-33` | **输入框内仍会触发全局快捷键**：`if (editable && !hasModifier) return` 只拦截无修饰键组合，带修饰键一律放行。在表单输入时按 `Ctrl+1..8` 直接切页，页面本地表单状态（未提交）随之丢弃。 | `useGlobalShortcuts.ts:29-43`；`app/App.tsx:108-115` 把 `tab.*` 全部注册为全局；`pages/CoverPage.tsx`、`pages/DuetPage.tsx` 的表单值全为组件内 `useState`（如 `CoverPage` 的音源/引擎/移调），页面卸载即丢失；页面切换由 `App.tsx:155-161` 条件渲染完成（非缓存）。 | 输入框内仅放行 `palette`（Ctrl+K）一类无害命令；`tab.*`/`layout.reset` 在 `editable` 时直接 `return`。更稳的做法：`ShortcutDefinition` 增加 `allowInEditable: boolean` 字段，默认 `false`。 |

### P2（12）

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| P2 | `pages/CoverPage.tsx:71-78,126` | svc 引擎/模型查询**无错误态**：查询失败时下拉为空、提交按钮因 `engineNotReady` 永久禁用，界面不给任何原因与重试入口（三态缺一）。 | 同文件 `Grep "enginesQuery\|modelsQuery"` 只出现 `isPending`（126 行），无 `isError` 分支；对比 `CoverPage.tsx:284-286` 的 `profilesQuery.isError` 是有的。 | 为 engines/models 补 `isError → Empty + 重试按钮`，并把"引擎未就绪"的原因文案写到按钮 `title`/辅助文本。 |
| P2 | `pages/SettingsPage.tsx:74`<br>`app/shortcuts/useGlobalShortcuts.ts:35` | **快捷键冲突无校验**：允许把两个动作绑到同一组合键，执行时按 `Object.entries` 顺序取**第一个**匹配，第二个静默失效，用户无感知。 | `SettingsPage.tsx:74` 直接 `setShortcut(editingShortcut, combo)` 不比对现有 `bindings`；`useGlobalShortcuts.ts:35-38` `find(...)` 取首个命中。 | 保存前检测 `Object.entries(bindings)` 中是否已存在同组合键，冲突时提示并让用户选择"覆盖/取消"；或在设置页把冲突项标红。 |
| P2 | `app/shortcuts/registry.ts:75-83` | **可绑定无修饰键组合**：`comboFromKeyboardEvent` 允许纯 `Enter`/`Tab`/`Space`/单字母作为全局快捷键，一旦绑定会吞掉常规键盘导航（Tab/Enter 不再生效）。 | `registry.ts:76` 只排除修饰键与 Escape；`useGlobalShortcuts.ts:41` 命中即 `preventDefault()+stopPropagation()`。 | 捕获时要求至少一个修饰键（Ctrl/Alt/Meta），否则不接受并给出提示；对 `Tab`/`Enter`/`Escape` 单独禁用。 |
| P2 | `app/CommandPalette.tsx:205-216,235-259` | 命令面板 WAI-ARIA 语义错误：`aria-activedescendant` 挂在普通 `input`（无 `role="combobox"`/`aria-expanded`），`role="option"` 的 `li` 内又嵌 `button`（`tabIndex=-1`），屏幕阅读器会出现"option 里还有按钮"的错位播报。 | 205-216 行；227 行 `ul role="listbox"`；235-259 行 `li role="option"` → `button`。 | 输入框改 `role="combobox" aria-expanded aria-controls`，`li role="option"` 只保留纯文本（点击移到 `li` 的 `onMouseDown`），或将 `role="listbox"` 改为 `role="menu"`+`menuitem` 并让 `button` 自身可聚焦（去掉 `tabIndex=-1`）。 |
| P2 | `app/panels/TracksPanel.tsx:120-148` | 删除确认模态**无焦点管理**：`role="dialog" aria-modal="true"` 但没有初始聚焦、焦点陷阱、Esc 关闭与关闭后焦点归还，键盘用户 Tab 可穿透到背后界面，Esc 无效。 | 同文件 121-147 行仅渲染遮罩 + 按钮，无 `autoFocus`/`onKeyDown`/`useEffect` 聚焦逻辑；对比 `CommandPalette.tsx:168-182` 已有 Tab 循环实现。 | 抽出 `useModalFocus(ref)`：打开记录 `document.activeElement`、聚焦首个按钮、Tab 循环、Esc 触发取消、卸载归还焦点。 |
| P2 | `features/library/SongLibrary.tsx:197-208,370-373`<br>`pages/VoiceLibraryPage.tsx:155-159`<br>`features/compose/DraftLibrary.tsx:151` | **破坏性删除无二次确认**，单击即删（歌曲/音色卡/草稿）。同一产品内 `TracksPanel.tsx:120-148` 与 `AudioLibraryPanel.tsx:194` 都有确认对话框，交互口径不一致。 | `SongLibrary.tsx:205` `onClick={() => onDelete(song.song_id)}` → 370 行 `handleDelete` 直接 `songsApi.remove`；`VoiceLibraryPage.tsx:159` `deleteMutation.mutate(card.id)`；`DraftLibrary.tsx:151` 同理。i18n 已有 `audio.deleteConfirm`/`compose.deleteTrackConfirm*` 可复用。 | 统一走一个 `useConfirm()`（返回 Promise）或复用现有 `ConfirmDialog`，删除前二次确认；若产品明确要"一键删"，至少在删除后提供撤销 Toast。 |
| P2 | `api/mock/handler.ts:706-730`<br>`features/compose/ComposeToolbar.tsx:179` | **Mock 缺 `POST /api/music/drafts/{id}/export`**：Mock 模式（E2E 默认）下点"导出草稿"必然 404，该路径无法回归。 | handler 的 POST 路由表只有 `/api/music/drafts`（706 行创建）与 `/drafts/([^/]+)/commands` 正则，无 `/export`；前端调用见 `ComposeToolbar.tsx:179` `exportsApi.draft(...)`（`api/exports.ts:17-23`）。 | 在 Mock 增加该端点，返回符合 `ExportResult` 的假下载信息，并纳入 `mock` 路由契约表；更根本地，为 Mock 路由与 `contracts/*.openapi` 加一条"路径覆盖"校验脚本（见 P2-8）。 |
| P2 | `api/mock/handler.ts`（无匹配）<br>`api/drafts.ts:38-40` | **Mock 不校验 `X-Draft-Version`，永不返回 409**：版本冲突是编辑链路的核心分支（`composerStore.conflict` + 冲突弹窗），但在 Mock/E2E 中 100% 不可达。 | `frontend/src/api/drafts.ts:39` 发送 `X-Draft-Version`；`Grep "CONFLICT\|expected_version\|409"` 在 `mock/handler.ts` 仅命中 946 行（歌曲任务占用，与草稿无关）。`handler.ts:319-320` 把 undo/redo 当只读，进一步弱化了版本语义。 | Mock 的 commands 处理读取请求头 `X-Draft-Version`，与 `record.summary.version` 不等时返回 409 + `CONFLICT`；并补一条 E2E 覆盖冲突弹窗。 |
| P2 | `api/mock/handler.ts:862-863` | Mock 只把 `/api/voice-refs/{id}/preview` 作为**字符串**写进 A/B 响应，未真正提供该资源 → Mock 模式下 A/B 试听 `audio` 元素 404、无声，A/B 交互无法端到端验证。 | 825/862-863 行仅返回 `preview_path` 与 `A/B: /api/voice-refs/${id}/preview` 字符串；`voiceRefs.ts:56` 的真实端点未在 Mock GET 路由中注册。 | 在 Mock 注册该 GET，返回一段可播放的极小 wav（或 data URL），或让前端在 Mock 模式使用内置静音音频。 |
| P2 | `api/http.ts:129,158,247,253,255`<br>`api/events.ts:48,71`<br>`stores/composerStore.ts:56`<br>`hooks/useCreateDraft.ts:24`<br>`features/compose/useComposerCommands.ts:130`<br>`features/compose/ComposeToolbar.tsx:199` | **错误文案硬编码中文，绕过 i18n**：切到 en-US 后，超时/网络/取消/SSE 降级/命令失败等 Toast 仍显示中文（共 11 处，另有 TopBar 的 `'中'` 属可接受的语言指示）。 | 机器扫描（去掉注释与 i18n 目录）确认上述行号；典型链路 `useComposerCommands.ts:85` `resolveHttpError` → 直接返回 `cause.message`（`http.ts:247` 的中文串）。 | 让 `ApiError` 携带 `code`，UI 侧统一 `t('error.' + code)`；`http.ts` 只保留英文技术信息用于日志。 |
| P2 | `app/CommandPalette.tsx:253`<br>`app/layout/Workspace.tsx:262`<br>`features/compose/DraftLibrary.tsx:59`<br>`components/ui/Input.tsx:34` | **对比度/字号风险**：`text-[9px]`/`text-[10px]` 搭配 `text-muted/60`~`/70`（半透明前景叠加在 `surface` 上），小字号下对比度大概率低于 WCAG AA 4.5:1（估算 3.0–3.5:1），"已完成"和"已隐藏"状态尤其明显。 | 上述行；`styles/tokens.css` 中 `--vws-muted` 为 `92 102 119`，叠加 `/60` 后有效对比度显著下降。 | 关键信息一律 ≥11px 且不低于 `text-muted`（不透明度 ≥100%）；纯装饰性提示可保留低对比但加 `aria-hidden`。建议跑一次 axe（`@axe-core/playwright` 已在 devDependencies）。 |
| P2 | `stores/composerStore.ts:130-133`<br>`lib/broadcast.ts:8` | **跨标签选中态无草稿归属**：`selection` 消息不带 `draftId`，另一个标签无条件覆盖本地 selection；若两标签编辑不同草稿，`noteIndex`/`chordIndex` 可能越界（指向不存在的小节/和弦）。 | `composerStore.ts:132` `useComposerStore.setState({ selection: message.value as Selection })` 无任何范围校验；`broadcast.ts:8` 消息体仅 `{type,value}`。 | 消息体加 `draftId`，接收端比对当前 `draftId` 且校验 `noteIndex < melody.length`，否则忽略。 |

### P3（12）

| 严重度 | file:line | 问题 | 证据 | 修复建议 |
|---|---|---|---|---|
| P3 | `app/layout/Workspace.tsx:228-233` | **重置布局缺少 `rebuildingRef` 守卫**，每次点"重置"都会触发一次"至少保留一个面板"的**误报警告**（面板本身随后被销毁，不产生其它副作用）。 | 对比：`Workspace.tsx:86-91`、`162-167`、`206-211` 三处都设置了 `rebuildingRef.current = true`，只有 `resetPreset` 没有；`preset.ts:80` `api.clear()` 逐组移除面板 → `Workspace.tsx:107` `panels.length === 0` 成立 → 110-116 兜底 `addPanel` + `notify('warning', keepOnePanel)`。jsdom 实测：兜底回调被调用 1 次，`clear()` 后 `api.panels.length === 0`，后续 `addPanel` 不抛错。 | `resetPreset` 用 `try/finally` 包裹 `applyDefaultPreset` 并置 `rebuildingRef`，与另外三处保持一致；E2E 增加"重置后无 warning toast"断言。 |
| P3 | `api/queries.ts:155-167`<br>`stores/composerStore.ts:84`<br>`api/projects.ts` 全文件<br>`api/mock/handler.ts:876` | **死代码 4 处**：`useTaskQuery` 与 taskStore 轮询是两套并行机制但无人调用；`setScore` 无调用点；`projectsApi` 全模块无引用；Mock 的 `/api/exports` 路由无对应客户端路径。 | `Grep "useTaskQuery\|setScore(\|projectsApi\."` 在 `frontend/src` 命中 0 次调用（仅定义）；`handler.ts:876` `/api/exports` 与 `api/**` 中的路径清单无交集。 | 删除或标注 `@deprecated`；`useTaskQuery` 若要保留，应明确"页面级轮询"与"全局 taskStore"的边界并写进注释。 |
| P3 | `api/http.ts:43,59`<br>`api/queries.ts:24` | `ApiError.retryable` 计算出来后**无人消费**；查询层 `retry: 1` 对 4xx 也重试（重试 404/400 没有意义，只放大了 Mock 下的错误噪声）。 | `retryable = status === 429 \|\| status >= 500`（59 行）无任何读取方；`queries.ts:24` 全局 `retry: 1`。 | `retry: (count, err) => isApiError(err) && err.retryable && count < 1`；命令类（mutation）保持 0 次。 |
| P3 | `api/http.ts:257-264`<br>`api/http.ts:200-206` | 超时只覆盖 `fetch` 建连与响应头，**不覆盖响应体读取**（`clearTimeout` 在 `finally` 中先执行，`response.text()` 之后才读取）；Mock 分支完全忽略 `timeoutMs` 与 `signal`，取消语义在 Mock 下失效。 | 257-260 行 `finally { clearTimeout(timer) ... }` 位于 264 行 `await response.text()` 之前；200-206 行 Mock 直连返回，未接 `options.signal`。 | 把 `text()` 放进 `try` 内、`finally` 之后再清理定时器；Mock 分支检查 `options.signal?.aborted` 并抛 `ABORTED`。 |
| P3 | `app/layout/layoutStorage.ts:3,63-76` | 布局不跨标签同步：两标签共用 `vws.workspace.layout.v1`，各自 debounce 保存，**后写覆盖先写**，没有 `storage` 事件订阅（主题/语言/布局重置都做了跨标签同步，唯独布局几何没有）。 | `layoutStorage.ts:3` 单 key；`Workspace.tsx:132-139` 每 500ms debounce 写盘；`broadcast.ts:5-9` 的消息类型没有 `layout-geometry`。 | 或订阅 `window.addEventListener('storage')` 在非编辑态刷新面板几何，或接受"最后关闭者胜"并在 UI 提示；至少在文档中明确该限制。 |
| P3 | `app/routing.ts:20-24`<br>`app/App.tsx:56-67` | 未知 hash 静默回落到 compose，但**不纠正 URL**（`#/nope` 仍留在地址栏），URL 与界面不一致；`TabNav` 高亮与地址栏不匹配会让用户误以为深链生效。 | `App.tsx:58-60` 只在 `!window.location.hash` 时 `replaceState`，未知 hash 不清洗。 | `readPageFromLocation` 判定非法时用 `history.replaceState` 归一到 `#/compose`，并可给一次 info toast。 |
| P3 | `app/routing.ts:30-35`<br>`app/App.tsx`（无 title 同步） | 每次切 Tab 都 `window.location.hash = target`，**污染浏览历史**（按一次返回只退一个 Tab）；且全站不更新 `document.title`，多标签时无法区分页面。 | `routing.ts:34`；`App.tsx` 全文无 `document.title` 赋值（`Grep "document.title"` 0 命中）。 | `history.replaceState` 替代直接赋值；按 `page` 更新 `document.title = t('tabs.'+page) + ' · ' + t('app.title')`。 |
| P3 | `components/ui/Loading.tsx:20`<br>`i18n/en-US.ts`（15 处 `{count}`） | i18n 细节：`Loading` 无 label 时兜底硬编码 `'Loading'`；英文 `{count} models / {count} drafts ...` 无单复数区分（`1 models`）。 | `Loading.tsx:20` `{label ?? 'Loading'}`；机器比对列出 15 个含 `{count}` 的 key（`compose.melodyNotes`、`models.count`、`protocol.toolCount`、`audio.fileCount`、`voices.count` 等）。 | `Loading` 必传 label 或回落到 `t('common.loading')`；为 `{count}` 文案引入 `key_one`/`key_other`（或 `Intl.PluralRules`）。 |
| P3 | `features/compose/useRestoreLastDraft.ts:47-49` | 恢复上次草稿时，**任何异常**（含瞬时 500/断网）都会 `forgetLastDraftId()`，之后刷新也再不会自动恢复——把"草稿被删"与"网络抖动"混为一谈。 | 47-49 行 `catch { forgetLastDraftId() }`，未区分 `isApiError(error) && error.status === 404`；对比 `taskStore.ts:136-141` 对 404 做了专门处理。 | 仅 404/`NOT_FOUND` 时遗忘；其它错误保留 key 以便下次重试（可加一次重试）。 |
| P3 | `app/panels/ScorePanel.tsx:50-60` | 加音符后**乐观选中**：`selectNote('melody', targetIndex)` 在命令返回前就更新，命令失败或 version 守卫丢弃响应时选中项不回滚，可能指向不存在/错误的音符。 | 50-56 行 `void commands.run(...)` 后立即 `selectNote`；失败路径见 `useComposerCommands.ts:62-80`（只写 error，不动 selection）。 | 成功回调后再选中：让 `run()` 返回结果，`.then` 里按 `result.snapshot` 计算目标索引。 |
| P3 | `api/mock/handler.ts:319-320,397`<br>`workstation/music/draft_registry.py:926,949` | Mock 把 `undo/redo` 归为只读命令 → `version` 不自增、`changed_paths=[]`；真实后端在非空栈时 `version += 1` 且返回 `changed_paths=['$']`。Mock 下 version 守卫语义与真实不一致。 | handler `isRead` 集合含 `undo`/`redo`（319-320），`if (!isRead && !noop) version += 1`（397）；后端 `_cmd_undo`/`_cmd_redo` 明确 `state["version"] += 1`（926/949）。 | Mock 里 undo/redo 走"非只读"分支（空栈时才算 noop），并同步 `changed_paths`。 |
| P3 | `app/App.tsx:19-28` | 页面全部静态导入，无 `React.lazy`/路由级分包，首屏把 8 个页面 + 谱面渲染器一起打进单一 chunk（`frontend/dist/assets/index-*.js` 单文件）。 | `App.tsx:19-28` 顶层 import；`App.tsx:120` 用同步 `PAGE_COMPONENTS`。 | 对非 compose 页面做 `lazy` + `Suspense`（fallback 用 `Loading`），把谱面渲染器按需加载。 |

---

## 三、i18n key 差异清单

**机器比对结论：完全对齐，无缺失、无多余、无重复。**

| 检查项 | 结果 |
|---|---|
| zh-CN key 总数 | 699 |
| en-US key 总数 | 699 |
| 仅 zh-CN 有（en 缺失） | **0** |
| 仅 en-US 有（多余） | **0** |
| 重复 key（zh / en） | **0 / 0** |
| 插值占位符不一致（`{name}`/`{count}` 等） | **0** |
| en-US 文本残留中文 | **0** |
| 中英文值完全相同 | 24（全部为专有名词/协议名/单位，合理：`CX-VoiceWorkStation`、`WAV`、`MIDI`、`MusicXML`、`MP3`、`BPM`、`1/16`、`CXFC`、`MCP`、`initialize`、`tools/list`、`music_list_instruments`、`{"count": 1}`、`DiffSinger`、`ffmpeg`、`A/B` 等） |

**类型与运行时**：`i18n/index.ts:24-28` 用 `messages[key] ?? key` 回落；`TranslationKey` 由 zh-CN 推导并在 en-US 侧做 `satisfies` 约束，缺 key 会在编译期暴露——这是本域最扎实的一处设计。

**仍需修的 i18n 问题（非 key 对齐类）**：
1. 复数：15 个 `{count}` 文案英文无单复数（见 P3-8）。
2. 硬编码中文绕过 `t()`：11 处（见 P2-10），分布 `api/http.ts`×5、`api/events.ts`×2、`stores/composerStore.ts:56`、`hooks/useCreateDraft.ts:24`、`features/compose/useComposerCommands.ts:130`、`features/compose/ComposeToolbar.tsx:199`。
3. 可接受的特例（不计问题）：`app/TopBar.tsx:118` 的语言指示 `'EN'/'中'`、`app/CommandPalette.tsx:71` 的语言名 `'简体中文'`——均为语言自称，且都带 `aria-label`。
4. 审查域外的重大 i18n 空白（归属其他报告）：`features/timeline/**` 与 `features/compose/{StaffScore,JianpuScore}` 共约 240 处硬编码中文（如 `features/timeline/TimelineTrackRow.tsx:65-66,83,95,107`、`features/timeline/useProjectStore.ts:125-443`），切换英文后整个时间线仍为中文。

---

## 四、亮点

1. **i18n 工程化到位**：699/699 逐 key 对齐、零占位符漂移、零中文残留，且类型层强约束（`zh-CN.ts` 定义 `Messages` → `en-US.ts satisfies`）。这在同类项目里很少见。
2. **命令链路设计正确**：`useComposerCommands.ts:22` 模块级串行队列 + `X-Draft-Version` 版本守卫 + `shouldAcceptVersion` 丢弃过期响应，配合 `composerStore.ts:61` 的双重守卫，构成了正确的"先到先应用"语义（缺的只是草稿身份这一维，见 P1-1）。
3. **零循环依赖**：`api/**` 从不 import `stores/**`（grep 0 命中），store 之间也互不引用，只经 `lib/broadcast.ts` 通信；依赖方向单一，便于测试与后续拆分。
4. **布局持久化有版本化与容错**：`layoutStorage.ts:8,23-56` 有 schema 版本、结构校验、损坏即丢弃并降级重建，还区分 `version`/`invalid`/`parse` 三种错误给不同提示（`Workspace.tsx:92-100`）。
5. **三态与空态覆盖度高**：8 个页面中 7 个对主查询实现了 `isPending→Loading / isError→Empty+重试 / 空→Empty`（如 `ModelsPage.tsx:269-271,350-354,383-385,425-427`、`ProtocolPage.tsx:362-369`、`VoiceLibraryPage.tsx:92-95`），仅 CoverPage 的 svc 查询缺错误态。
6. **基础组件 a11y 到位**：`Toast.tsx:36-46`（`region`+`alert/status` 分流、关闭按钮有 `aria-label`）、`Loading.tsx:15-17`（`role=status`+`aria-live`）、`App.tsx:124-130` 跳转链接（`sr-only focus:not-sr-only` 指向 `#main`）。
7. **单例 QueryClient 与 StrictMode 安全**：`App.tsx:179-182` 用 `useRef` 惰性构建，避免 StrictMode 双建；`useRestoreLastDraft.ts:7-9` 还专门注释解释了"不在 cleanup 里取消请求"的原因，说明踩过坑并留下了判断依据。

---

## 五、未覆盖部分

1. **`features/timeline/**` 与谱面渲染器（`StaffScore`/`JianpuScore`/`InspectorEditor`）**：属 06 号报告域，本报告只在"影响壳层"的交叉点提及（静态导入、ErrorBoundary 暴露面、i18n 空白），未做逐行审查。
2. **未执行真实运行时验证**：未启动 dev server、未跑 Playwright E2E、未跑 axe。唯一的行为实测是用 jsdom + `dockview-core` 复现 `clear()` 期间的移除事件序列（结论见 P3-1）。除该点外所有结论均来自静态阅读 + 机器比对，涉及视觉对比度的判断为估算（标注在 P2-11）。
3. **未做渲染性能剖析**：选择器粒度逐处看过，未发现明显的"整表订阅"反模式（`TaskPanel.tsx:8` 订阅整个 `tasks` map，但面板很小），未用 React Profiler 量化重渲染次数。
4. **未验证移动端/触控**：`useMediaQuery`/`compact` 分支（`App.tsx:157`）只做静态阅读，窄屏下的触摸目标尺寸（多处 `text-[9px]` 按钮）未实测。
5. **未覆盖 `dist/` 产物与构建配置**：包体分析依据是"单 chunk 文件名"这一间接证据，未看 `vite.config.ts` 的 `manualChunks`。
6. **待验证项**：①`Workspace.tsx:110` 兜底 `addPanel` 在"多分组布局"下的实际落点（jsdom 中面板落在被销毁分组内，真实浏览器行为一致，但仅验证了逻辑层）；②`http.ts:200-206` Mock 分支忽略 signal 是否被现有测试依赖（若有测试依赖"Mock 下不取消"，修改需同步调整测试）。
