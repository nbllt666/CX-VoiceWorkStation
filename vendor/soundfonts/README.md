# vendor/soundfonts — SoundFont(.sf2) 资源：暂缺（目录占位）

## 现状

伴奏渲染链路（`workstation/music/accompaniment.py`）调用外部 `fluidsynth`，
需要一份 General MIDI `.sf2`：

```bat
fluidsynth -ni -F <out.wav> -r 44100 <soundfont.sf2> <in.mid>
```

当前 `config.default.json` 的 `music.soundfont_path` 为空字符串，
`check_render_dependencies()` 会给出可读错误「SoundFont 未配置」。因此：

- `.sf2` **未随仓提供**（体积 30–150 MB，且许可证需单独确认，不在本 Task 授权范围）；
- 本目录仅保留结构，离线部署时由使用者放入合法授权的 SoundFont。

## 目录结构（占位）

```text
vendor/soundfonts/
├── README.md
└── gm/          # 放置 .sf2，例如 gm/FluidR3_GM.sf2
```

## 放置后如何生效

在 `config.json`（由 `config.default.json` 复制而来，勿改模板）设置：

```json
{
  "music": {
    "soundfont_path": "vendor/soundfonts/gm/FluidR3_GM.sf2"
  }
}
```

同时确认 `fluidsynth` 可执行文件在 `PATH` 中（`fluidsynth --version` 可验证）。
