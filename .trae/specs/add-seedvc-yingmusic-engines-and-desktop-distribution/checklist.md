# Checklist — SVC 多引擎 + 音色库 + 离线引擎包 + 完整桌面/服务分发

> 逐项验证后打勾；失败回对应 Task 修复并复验。证据统一落盘 `.trae/documents/`。
> `[ ]` 且带「未实跑」标注 = 已实现/已静态核对但无运行时证据，不计 PASS。

## 0. 三段交接

- (1) 工程过程：S0/S1 已闭合（7 方案 + 人类裁决 D1–D12）；T1–T11 已实现并各自留痕；T12 完成全量回归（后端/契约/迁移/离线/前端/Docker/桌面）；T13 完成文档；GN-004 阻断后完成修复轮（在线安装、桌面 E2E 缺口、`instance_id`、YingMusic 固定输出目录、enginepack 签名 fail-closed、config 1.2.0 联动），并重跑最终回归与前端三重闸门。
- (2) 交接状态：**A–L 可执行项已逐项验证**；Task 9.2b blockmap 差分已补实现（48/48 PASS）；契约 [V] 已由交付 [V] 确认（ASK-20261107-03）；未实跑项（Linux GUI、真实引擎联网安装/推理、Authenticode、systemd/NSSM 真实安装、`--clean-data`、真实 enginepack 物料、托盘点击自动化、干净机启动、开机自启注册表、首启向导自动化、compose up、Docker 最终源码重建）保留 `[ ]` 并标注原因，交付 [V] 已知悉；整体 **已闭合**（2026-11-08 交付 [V] 批准，ASK-20261108-01）。
- (3) 最终结果：最终证据 `.trae/documents/test_reports/svc_dist_20261107/`（`final_backend_pytest.log`、`final_frontend_{typecheck,unit,e2e,mock}.log`、`final_desktop_e2e.log`、`final_windows_*`、`final_linux_*`、`final_artifacts.txt`、`final_verify_migration.log`、`final_verify_offline.log`、`final_enginepack_pytest.log`，以及 T12 原始 `summary.json` 与 25 份日志）；修复 1 处真实缺陷（试听 500）、补齐 3 处测试缺口（A/B 成功路径、10ms 断言、YingMusic 非 wav 归一）、修复 1 处测试隔离（桌面 E2E 污染 config.json 与草稿提交污染 songs_dir）、**用最终代码重建交付安装包**；`instance_id` 握手改为硬断言并通过；未实跑项逐条登记，无伪 PASS。

## A. 引擎抽象与契约（Task 1）

- [x] `workstation/services/svc/` 有 base/registry/manifest/sovits 四模块，`SvcEngine` 协议含 `probe/list_models/infer`（另有 seedvc/yingmusic 适配器）
- [x] 所有 SVC 调用点（REST/pipeline/tool）都经 `registry.resolve_engine`；仅 `sovits.py` 内部实例化具体引擎（`grep SoVITSSVCInferer(` 仅 1 处命中）
- [x] `config.default.json` 含 `svc`/`voice_library`/`desktop`/`updater`/`enginepack` 段；默认引擎 `sovits_svc`
- [x] `sovits_svc` 旧段可读并作为兼容来源（`tests/test_svc_registry.py` 覆盖 legacy 设置与默认引擎）
- [x] `contracts/workstation-config.schema.json` 1.2.0，`config.default.json` 校验通过（`tests/test_config_contract.py`）
- [x] `contracts/voicews_protocols.pyi` 1.1.0，新增签名存在、旧签名未变、旧签名匹配测试仍通过（`tests/test_protocol_contract.py`）
- [x] 3 份新契约存在且 1.0.0：`voice-ref`、`svc-engine-manifest`、`enginepack-lock`；正反例测试通过（`test_voice_refs` / `test_svc_manifest` / `test_enginepack`）
- [x] 契约升级经 GN-004 + AskUserQuestion 授权并留痕（2026-11-07 交付 [V] 人类确认授权；请示 ASK-20261107-03，记录见 current-note「请示闭环」）
- [x] `tests/test_config_contract.py` 段清单含新增段并通过
- [x] `.gitignore` 排除引擎目录/权重/venv/engine.json/`dist/enginepacks/`/`*.enginepack`
- [x] 既有 `engines/demucs`、`engines/AudioSep` 未被删除或取消跟踪（`git ls-files` 仍在）
- [x] 注册表单测：未知引擎 400、未就绪 503、失败 502、超时 504（`test_svc_api` / `test_svc_registry`）

