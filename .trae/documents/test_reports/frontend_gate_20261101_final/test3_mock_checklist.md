# Test3 Mock 回归清单（s0402）

- [x] `VITE_MOCK=1` 下 24 个测试文件 / 138 条用例全部通过（见 `test3_mock.log`）
- [x] 7 页壳在 Mock 模式可离线渲染（App 壳测试 + Playwright shell.spec）
- [x] T8/T9 页面 Mock 数据链路：画像列表、分离未就绪、协议调用记录、设置运行信息
- [x] T6/T7 Mock 链路：草稿库、任务中心、歌曲库、导出条件
- [x] T11 时间线 Mock 链路：项目模型、切割/淡入淡出、混音轮询状态机
- [x] 无外网请求依赖：离线 dist 外链扫描 PASS（`verify_offline.py`）
