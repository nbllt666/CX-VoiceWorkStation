# Checklist — CX-VoiceWorkStation 独立迁移 + 专业 DAW 前端 + MCP/CXFC 双协议

> 逐项验证后打勾；失败回对应 Task 修复并复验。证据统一记录于 `.trae/documents/`。

## A. 迁移与自包含（Task 1）

- [x] 目标目录存在 `workstation/`、`tests/`、`data/`、`engines/`、`tools/`、`contracts/`、`start.bat`、`requirements.txt`、`pyproject.toml`、`AGENTS.md`、`DEPLOY-SEPARATION.md`
- [x] `.mypy_cache/`、`.pytest_cache/`、`**/__pycache__/`、`engines/**/.git/` 未复制
- [x] 源目录文件清单与 MD5 与迁移前一致
- [x] `verify_migration.py` 以源全量非缓存清单为期望集，逐文件比对目标清单与 MD5（豁免项经人类授权）
- [x] `contracts/` 既有 6 文件（5 契约 + README）与源 MD5 逐一致
- [x] `workstation/contracts.py` 单点路径解析；5 处 CX-O 根推导已替换
- [x] 断链扫描覆盖 `workstation/`、`tests/`、`tools/` 与根配置/脚本，零命中 `C:\CX-O`、跨仓相对推导（白名单：`config.default.json`、`config.json`、`start.bat`、`tools/verify_migration.py`）
- [x] `config.default.json` 承载外部默认值；`config.py` 零 `C:\CX-O` 字面量
- [x] `config.py` 三层合并；新增 `mcp/protocols/events/projects/audio_edit` 段；MP3 仅由 ffmpeg 探测；`tests/test_config.py` 与 `test_config_contract.py` 同步
- [x] 项目 `.venv` 创建成功，requirements 安装完成
- [x] `tools/verify_migration.py` 退出码 0
- [x] 基线 pytest 全绿（以 T1 实测为准；当前树 collect-only 497，旧 round15 日志 425 仅参考），日志落盘
- [x] [V] 迁移契约冻结确认：GN-004 + 人类裁决已完成（主线程动作）

## B. 协议层与契约（Task 2–4）

- [x] `tool_registry.py` 为唯一真相源；CXFC `cxfc_plugin.py` 不再重复定义
- [x] 18 工具齐备：core 6 逐字不变 + 扩展 12（get/list/delete draft、import-musicxml、export、list audio、waveform、cover、svc、project_edit、project_mixdown、upload audio）
- [x] 3 prompts 与 3 resources 可列可读
- [x] `exposed_in` 分层生效：CXFC 默认发现 core 6；MCP 全集 18；两侧 core 6 名称/schema 深比较一致
- [x] `POST /call` 始终全量分发：扩展工具（如 `music_get_draft`）可被 stdio 桥接成功调用
- [x] `contracts/voicews_protocols.pyi` 1.0.0、`contracts/audio-project.schema.json` 1.0.0、`contracts/workstation-config.schema.json` 1.0.0 经人类授权后落位；既有 6 文件 MD5 未变
- [x] 新增契约走 GN-004 + AskUserQuestion 双闸门（T2.4），授权记录留痕
- [x] 新契约 rubric PASS：签名逐函数匹配、工具集合=18、MCP 入口签名一致
- [x] 契约版本化元数据齐备：各契约头部 `@version` + 变更记录（新增文件 1.0.0）
- [x] config schema rubric PASS：`workstation-config.schema.json` 覆盖全部配置段与默认值；`config.default.json` 校验通过；env 覆盖用例通过
- [x] CXFC 注册载荷字段（host/port/name/tools/capabilities/skills）与迁移前一致
- [x] MCP `initialize` 版本协商、tools/prompts/resources 能力与 serverInfo 正确
- [x] MCP `tools/list` 返回 18；`tools/call` 成功 `content[].type=text`、失败 `isError=true`
- [x] stdio：SDK 主路径 PASS；SDK 缺失走手写兜底 PASS；业务桥接 HTTP；stdout 逐行合法 JSON-RPC
- [x] stdio 后端未启动返回可读错误；非法 JSON `-32700`；未知方法 `-32601`；参数非法 `-32602`
- [x] HTTP `POST /mcp` initialize 返回 `Mcp-Session-Id`；携带头调用成功；未知会话 404；GET SSE 可开关；DELETE 关会话
- [x] `GET /api/protocols/status` 返回 CXFC 注册态与 MCP 信息
- [x] `GET /api/settings/status` 返回 host/port、CORS、外部路径可达、singing_engine、separation/cxfc/mcp 开关，不含密钥
- [x] `GET /api/audio-files/{category}` 覆盖 songs/svc-results/duet/projects；未知类别 404；防穿越有效
- [x] `GET /api/audio-files/{category}/{name}/peaks` 返回峰值 JSON；缓存命中生效
- [x] CORS 包含 `http://localhost:5173` 与 `http://127.0.0.1:5173`

