"""YingMusic-SVC 安装插件：仓库 / 固定 commit / 权重 / 入口与参数模板。

固定 pin 来源（2026-11-07 解析）：

- 官方仓库为 `GiantAILab/YingMusic-SVC`（原任务书写的 `ASLP-lab/YingMusic-SVC`
  在 GitHub 与 HuggingFace 均 404，已按官方 README / 论文链接更正）。
  默认分支 HEAD：`4974a80c6044c4557059548409379f6365129f88`。
- 权重仓 `GiantAILab/YingMusic-SVC` revision（HF API `sha`）：
  `da6b73938afeb7ede4c8d93ef007af2abb04ef49`；主模型
  `YingMusic-SVC-full.pt`（sha256 `8e4b83e1…7c6054`，731 MB）。
- 推理入口：`my_inference.py`（仓库 README 的 `bash my_infer.sh` 调用它）。

注意：``my_inference.py`` 的真实 CLI 为
``--source/--target/--diffusion-steps/--checkpoint/--expname/--cuda/--fp16``，
产物目录固定为 ``./outputs``（``--expname`` 与它拼成 ``outputs/<expname>``），
没有 ``--output`` 参数。``--checkpoint``/``--config``/``--expname``/``--cuda``/
``--fp16`` 在 argparse 中**均无默认值**，缺任一项都会在启动阶段崩溃，因此模板
必须显式传入；``{checkpoint}``/``{config}``/``{cuda}``/``{fp16}`` 由适配器按
清单与配置渲染（见 ``workstation/services/svc/yingmusic.py``）。
``--expname .`` 让产物落在 ``outputs/`` 顶层，适配器据此做基线快照收集并归一为 wav。

实际联网动作由 ``tools/svc_engines/base.py`` 的通用执行器完成；本模块只声明
元数据，``install()`` 直接复用基类实现。
"""
from __future__ import annotations

from typing import Any

try:
    from tools.svc_engines.base import EnginePlugin, WeightSpec
except ImportError:  # 以脚本方式运行（python tools/install_svc_engine.py）
    from svc_engines.base import EnginePlugin, WeightSpec

# 仓库固定引用（40 位 commit；不接受分支名/全零占位）。联网安装时安装器校验并回写。
YINGMUSIC_REPO_URL = "https://github.com/GiantAILab/YingMusic-SVC"
YINGMUSIC_REPO_COMMIT = "4974a80c6044c4557059548409379f6365129f88"

# HuggingFace 权重仓与固定 revision（HF API 解析到 commit hash）。
YINGMUSIC_HF_REPO = "GiantAILab/YingMusic-SVC"
YINGMUSIC_HF_REVISION = "da6b73938afeb7ede4c8d93ef007af2abb04ef49"
YINGMUSIC_CHECKPOINT_FILENAME = "YingMusic-SVC-full.pt"
YINGMUSIC_CHECKPOINT_SHA256 = "8e4b83e18669b046be79e7c6a979ad33f162d2a75c40213d998ad5687d7c6054"

# 默认入口：仓库实际推理入口（不存在 infer.py / inference.py）。
YINGMUSIC_ENTRY_HINT = "my_inference.py"

# 默认参数模板：真实 CLI 无 --output/--transpose。--checkpoint/--config/--expname/
# --cuda/--fp16 在 argparse 中无默认值（缺一项即崩），必须显式给出；其中
# {checkpoint}/{config}/{cuda}/{fp16} 由适配器渲染，--expname . 使产物落在 outputs/ 顶层。
YINGMUSIC_ARGS_TEMPLATE: list[str] = [
    "--source",
    "{audio}",
    "--target",
    "{reference}",
    "--checkpoint",
    "{checkpoint}",
    "--config",
    "{config}",
    "--expname",
    ".",
    "--cuda",
    "{cuda}",
    "--fp16",
    "{fp16}",
]

# 权重声明：路径为安装后落盘位置。
YINGMUSIC_WEIGHTS: list[WeightSpec] = [
    WeightSpec(
        id="yingmusic-svc",
        revision=YINGMUSIC_HF_REVISION,
        path=f"engines/yingmusic-svc/checkpoints/{YINGMUSIC_CHECKPOINT_FILENAME}",
        sha256=YINGMUSIC_CHECKPOINT_SHA256,
        repo_id=YINGMUSIC_HF_REPO,
    )
]


class YingMusicPlugin(EnginePlugin):
    """YingMusic-SVC 安装插件（真实 pin + manifest 元数据）。"""

    engine_id = "yingmusic"
    display_name = "YingMusic-SVC"
    kind = "zero_shot"
    dir_name = "yingmusic-svc"
    repo_url = YINGMUSIC_REPO_URL
    commit = YINGMUSIC_REPO_COMMIT
    weights = YINGMUSIC_WEIGHTS
    entry_hint = YINGMUSIC_ENTRY_HINT
    args_template = list(YINGMUSIC_ARGS_TEMPLATE)
    output_dir_hint = "outputs"

    def build_plan(self, **kwargs: Any) -> dict[str, Any]:
        """在基类计划上追加权重仓与入口说明。"""
        plan = super().build_plan(**kwargs)
        plan["weights_repo"] = {
            "provider": "huggingface",
            "repo": YINGMUSIC_HF_REPO,
            "revision": YINGMUSIC_HF_REVISION,
        }
        plan.setdefault("notes", []).append(
            f"入口: {YINGMUSIC_ENTRY_HINT}；权重 "
            f"{YINGMUSIC_CHECKPOINT_FILENAME}（sha256 已固定）"
        )
        plan["notes"].append(
            "真实 CLI 无 --output/--transpose；模板显式传 --checkpoint/--config/"
            "--expname . /--cuda/--fp16（argparse 无默认值），适配器从 outputs 收集产物并归一为 wav"
        )
        return plan


PLUGIN = YingMusicPlugin()
