# Test3 Mock 回归清单（T11 音频时间线）

- [x] 单测环境默认 `VITE_MOCK=1`（`frontend/src/tests/setup.ts`），所有组件测试走 Mock 请求层。
- [x] `TimelineEditor` 在 Mock 下渲染：`GET /api/projects` 列表、`GET /api/audio-files/projects/{id}/assets/*.wav/peaks` 峰值。
- [x] `POST /api/projects` 旧 Mock DTO（`name`、无 `assets/tracks`）已被本方 `normalizeProject` 兜底，避免渲染崩溃。
- [x] 素材上传、工程 PUT、混音轮询、录音降级使用注入式 fake API 覆盖（不依赖 Mock 网络，确定性更强）。
- [ ] 共享 Mock 未覆盖工程详情/编辑端点：
  - `GET /api/projects/{id}` → 404（Mock 无工程数据）
  - `PUT /api/projects/{id}` → 404（`handleMockRequest` 未实现 PUT）
  - `POST /api/projects/{id}/assets`、`POST /api/projects/{id}/mixdown` → 404
  - 影响：Mock 模式下无法端到端演练“导入→剪辑→保存→混音”，仅真实后端可验证。
- [ ] 共享 Mock 的 `POST /api/projects` 返回形状仍是 T5 草案，建议主线程与 T5/T12 一起修正（本任务未改共享文件）。

结论：**PARTIAL**（Mock 渲染路径与归一化已覆盖；工程写入/混音 Mock 缺口需主线程补齐）。
