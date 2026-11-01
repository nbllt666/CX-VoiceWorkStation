# vendor/python-3.13 — 可移植 Python 运行时：未随仓提供

## 状态：WARN（缺失，需外部 3.13 解释器）

本目录**没有** `python.exe`。`tools/verify_offline.py` 会把「Python 运行时缺失」列为 WARN，
不阻断其余硬校验。

## 为什么没有复制

`C:\CX-O\py311` 是一个 **venv**，其 `pyvenv.cfg` 内容为：

```ini
home = C:\ProgramData\Anaconda3
include-system-site-packages = false
version = 3.13.9
executable = C:\ProgramData\anaconda3\python.exe
```

venv 不含解释器本体（`python.exe` 只是转发到 `home` 的 shim），脱离
`C:\ProgramData\Anaconda3` 复制到本项目后无法启动，因此**不具备可移植性**。
按 Task 13 约定（「不要复制整个 C:\CX-O」），本目录只保留本说明，不复制 venv。

## 断网环境如何补齐（任选其一）

1. **完整安装器**：从 python.org 下载 `python-3.13.x-amd64.exe`，安装时勾选
   *Install for all users* 与 *Precompile standard library*，然后
   `py -3.13 -m venv .venv`。
2. **嵌入式 zip（可移植）**：下载 `python-3.13.x-embed-amd64.zip`，解压为
   `vendor/python-3.13/`，得到 `python.exe`；注意 embeddable 发行版默认不带
   `pip`/`venv`，需先启用 `python313._pth` 里的 `import site` 并通过
   `get-pip.py` 安装 pip（`get-pip.py` 亦需离线携带）。
3. **本机已有 3.13**：`install-offline.bat` 会自动按
   `vendor/python-3.13/python.exe` → `py -3.13` → `C:\CX-O\py311\Scripts\python.exe`
   → `python` 的顺序探测，并要求版本 ≥ 3.13。

## 与 wheelhouse 的对应关系

`vendor/wheelhouse/` 中的二进制 wheel 全部为 `cp313-win_amd64`（如
`numpy-*.cp313-cp313-win_amd64.whl`、`llvmlite-*.cp313-cp313-win_amd64.whl`），
因此解释器必须是 **CPython 3.13 / Windows x86_64**，版本过低会因 ABI 不匹配而无法安装。