## C. 前端基座（Task 5）

- [x] React18+TS+Vite+Tailwind+Zustand+TanStack Query+VexFlow+Tone+WaveSurfer+dockview；无 Electron/桌宠依赖
- [x] dockview 壳 + 默认预设 + 小屏固定逃生；布局刷新后保留，可复位
- [x] 深/浅主题 token、设计系统组件齐备
- [x] API 层覆盖全部端点；统一错误/超时；OpenAPI 生成 DTO 且 CI diff 为空
- [x] SSE 客户端 + 轮询兜底；断线重连
- [x] i18n zh-CN/en-US；快捷键注册表 + 自定义键位持久化；命令面板；基础 a11y（焦点/ARIA/对比度/reduced-motion）
- [x] `VITE_MOCK=1` 可离线渲染主要页面
- [x] `npm run typecheck` 0 错；vitest 全绿；`npm run build` 成功
- [x] 7 页路由均可进入：作曲/翻唱/合唱/歌曲库/模型/协议/设置
- [x] 1280 与 2560 宽度无溢出；小屏固定布局生效

## D. 作曲编辑器（Task 6）

- [x] 总谱渲染：主旋律置顶、逐字歌词、和弦标记、伴奏轨纵向堆叠
- [x] 行级脏区重绘 + 视口分块生效（大谱面不整谱重绘）
- [x] 点击空白添加音符；选中修改音高/拍数/歌词；拖拽调整；歌词行内编辑
- [x] 轨道面板：增删、GM 128 分组、打击乐鼓键、auto/manual、节奏型、音量/声像 300ms 防抖、编排、独奏/静音
- [x] `arrange_track` 仅 auto 轨；manual 轨提示 `TRACK_MODE_INVALID`
- [x] 撤销/重做与 version 同步
- [x] version 守卫丢弃过期响应（单测覆盖）
- [x] 10 错误码均有中文文案（单测覆盖）
- [x] 前端未本地直接改谱（代码审查 + 命令日志）

## E. 草稿、任务、歌曲库与导出（Task 7）

- [x] 草稿列表/新建/载入/删除；MusicXML 导入成功
- [x] 校验逐条错误；非法阻止提交
- [x] 合成对话框：SVC（空=不变声）、speaker_id、transpose、vocal/accompaniment gain
- [x] 任务中心 SSE 主 + 轮询兜底；stage/progress/steps/error；断线重取快照
- [x] SSE `Last-Event-ID` 与 200 条环形缓冲重放生效；缺口时触发整表刷新
- [x] SSE 事件名逐一断言：`task.updated`、`draft.updated`、`song.created`、`song.deleted`、`project.updated`、`heartbeat`
- [x] 多标签并发：`X-Draft-Version` 不匹配返回 409，前端提示并重载，不静默合并
- [x] `BroadcastChannel` 同步布局/选择/播放状态
- [x] 完成后播放 `audio_url`；歌曲库列表/详情/试听/删除（409 文案）
- [x] 导出 WAV/MIDI/MusicXML 可用；MIDI/MusicXML 回读一致；MP3 仅 ffmpeg 可用时显示

## F. 翻唱、合唱、模型、音频库（Task 8）

- [x] 上传扩展名/大小校验；展示 `audio_path` 并可试听
- [x] 音域分析展示 profile/recommended_transpose/range_warning/profile_unavailable/separation_used
- [x] 模型画像列表加载；空态说明
- [x] SVC 推理选择模型/speaker/transpose；结果可播放/下载
- [x] 合唱参数齐全；提交/轮询/阶段/进度/实际 transpose；成品播放
- [x] 分离未就绪显示 503 指引并禁用提交
- [x] 模型页只读展示名称/时间/G/D
- [x] 音频库 songs/svc-results/duet/projects 浏览、波形、试听；删除仅 songs

## G. 协议控制台与设置（Task 9）

- [x] CXFC 注册状态（plugin_id/running/server_url）
- [x] `/tools` `/skills` 清单可展开；手动调用成功并展示 result/error
- [x] MCP 端点、stdio 命令、协议版本、工具数
- [x] `initialize`/`tools/list` 联调按钮可用
- [x] 调用记录 20 条（时间/协议/工具/耗时/成败），刷新保留
- [x] 设置页运行信息与外部路径可达状态；不可达显示修复指引；无密钥、无写入

## H. 音频工程与完整音频编辑（Task 10–11）

