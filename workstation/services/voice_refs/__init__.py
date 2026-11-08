"""音色库（VoiceRef Card）后端。

模块分工：
- ``store``：CRUD、index.json 摘要、路径白名单、导入导出；
- ``analyze``：参考音频归一化（16-bit PCM mono 44.1k，8–60s）、画像/质量指标、试听片段；
- ``quality``：0–100 质量分 + issues（纯函数）；
- ``recommend``：音域区间距离 + 移调成本建议（纯函数）；
- ``abtest``：经 SVC 注册表的双引擎 A/B 与评分回写。
"""
from __future__ import annotations

from workstation.services.voice_refs import analyze, quality, recommend, store

__all__ = ["analyze", "quality", "recommend", "store"]
