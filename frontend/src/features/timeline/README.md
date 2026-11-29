# features/timeline — T11 音频时间线

## 挂载（由主线程执行）

本模块**不修改** `App`、路由、`pages/ComposePage.tsx`、`app/layout/*`，主线程任选一种挂载方式：

### 方案 A：ComposePage 固定逃生布局追加一段

```tsx
// frontend/src/pages/ComposePage.tsx
import { AudioTimelinePanel } from '@/features/timeline'

// 在 TaskPanel 之前/之后追加：
<div className="min-h-[420px] shrink-0 overflow-hidden rounded-lg border border-border">
  <AudioTimelinePanel />
</div>
```

### 方案 B：注册为 dockview 面板

1. `frontend/src/app/layout/preset.ts`：`PANEL_IDS` 增加 `timeline: 'vws-timeline'`；
2. `frontend/src/app/layout/Workspace.tsx`：`COMPONENTS` 增加 `timeline: AudioTimelinePanel`（从 `@/features/timeline` 导入）；
3. 在 `applyDefaultPreset` 中按需 `api.addPanel({ id: 'vws-timeline', component: 'timeline', title: '时间线', ... })`；
4. 语言切换的 `panels` 数组若需同步标题，追加对应 `[PANEL_IDS.timeline, '时间线']`。

## 契约与端点

- 工程契约：`contracts/audio-project.schema.json` 1.0.0（`title/type/trim_in/trim_out/assets`）。
- 工程 CRUD / 素材上传 / mixdown：`POST /api/projects/{id}/assets`（multipart `file` 或 `song_id`）；
- 混音：`POST /api/projects/{id}/mixdown` → `GET /api/projects/{id}/mixdown/{task_id}`（轮询）；
- 播放：`GET /api/audio-files/projects/{projectId}/{asset.path}`；
- 波形：`GET /api/audio-files/projects/{projectId}/{asset.path}/peaks`。

## 约束

- 共享 `src/api/types.ts` / `src/api/projects.ts` 仍保留 T5 草案 DTO（`name/kind/duration`），本模块自带契约对齐封装，未改动共享文件。
- 文案为中文常量（未新增 i18n key，避免触碰共享 i18n 文件）。

## 行为约定（2026-11-29 修复后）

- **保存串行化**：`saveProject` 单飞 + 合并（同一时刻只有一个 PUT 在飞；在飞期间的新改动会在本轮结束后再存一次）。
  响应落地时比对「请求前工程引用」，本地已变则**只同步 `updated_at`**，不回退 `tracks/assets`、不清 `dirty`。
- **撤销栈**：仅覆盖「在播放头切割 / 删除片段 / 删除轨道」，深度 `MAX_UNDO_DEPTH = 10`，无重做。
  入口：编辑器工具栏「撤销」。快捷键 `Ctrl/Cmd+Z` **只在编辑器 `section` 内生效**（不挂全局，避免抢作曲侧草稿的撤销）。
  快照按引用保存——前提是 `model.ts` 全部为不可变更新；若改为原地修改必须换成深拷贝。
- **切换工程保护**：`requestOpenProject` 在 `dirty` 时挂起并弹确认（保存并切换 / 放弃修改并切换 / 取消）；
  `AudioTimelinePanel` 在 `dirty` 时注册 `beforeunload`。
- **本地监听**：先 `Promise.all` 预载全部素材，再统一取 `startAt = currentTime + PLAY_PREROLL_SECONDS`；
  淡变包络原点按「本次起播的片内偏移」重算；所有 source 挂 `onended`，全部结束（或墙钟兜底到期）回调 `onEnded`。
- **录音停止**：`onstop` / `onerror` / 同步抛错 / `stopTimeoutMs`（默认 8000ms）四路任一先到即结算，
  已采集到数据就一定返回录音；UI 侧 `sessionRef` 保留到 `stop()` 结算之后。