## B. Seed-VC（Task 2）

- [x] 命令构建正确（source/target/output/diffusion-steps/f0-condition/semi-tone-shift/checkpoint/fp16；`test_infer_builds_command_and_names_output` / `test_infer_adds_fp16_when_requested`）
- [x] 缺参考音色 → 400；路径越界被拒（`test_infer_requires_voice_reference` / `test_infer_rejects_audio_path_outside_whitelist` / `test_infer_rejects_unknown_voice_ref`）
- [x] checkpoint 缺失或 venv 不可执行 → `ready=false` 且 `reasons` 明确
- [x] `--dry-run` 输出计划；下载缓存与幂等重跑不重复下载（`--cache-dir` 用例）；失败非 0 且不写 ready（`test_online_install_failure_cleans_staging_and_writes_no_manifest`）
- [x] `git status` 无 `engines/seed-vc/`

## C. YingMusic-SVC（Task 3）

- [x] 从 `engine.json` 读取 `entry`/`args_template`，不硬编码 CLI
- [x] 缺必需占位符 → 未就绪且原因可读（`{audio}` / `{reference}`）
- [x] `--help` 预检缓存 60s，不加载权重
- [x] 安装插件写 `engine.json`（权重清单 + SHA256；`test_online_install_mocked_writes_manifest_with_real_commit`）
- [x] 固定输出目录：模板无 `{output}` 时从 `<entry 同级>/outputs` 收集最新音频并归一为 wav（`test_infer_collects_fixed_output_dir_without_output_placeholder`；无产物 → 502 可读）
- [x] `git status` 无 `engines/yingmusic-svc/`

## D. 音色库（Task 4）

- [x] 建卡后生成 `ref.wav`/`preview.wav`/`meta.json` 与 `index.json`
- [x] 参考音频归一化为 16-bit PCM mono 44.1k，时长 8–60s；越界拒绝
- [x] 音域画像复用 `vocal_analysis`，正弦波测试音高误差 < 1 半音
- [x] 质量分 0–100 + `issues[]`；标签/评分可写（`create_card(tags, rating)` 与 API 上传用例）
- [x] A/B 仅允许两个已就绪引擎；产物与评分落盘（新增成功路径用例 `test_ab_success_writes_files_job_and_ratings`：`ab/<job>/{A,B}.wav` + `job.json` + rating 回写）
- [x] 导出 `.cxvoice` 后再导入往返一致（id 冲突生成新 id 并标注来源）
- [x] 符号链接越界 → 400（用例存在）
- [x] 100 卡列表摘要 10ms 级（`test_list_summaries_100_cards_under_10ms`，断言 < 10ms，连续 3 次复跑通过）

## E. API / 流水线 / 工具面（Task 5）

- [x] `GET /api/svc/engines` 返回三引擎与 ready/reasons/models_count/install_hint/sdk_version
- [x] `GET /api/svc/engines/{id}/models` 对零样本引擎返回 checkpoints 与音色选项
- [x] `POST /api/svc/infer` 支持 engine/voice_ref_id/reference_audio_path/engine_params；缺省默认引擎
- [x] `GET /api/svc/diagnostics` 返回最近推理耗时/退出码/引擎版本
- [x] 旧 `/api/sovits-svc/infer|models` 响应形状与迁移前一致（`test_legacy_alias_paths_keep_response_shape`）
- [x] `song_pipeline`/`duet_pipeline` 接受新参数并在 params/steps 记录（`test_svc_pipeline`）
- [x] 合唱 `voice_ref_id_a`/`voice_ref_id_b` 与 `reference_audio_path_a`/`reference_audio_path_b` 分别生效；仅传单值时两路共用；旧 `model_a`/`model_b` 不变（`test_duet_pipeline_per_part_voice_refs` / `test_duet_pipeline_single_voice_ref_falls_back_to_both`）
- [x] `svc` 工具新增 `list_engines`；MCP 与 CXFC 同构；工具总数 18
- [x] `svc` 旧 action（`list_models`/`infer`）向后兼容用例通过
- [x] `_IMPLEMENTED_FUNCTIONS` 含 `list_svc_engines`/`svc_infer` 且匹配测试通过
- [x] 三引擎均未安装时作曲合成（不变声）仍成功（`test_song_pipeline_skips_without_model_or_reference`：`completed` + `svc skipped`）

