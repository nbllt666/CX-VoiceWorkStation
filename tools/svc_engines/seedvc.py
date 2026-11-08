"""Seed-VC 安装插件（固定 repo / commit / 权重声明 / CLI 参数模板）。

固定 pin 来源（2026-11-07 解析，安装器不再接受占位 commit）：

- repo `Plachtaa/seed-vc` 默认分支 HEAD：
  `51383efd921027683c89e5348211d93ff12ac2a8`
  （`git ls-remote https://github.com/Plachtaa/seed-vc HEAD` 与
  GitHub API `repos/Plachtaa/Seed-VC/commits/main` 一致）。
- 权重仓 `Plachta/Seed-VC` revision（HF API `sha`）：
  `257283f9f41585055e8f858fba4fd044e5caed6e`；SVC 44.1kHz 模型
  `DiT_seed_v2_uvit_whisper_base_f0_44k_bigvgan_pruned_ft_ema.pth`
  （sha256 `883d19be…b163f9`，820 MB）。

实际联网动作由 ``tools/svc_engines/base.py`` 的通用执行器完成；本模块只声明
元数据，``install()`` 直接复用基类实现。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from .base import EnginePlugin, WeightSpec

SEEDVC_DISPLAY_NAME = "Seed-VC"
SEEDVC_DIR_NAME = "seed-vc"
SEEDVC_REPO_URL = "https://github.com/Plachtaa/seed-vc"
SEEDVC_COMMIT = "51383efd921027683c89e5348211d93ff12ac2a8"

HF_REPO_ID = "Plachta/Seed-VC"
HF_REVISION = "257283f9f41585055e8f858fba4fd044e5caed6e"
CHECKPOINT_FILENAME = "DiT_seed_v2_uvit_whisper_base_f0_44k_bigvgan_pruned_ft_ema.pth"
CHECKPOINT_SHA256 = "883d19be9fe9c4bb2dce30d545cd77e5ed2b6326c7ed1c4d9a7ce8e555b163f9"
CHECKPOINT_RELATIVE_PATH = f"engines/{SEEDVC_DIR_NAME}/checkpoints/{CHECKPOINT_FILENAME}"

# 占位符由适配器渲染：source/target/output/diffusion_steps/f0_condition/
# semi_tone_shift/checkpoint；--fp16 为可选开关，不进入模板。
ARGS_TEMPLATE = [
    "--source",
    "{source}",
    "--target",
    "{target}",
    "--output",
    "{output}",
    "--diffusion-steps",
    "{diffusion_steps}",
    "--f0-condition",
    "{f0_condition}",
    "--semi-tone-shift",
    "{semi_tone_shift}",
    "--checkpoint",
    "{checkpoint}",
]


class SeedVCPlugin(EnginePlugin):
    """Seed-VC 安装插件。"""

    engine_id = "seedvc"
    display_name = SEEDVC_DISPLAY_NAME
    kind = "zero_shot"
    dir_name = SEEDVC_DIR_NAME
    repo_url = SEEDVC_REPO_URL
    commit = SEEDVC_COMMIT
    weights = [
        WeightSpec(
            id="checkpoint",
            revision=HF_REVISION,
            path=CHECKPOINT_RELATIVE_PATH,
            sha256=CHECKPOINT_SHA256,
            repo_id=HF_REPO_ID,
        )
    ]
    entry_hint = "inference.py"
    args_template = ARGS_TEMPLATE

    def build_plan(
        self,
        *,
        engine_dir: Path,
        device: str,
        mirror: str,
        cache_dir: Path,
        torch_index: str | None = None,
        offline_pack: str | None = None,
    ) -> dict[str, Any]:
        """在基类计划上显式化 pip 步骤与权重来源（仍无任何副作用/联网）。"""
        plan = super().build_plan(
            engine_dir=engine_dir,
            device=device,
            mirror=mirror,
            cache_dir=cache_dir,
            torch_index=torch_index,
            offline_pack=offline_pack,
        )
        plan["steps"][3] = "pip install -r requirements.txt（可选 --torch-index 作为 extra-index）"
        plan.setdefault("notes", []).append(
            f"权重来源: huggingface.co/{HF_REPO_ID}@"
            f"{HF_REVISION}/{CHECKPOINT_FILENAME}（sha256 已固定）"
        )
        return plan


PLUGIN = SeedVCPlugin()