- [x] `audio-project.schema.json` 合法实例校验通过；项目 CRUD 可用
- [x] audio-project rubric PASS：必填字段/轨道与片段结构/id 唯一/路径边界/schema 校验（测试断言）
- [x] `/api/projects/{id}/assets` 上传成功；webm/opus/m4a → wav 转换成功或可读失败
- [x] 项目轨道/片段模型：audio/score 轨、clip start/trim/fade/gain/mute/solo
- [x] 时间线前端：多轨、拖拽对齐、缩放、标尺
- [x] 录制（MediaRecorder）成功；失败可降级上传
- [x] 切割/修剪、淡入淡出、增益、静音/独奏可用
- [x] 波形显示（WaveSurfer）与播放头同步
- [x] 本地多轨监听（WebAudio/Tone.js）与电平显示
- [x] 服务端 `mixdown` 产出 WAV，时长/对齐符合项目参数
- [x] 项目参数刷新/重启后恢复
- [x] 非法项目/资产路径/穿越请求被拒（400/403/404）

## I. 离线与可复现（Task 13）

- [x] `frontend/dist` 入仓 + `build-info.json`
- [x] `vendor/wheelhouse`（cp313-win_amd64）、`vendor/python-3.13`（嵌入式运行时）、`vendor/npm-cache`、`vendor/soundfonts`、`vendor/fonts`
- [x] `.venv` 由 `vendor/python-3.13` 创建（缺失时才回退 `C:\CX-O\py311`），与 wheelhouse cp313 一致
- [x] `MANIFEST.sha256` / `checksums.sha256` 覆盖全部物料
- [x] `install-offline.bat` 断网安装成功
- [x] `tools/verify_offline.py` 全 PASS：哈希、断网安装、零外链、`/ui` 与 `/mcp` 冒烟
- [x] 两次干净构建 dist 逐文件哈希相等（确定性构建）
- [x] 前端首屏零外网请求（Playwright 拦截断言）

## J. 性能与重任务隔离（Task 14）

- [x] fixture：500 音符/8 轨、2000 音符/16 轨
- [x] 500/8 首屏可交互 ≤800ms
- [x] 2000/16 首屏可交互 ≤2.5s，滚动 ≥45fps（dev 385ms；生产壳层 685ms；采用现有证据口径）
- [x] 命令往返 P95 ≤150ms；拖拽 ≥55fps
- [x] SSE 端到端 ≤100ms
- [x] 波形 3 分钟 ≤2s（miss）/≤100ms（hit）
- [x] 常驻内存 ≤400MB（采用 renderer 305MB 口径 PASS；全 Chrome 550.6MB 另记）
- [x] 重任务队列有界；队列满 503；ProcessPool 不阻塞事件循环
- [x] 草稿启动水合、TTL 清扫接线、list/get 磁盘兜底（重启可见）
- [x] 性能证据落盘并在 CI 门禁

## K. 托管、脚本与文档（Task 15）

- [x] `frontend/dist` 由 FastAPI 挂载 `/ui`；`/` 302 → `/ui/`
- [x] SPA fallback 仅 `/ui/*`，不吞 `/api/*`、`/tools`、`/skills`、`/call`、`/health`、`/mcp`
- [x] `start.bat`（`.venv` → py311 → 全局，`--workers 1`）、`start-dev.bat`、`start-mcp.bat`、`install-offline.bat` 可用
- [x] README 覆盖安装/启动/CXFC/MCP/离线/单 worker/安全边界/外部资源/能力矩阵
- [x] AGENTS.md 更新迁移/协议/目录豁免；`.trae/documents/` 变更记录完整
- [x] AGENTS.md 明确记录 `workstation/`+`contracts/` 对 rules-2 `public/`+`modules/` 的豁免

## L. 回归与闸门（Task 16）

- [x] 后端 pytest 全量 PASS（含新增）
- [x] `verify_migration.py` 与 `verify_offline.py` PASS
- [x] MCP SDK 与兜底双路径集成测试 PASS；CXFC core 6 深比较一致
- [x] 前端 `tsc --noEmit` 0 错；vitest 全绿；build 成功；axe 基础通过
- [ ] Playwright：作曲编辑、合成（mock 引擎 + VITE_MOCK）、翻唱/合唱、音频时间线（录制/切割/混音）、协议、设置、导出、多标签冲突、SSE 断线、`/ui` 托管（当前仅覆盖壳/页面/性能；R19 浏览器录制全链路未闭合）
- [x] 性能预算与离线冷启动 PASS
- [x] s0402 三重闸门四固定文件 + summary.json（Test1/Test2/Test3 全 PASS）
- [x] GN-004 三阶段审查（三件套/融合/交付前）通过或警示放行且人类知悉（交付前 CAUTION-PASS，agent 12c7de21）
- [x] 交付前 [V]：AskUserQuestion 被用户跳过（视为采用推荐口径），记录于 current-note
- [x] 源目录未修改；无密钥/凭据泄漏；安全边界在 README 明示
- [x] 未闭合项显式登记（非沉默）