## F. 前端（Task 6）

- [x] 翻唱/合成/合唱均有引擎选择器与就绪徽标；未就绪禁用 + 可复制安装命令（`engineSelect.test.tsx`、`duetPage.test.tsx`、E2E）
- [x] 零样本引擎使用音色卡选择器；可临时上传（E2E：上传后出现「音色卡 / 参考音频」、未选禁用、临时上传文案）
- [x] 音色库 Tab：列表/标签/试听/质量分/音域画像/A-B/导入导出（`voiceLibrary.test.tsx` + E2E）
- [x] 模型页按引擎分区 + 诊断信息（`modelsPage.test.tsx` + E2E）
- [x] Playwright E2E：切换引擎、未就绪提示、音色卡必填、A/B 入口（13 passed）
- [x] `VITE_MOCK=1` Mock 回归通过（26 files / 147 tests）
- [x] s0402 三重闸门证据落盘（本轮按 单测→E2E→Mock 顺序复跑：`final_frontend_unit.log` → `final_frontend_e2e.log` → `final_frontend_mock.log`）
- [x] `frontend/` 未引入 Electron API（`grep electron|window.bootstrap` 零命中）
- [x] `npm run typecheck` 0 错、`npm run test` 全绿、`npm run build` 成功（T12，dist 指纹可复现）

## G. 服务态分发（Task 7）

- [ ] `deploy/compose.yml` 可启动并映射 8200（未实跑 compose：T12 用等价的 `docker build` + `docker run -p 8299:8200` 验证；compose 文件仅静态核对）
- [x] `deploy/systemd/cx-voiceworkstation.service` 含 ExecStart/WorkingDirectory/Environment/Restart
- [x] `deploy/windows/install-service.ps1` 可用（NSSM 缺失给 `sc.exe` 手动指引，退出码 2；脚本静态核对）
- [x] Docker 实测：`/health` 200、`/ui/` 200、`/mcp` initialize 200（`docker_smoke.log`）
- [x] Docker 内 `/api/svc/engines` 三引擎（未装 ready=false）不 500（同口径 7/7 断言）
- [x] Docker 内音色库 API 可用；证据日志落盘（`/api/voice-refs` 200、未知 id preview 404）

## H. Windows 桌面壳（Task 8）

- [x] 单实例锁；关窗入托盘；托盘菜单含退出（单实例与关窗 E2E PASS；托盘菜单项静态核对，点击交互显式 SKIP）
- [ ] 开机自启开关生效（注册表）（实现存在并读取 `getLoginItemSettings`，未做运行时注册表断言）
- [x] 端口 8200–8210 自愈 + `/health` 实例标记握手（E2E：占用 8200 → 选 8201；`/health.instance_id === 桌面壳 instanceId`；pid 为本次 spawn 后代；`final_desktop_e2e.log`）
- [x] 崩溃退避重启（1/2/4/8s，60s 内 3 次熔断弹诊断）（E2E：DEGRADED→READY；熔断 DEAD 不再拉起）
- [x] 日志轮转 + 查看器 + 诊断包导出（脱敏）（E2E 直接调用 `lib/diagnostics`，密钥字段脱敏）
- [ ] 首启向导：环境体检 → 选引擎 → 镜像/设备 → 流式安装（可取消/续传）（`renderer/setup.*` 与安装器 IPC 已实现，未单独自动化）
- [x] Playwright-Electron 实测：窗口、`/health`、关窗入托盘、杀后端重启、端口占用、退出无残留（6 passed / 1 skipped）
- [ ] 无可用 Python 时显示可读错误，不白屏（`renderer/status.js` 渲染 `lastError`，未构造无 Python 环境实测）

## I. Windows 打包与更新（Task 9）

