# vendor/fonts — 本地字体资源：暂缺（目录占位）

## 现状

- **UI 字体**：前端未使用 web font。`frontend/src/styles/tokens.css` 通过
  `--vws-font-sans` / `--vws-font-mono` 使用系统字体栈，`tailwind.config.ts`
  的 `fontFamily` 直接引用这两个变量，构建产物中**没有** `@font-face` 或远程字体引用。
  因此 `dist` 不依赖外部字体，离线可用。
- **乐谱字体（音乐符号）**：前端依赖 VexFlow，其 5.x 打包内保留默认字体源常量
  `HOST_URL="https://cdn.jsdelivr.net/npm/@vexflow-fonts/"`（见
  `vendor/offline-exceptions.json`）。T6（作曲编辑器总谱）实现前运行时不触发该加载；
  实现时须把字体落到本目录并显式调用
  `Vex.Flow.Font.load()` / `Vex.Flow.setMusicFont()` 指向本地 `/ui/fonts/vexflow/*.woff2`。

## 目录结构（占位，等待 T6 填充）

```text
vendor/fonts/
├── README.md
├── ui/          # 若后续引入 UI web font，放这里（当前为空，系统字体栈即可）
└── vexflow/     # VexFlow 音乐字体 woff2（T6 落地）
```

## 如何获取 VexFlow 字体（离线可携带）

字体以 npm 包形式分发，可离线打包：

```bat
npm pack @vexflow-fonts/bravura @vexflow-fonts/academico @vexflow-fonts/edwin
```

解包后把 `*.woff2` 放入 `vendor/fonts/vexflow/`。**不要伪造或裁剪字体文件**：
字体为 SIL Open Font License 资源，必须原样携带并保留许可证文本。
