#!/usr/bin/env bash
# Linux 产物静态校验（AppImage + deb），不启动 GUI。用法（容器内）：
#   docker run --rm \
#     -v "<repo>/desktop/dist:/dist:ro" -v "<repo>/desktop/scripts:/scripts:ro" \
#     node:24-bookworm bash -c "apt-get update -qq && apt-get install -y -qq desktop-file-utils \
#       && bash /scripts/validate-linux-package.sh /dist"
# 退出码 0 = 全部硬断言通过（ldd 缺失库仅记录，不计失败）。
set -u

DIST=${1:-/dist}
WORK=$(mktemp -d)
FAIL=0

pass() { echo "[PASS] $*"; }
fail() { echo "[FAIL] $*"; FAIL=1; }
info() { echo "[INFO] $*"; }

echo "===== Linux 产物静态校验 $(date -u +%Y-%m-%dT%H:%M:%SZ) ====="
info "dist=$DIST work=$WORK"

APPIMAGE=$(ls "$DIST"/*.AppImage 2>/dev/null | head -n1)
DEB=$(ls "$DIST"/*.deb 2>/dev/null | head -n1)
[ -n "$APPIMAGE" ] && pass "AppImage 存在：$(basename "$APPIMAGE")" || fail "缺少 *.AppImage"
[ -n "$DEB" ] && pass "deb 存在：$(basename "$DEB")" || fail "缺少 *.deb"
if [ "$FAIL" -ne 0 ]; then echo "RESULT=FAIL（产物缺失）"; exit 1; fi

echo "----- 产物大小与哈希 -----"
ls -l "$APPIMAGE" "$DEB"
sha256sum "$APPIMAGE" "$DEB"

echo "----- AppImage 解包（--appimage-extract）-----"
cd "$WORK" || exit 1
cp "$APPIMAGE" "$WORK/app.AppImage"
chmod +x "$WORK/app.AppImage"
"$WORK/app.AppImage" --appimage-extract >"$WORK/appimage-extract.log" 2>&1
EXTRACT_EXIT=$?
info "extract_exit=$EXTRACT_EXIT（日志：appimage-extract.log）"
ROOT="$WORK/squashfs-root"
[ -x "$ROOT/AppRun" ] && pass "AppRun 存在且可执行" || fail "AppRun 缺失"
APP_DESKTOP=$(ls "$ROOT"/usr/share/applications/*.desktop 2>/dev/null | head -n1)
if [ -z "$APP_DESKTOP" ]; then
  # AppImage 标准布局：desktop 入口在镜像根目录（deb 才放 /usr/share/applications）。
  APP_DESKTOP=$(ls "$ROOT"/*.desktop 2>/dev/null | head -n1)
  [ -n "$APP_DESKTOP" ] && info "AppImage 标准布局：desktop 位于根目录 ${APP_DESKTOP#$ROOT}"
fi
[ -n "$APP_DESKTOP" ] && pass "desktop 文件：${APP_DESKTOP#$ROOT}" || fail "desktop 文件缺失"
APP_ICON=$(ls "$ROOT"/usr/share/icons/hicolor/*/apps/*.png 2>/dev/null | head -n1)
[ -n "$APP_ICON" ] && pass "图标：${APP_ICON#$ROOT}" || {
  [ -e "$ROOT/.DirIcon" ] && pass "图标：.DirIcon" || fail "图标缺失"
}
[ -f "$ROOT/resources/workstation/main.py" ] && pass "后端代码 resources/workstation/main.py" || fail "缺少 workstation"
[ -f "$ROOT/resources/frontend/dist/index.html" ] && pass "前端产物 resources/frontend/dist/index.html" || fail "缺少 frontend/dist"
[ -f "$ROOT/resources/config.default.json" ] && pass "默认配置 resources/config.default.json" || fail "缺少 config.default.json"
[ -d "$ROOT/resources/contracts" ] && pass "契约 resources/contracts" || fail "缺少 contracts"
[ ! -e "$ROOT/resources/python" ] && pass "未注入 Windows 便携运行时（resources/python 不存在）" || fail "误注入 resources/python"
[ ! -d "$ROOT/resources/tools/ffmpeg" ] && pass "tools/ffmpeg 已排除" || fail "tools/ffmpeg 未排除"
[ -x "$ROOT/cx-voiceworkstation" ] && pass "主可执行文件 cx-voiceworkstation" || fail "主可执行文件缺失"

if [ -n "$APP_DESKTOP" ]; then
  echo "----- AppImage desktop 文件内容 -----"
  cat "$APP_DESKTOP"
  grep -q '^Name=CX-VoiceWorkStation' "$APP_DESKTOP" && pass "Name=CX-VoiceWorkStation" || fail "Name 不符"
  grep -q '^Categories=AudioVideo' "$APP_DESKTOP" && pass "Categories 含 AudioVideo" || fail "Categories 不符"
  grep -q '^StartupWMClass=CX-VoiceWorkStation' "$APP_DESKTOP" && pass "StartupWMClass" || fail "StartupWMClass 不符"
  if command -v desktop-file-validate >/dev/null 2>&1; then
    if desktop-file-validate "$APP_DESKTOP"; then pass "desktop-file-validate"; else fail "desktop-file-validate"; fi
  else
    info "desktop-file-validate 不可用，跳过（容器内 apt 安装 desktop-file-utils 后重跑）"
  fi
fi

echo "----- deb 内容清单（dpkg-deb -c）-----"
dpkg-deb -c "$DEB" >"$WORK/deb-contents.txt" 2>&1
cat "$WORK/deb-contents.txt"
grep -Eq 'opt/[^/]+/cx-voiceworkstation$' "$WORK/deb-contents.txt" && pass "deb 含 /opt/<app>/cx-voiceworkstation" || fail "deb 主可执行文件缺失"
grep -Eq 'usr/share/applications/.*\.desktop$' "$WORK/deb-contents.txt" && pass "deb 含 desktop 文件" || fail "deb desktop 文件缺失"
grep -Eq 'usr/share/icons/hicolor/.*/apps/.*\.png$' "$WORK/deb-contents.txt" && pass "deb 含应用图标" || fail "deb 图标缺失"

echo "----- deb 元数据（dpkg-deb -I）-----"
dpkg-deb -I "$DEB"
dpkg-deb -f "$DEB" Package Version Architecture Depends Recommends Section Priority 2>/dev/null \
  && pass "deb control 字段可读" || fail "deb control 字段不可读"

echo "----- deb 解包后 desktop 校验 -----"
mkdir -p "$WORK/debroot"
dpkg-deb -x "$DEB" "$WORK/debroot"
DEB_DESKTOP=$(ls "$WORK"/debroot/usr/share/applications/*.desktop 2>/dev/null | head -n1)
if [ -n "$DEB_DESKTOP" ] && command -v desktop-file-validate >/dev/null 2>&1; then
  if desktop-file-validate "$DEB_DESKTOP"; then pass "deb desktop-file-validate"; else fail "deb desktop-file-validate"; fi
fi

echo "----- ldd（缺失库仅记录，不判失败）-----"
for EXE in "$ROOT/cx-voiceworkstation" $(find "$WORK/debroot/opt" -maxdepth 2 -type f -name cx-voiceworkstation 2>/dev/null); do
  [ -f "$EXE" ] || continue
  echo ">> ldd $EXE"
  ldd "$EXE" 2>&1 | tee "$WORK/ldd-$(basename "$WORK").txt"
  MISSING=$(ldd "$EXE" 2>/dev/null | grep -c 'not found' || true)
  info "缺失库数量：$MISSING（容器内缺 GUI 依赖属预期，需在目标发行版复验）"
done

echo "RESULT=$([ "$FAIL" -eq 0 ] && echo PASS || echo FAIL)"
exit "$FAIL"