- [x] NSIS（单用户免管理员）与 portable zip 产物存在（最终重建：382,563,640 B / 381,649,352 B；`final_artifacts.txt`）
- [x] 交付包与最终代码一致：重建 `win-unpacked` 后实体核对 `resources/workstation/` 含 `instance_id`、YingMusic 收集、`resolve_path` 修复；打包态启动 READY + `/health` 200 + `instance_id` 相等（`final_windows_packaged_boot.log`）
- [ ] 内嵌裁剪运行时 + 离线 wheels，干净机可启动（打包态本机启动 PASS；无干净机实测）
- [x] 更新：stable/beta、清单验签、SHA256、blockmap 差分（`diff.algorithm=blockmap` 只下载 descriptor+patch、复用旧块重建、patch/descriptor 篡改与源版本不符拒绝；`npm run test:updater` 48/48 PASS，`final_windows_updater.log`）
- [x] 升级前备份/config 迁移；失败可回滚上一版本（更新器实测 48/48，`final_windows_updater.log`）
- [x] 签名不符时拒绝更新并提示（未配置公钥/签名不符均拒绝）
- [x] 更新/回滚/卸载已脚本化实测（本地更新源；卸载 7/7，证据落盘）
- [ ] 卸载默认保留数据；勾选后清理引擎/音色（默认保留实测 7/7 PASS；`--clean-data` 未实跑——会删除真实用户数据，未授权）

## J. Linux 桌面（Task 10）

- [x] electron-builder 配置 AppImage 与 deb，含 `.desktop` 与图标
- [x] 打包环境可用（WSL Node 24 或容器化 electron-builder），不得以 `--dir` 替代（最终重建 AppImage 109,606,184 B / deb 99,955,062 B）
- [x] `--appimage-extract` 与 `dpkg -c` 校验入口/图标/desktop（重建后 `final_linux_static_validation.log` RESULT=PASS）
- [x] `desktop-file-validate` 通过；`ldd` 结果已记录（容器内缺 18 个 GUI 库，deb Depends 已声明，未计失败）
- [x] 解释器链含 `python3` 并校验 3.13（`lib/python.js` 按平台分支并实跑探测 CPython 3.13）
- [x] 证据显式标注「GUI 未实跑（无 DISPLAY）」，不记 PASS

## K. enginepack 离线包（Task 11）

- [x] `build_enginepack.py` 产出 `.enginepack` + `INDEX.json` + `MANIFEST.sha256` + 签名 + `engine.lock.json`（synthetic 链路）
- [x] `verify_enginepack.py` 验签 + 包哈希 + 逐文件比对 lock
- [x] `install_svc_engine --offline --pack` 断网安装成功，`ready=true`（synthetic；`test_offline_install_synthetic_reports_ready`）
- [x] 篡改任一文件 → 非 0 退出且不写 ready
- [x] 分层 T0–T3 与 INDEX 一致；默认只发 T0+T1
- [x] 文件级差分包应用后哈希 = 目标整包
- [x] `git status` 无 enginepack 产物

## L. 回归、离线口径与文档（Task 12–13）

- [x] 后端 pytest 全量 PASS；契约 rubric PASS；`verify_migration` PASS（交付 venv 3.13：747 passed / 2 skipped；系统 3.14：748 passed / 1 skipped；`final_backend_pytest_venv313.log`、`final_backend_pytest.log`、`final_verify_migration.log`）
- [x] 前端 tsc/vitest/build/E2E/Mock PASS（最终复跑：0 错 / 147 / build 成功 / 13 E2E / 147 Mock）
- [x] Docker 服务态复跑 PASS（T12：7/7 断言，容器与镜像已清理）
- [x] Windows 桌面 Electron 复跑 PASS（最终复跑 6 passed / 1 skipped：窗口/READY+/health/单实例/端口自愈/崩溃重启/熔断/日志诊断/退出无残留；`instance_id` 严格相等；`final_desktop_e2e.log`）
- [x] enginepack 断网安装复跑 PASS（本轮 `tests/test_enginepack.py` 8 passed，`final_enginepack_pytest.log`）
- [x] `verify_offline.py`：已交付 enginepack 硬校验、未交付 WARN；dist/vendor 仍硬校验（最终复跑 PASS=8 WARN=1 FAIL=0 SKIP=1，`final_verify_offline.log`）
- [x] `summary.json` 齐备，未实跑项显式标注，无伪 PASS（`.trae/documents/test_reports/svc_dist_20261107/summary.json`）
- [x] README 覆盖三引擎/音色库/enginepack/三分发/更新卸载/许可归属/GPU 预期（章节已核对）
- [x] AGENTS 记录 `desktop/` 边界、manifest 契约、Electron 覆盖范围、enginepack 不入 git
- [x] 安全边界：无鉴权、默认回环、更新验签、路径白名单（README 安全边界 + 越界/符号链接用例）
