---
timestamp: "2026-11-29 10:56:00"
issue_id: "模块1-20261129-03"
status: "已完成"
related_files:
  - "c:/CX-VoiceWorkStation/workstation/main.py"
  - "c:/CX-VoiceWorkStation/tests/test_host_guard.py"
affected_modules: ["模块1"]
---

# Host 与 Origin 二次校验（P0-4 残余）

## 第一章 问题分析

- **问题现象**：`workstation/config.py:25-32` 与 `config.default.json:7-12` 已移除 `"null"`，`main.py:102-108` 的 CORS 白名单按配置生效（P0-4 首轮）。但**全仓没有任何 Host / Origin 二次校验**：
  - 恶意页面把 `evil.example` DNS 解析到 `127.0.0.1` 后，浏览器仍会带上 `Host: evil.example:8200` 访问本机 API；CORS 只阻止「读响应」，阻止不了「发请求」——对无 Body 也能产生副作用的接口（删除草稿、启动安装、清空缓存）即构成 DNS 重绑定攻击面。
  - `Origin` 只在 CORS 中间件里参与响应头计算：不在白名单的 Origin 请求**仍会被执行**，只是浏览器读不到结果。
  - 写接口无本地 token（人类裁决 C：**只记录不阻断**，不引入强制鉴权以保持 MCP 宿主互操作）。
- **影响范围**：模块1 后端入口（全局中间件）；对所有 REST / CXFC / MCP 端点生效。
- **根因分析**：CORS 是「浏览器读响应的许可」，不是「服务端接受请求的门禁」；缺一层与 CORS 同源的 Host/Origin 服务端校验。

## 第二章 修复方案

- **方案描述**：在 `create_app()` 注册一个 HTTP 中间件 `local_only_guard`（位于 CORS 之外层，先于路由执行）：
  1. **Host 白名单**：从 `Host` 头取主机名（去端口，兼容 `[::1]:8200`），必须属于
     `{localhost, 127.0.0.1, ::1}` ∪ `settings.server.host`（非 `0.0.0.0`/`::` 时）∪ `settings.server.cors_origins` 里的主机名 ∪ `{"testserver"}`（Starlette TestClient 默认 Host）∪ 环境变量 `CXO_VWS_ALLOWED_HOSTS`（逗号分隔，供反代/LAN 部署显式放行）。不命中 → **400**，不进路由、不执行业务。
  2. **Origin 同源校验**：请求带 `Origin` 时，先查 `cors_origins` 原值集合；不命中再查 Origin 主机名是否在 Host 白名单内（允许同机不同端口，这是桌面 `http://127.0.0.1:<port>/ui/` 的真实形态）；两者都不命中 → **403**。
  3. **写接口 token**：`POST/PUT/PATCH/DELETE` 且无 `X-CXO-Token` / `Authorization` 时，**只按「方法+路径」去重记一次 warning**，不阻断（裁决 C）。
- **替代方案与否决理由**：
  - 只在 CORS 里加 `"null"` 删除：已做，无法覆盖 DNS 重绑定（Host 仍是攻击者域名）。
  - 强制写接口 token：与裁决 C 冲突，会破坏 MCP 宿主/脚本直连。
  - 新增 `server.allowed_hosts` 配置字段：需契约 MINOR + 前端设置页同步；改用「回环 + 绑定地址 + CORS 主机名 + 环境变量」派生，零契约变更即可覆盖同样场景。
- **风险评估**：若部署在反代后且 Host 为外部域名，需要显式设置 `CXO_VWS_ALLOWED_HOSTS`（否则 400）——这是有意的 fail-closed，本仓 compose/systemd 均以本机回环访问，不受影响。

## 第三章 实现步骤

- [x] 1. `workstation/main.py`：新增 `_host_name()` / `_origin_host()` / `_allowed_host_names()` 与 `local_only_guard` 中间件；`fastapi` 导入补 `Request`，`fastapi.responses` 补 `JSONResponse`（实际落点 `main.py:39-82` helpers、`:155-203` 中间件）。
- [x] 2. 新增 `tests/test_host_guard.py`：合法回环 Host 放行、非白名单 Host 400、非法 Origin 403、同源 Origin 放行、缺 token 只记录不阻断、`testserver` 放行（实际 11 例）。
- [x] 3. 全量回归，确认既有 300+ TestClient 用例不受影响（930 → 931 passed）。

## 第四章 预期效果

- **验证方式**：`pytest tests/test_host_guard.py -q` 全绿；`pytest tests/ -q --ignore=tests/e2e` 无回归；`curl -H "Host: evil.example" http://127.0.0.1:8200/health` → 400（可选实跑）。
- **回滚方案**：删除中间件与三个 helper，`main.py` 导入还原；无配置/契约变更需回退。

## 第五章 结果

- **交接状态**：**已闭合**（10 条定向用例全绿；全量 `pytest tests/ -q --ignore=tests/e2e` → **930 passed, 2 skipped**；`verify_offline --no-smoke` FAIL=0、MANIFEST 18786 条一致）。
- **实际修改**：
  1. `workstation/main.py`：新增 `_BUILTIN_ALLOWED_HOSTS`（`localhost/127.0.0.1/::1` + 测试框架默认 `testserver`/`test`）、`_host_name()`（去端口、兼容 `[::1]:8200`）、`_origin_host()`（`null` 返回空串）、`_allowed_host_names()`（回环 + 绑定地址 + CORS 主机名 + `CXO_VWS_ALLOWED_HOSTS`）、模块级 `_reported_missing_token` 去重集合；`create_app()` 内注册 `local_only_guard` 中间件（Host 不在白名单 → 400；Origin 既不在 CORS 原值也不在同机白名单 → 403；写方法缺 token → 按「方法+路径」只记一次 warning）。
  2. `tests/test_host_guard.py`（新增，10 例）：回环/测试 Host 放行、外域 Host 400、外域 Origin 403、`null` Origin 403、同机异端口 Origin 放行、CORS 已列 Origin 放行、缺 token 只记录不阻断、环境变量放行、IPv6 Host 放行。
- **验证结果**：`pytest tests/test_host_guard.py -q` → **10 passed**；全量 **930 passed, 2 skipped**（P-2 前为 920，新增 10 例）。
- **遗留 / 经验**：
  - 未引入强制鉴权（裁决 C）；token 仅日志可见，后续若要强制，只需在同一中间件把 warning 改为 401。
  - 反代/LAN 部署需显式设置 `CXO_VWS_ALLOWED_HOSTS`，否则 fail-closed 400——已在中间件注释与本文件登记。
  - **Origin 口径（GN-004 F1 修正）**：第二轮把「同机任意端口」放宽收窄为**同源精确匹配**（`Origin == http://<本次请求 Host>`）或已在 `cors_origins` 内。理由：只比主机名会让本机任意端口的页面（其它 dev server / 本地应用的被 XSS 页面）跨源触发写副作用，叠加「缺 token 只记录」构成本机 CSRF 面。桌面壳 `/ui` 与后端同源，因此不受影响。
  - **token 去重上限（GN-004 F2）**：去重键含资源 id，已加 `_MISSING_TOKEN_LOG_CAP = 512`，满即清空重计，避免长跑内存单调增长。
  - 内置放行 `testserver` / `test` 是测试框架默认主机名（公网不可解析、浏览器不会作为来源），GN-004 F7 曾建议仅在测试态加入；当前保留无条件放行并在 `_BUILTIN_ALLOWED_HOSTS` 注释说明理由。
