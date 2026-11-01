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
