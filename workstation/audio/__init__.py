"""音频渲染工具域（Task 10）。

- ``timeline_mixer``：按工程 tracks/clips 时间线混音导出 WAV
  （优先 ffmpeg filter_complex，失败回退 numpy/soundfile）。
"""
