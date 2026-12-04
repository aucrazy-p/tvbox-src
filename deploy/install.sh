#!/usr/bin/env bash
# tvbox-src 一键部署（Ubuntu/Debian）
# 用法：curl -fsSL https://raw.githubusercontent.com/aucrazy-p/tvbox-src/main/deploy/install.sh | bash
#   或：git clone 后 bash deploy/install.sh
#
# 做四件事：装 Node（VPS 实测默认没有）→ 拉取代码 → 装 systemd 定时 → 打印 config.json 路径。
# 不会覆盖已有的 runtime.json；卸载见 `tvbox uninstall`。

set -euo pipefail

REPO="https://github.com/aucrazy-p/tvbox-src.git"
APP_DIR="/opt/tvbox"
BIN="/usr/local/bin/tvbox"
UNIT_SRC="$APP_DIR/deploy"
MIN_NODE=18

say() { printf '\033[32m[tvbox]\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[tvbox]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[tvbox]\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "需要 root 权限，请用 sudo bash install.sh"

# ── 1. Node ──────────────────────────────────────────────────────
install_node() {
  if command -v node >/dev/null 2>&1; then
    local v
    v=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
    if [ "$v" -ge "$MIN_NODE" ] 2>/dev/null; then
      say "已装 Node $(node --version)，跳过"
      return 0
    fi
    warn "Node 版本过低（$(node --version)），需要 >= $MIN_NODE，将覆盖安装"
  fi

  say "安装 Node.js >= $MIN_NODE（NodeSource）…"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash - || die "NodeSource 配置失败"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO- https://deb.nodesource.com/setup_22.x | bash - || die "NodeSource 配置失败"
  else
    die "需要 curl 或 wget 才能安装 Node"
  fi
  apt-get install -y nodejs || die "apt 安装 nodejs 失败"
  say "Node 安装完成：$(node --version)"
}

# ── 2. 代码 ──────────────────────────────────────────────────────
install_code() {
  if [ -d "$APP_DIR/.git" ]; then
    say "代码已存在，执行 git pull 更新…"
    git -C "$APP_DIR" pull --ff-only || warn "git pull 失败，沿用现有代码"
  else
    if [ -e "$APP_DIR" ]; then
      die "$APP_DIR 已存在但不是 git 仓库，请先手动处理"
    fi
    say "克隆代码到 $APP_DIR …"
    git clone "$REPO" "$APP_DIR" || die "git clone 失败，请检查网络与仓库权限"
  fi
  [ -f "$APP_DIR/daily.mjs" ] || die "$APP_DIR/daily.mjs 不存在，代码不完整"

  if [ ! -f "$APP_DIR/runtime.json" ]; then
    cp "$APP_DIR/runtime.example.json" "$APP_DIR/runtime.json"
    say "已生成 runtime.json（来自示例配置）"
    say "建站后（1Panel/宝塔）运行 tvbox 菜单 6，可把发布目录改为站点根目录"
  else
    say "runtime.json 已存在，保留不覆盖"
  fi
  # 注意：不给 daily.mjs chmod +x —— 服务用 /usr/bin/node 运行，执行位只会造成
  # git 权限位漂移（mode 100644→100755），下次 git pull 会被误判为本地修改挡合并。
}

# ── 3. ffmpeg（可选，用于清晰度兜底；失败只告警） ────────────────
install_ffmpeg() {
  if command -v ffprobe >/dev/null 2>&1; then
    say "ffprobe 已存在（$(ffprobe -version 2>/dev/null | head -1)），跳过"
    return 0
  fi
  say "安装 ffmpeg（清晰度检测 B 方案，非必需）…"
  apt-get install -y ffmpeg >/dev/null 2>&1 || {
    warn "ffmpeg 安装失败，清晰度只做 HLS RESOLUTION 解析（不影响运行）"
    return 0
  }
  say "ffmpeg 安装完成：$(ffprobe -version 2>/dev/null | head -1)"
}

# ── 3.5 runtime.json 与新版播放配置对齐检查（只提示，不改文件）─────
# 升级场景：旧的 runtime.json 里 play.deepProbeN 可能还是 40，而新逻辑会
# 严格执行这个上限——深探最多只覆盖 40 个站，榜单一定填不满。这里只告警，
# 是否改成 0 由用户决定（改配置属于用户的资产，安装脚本不擅自动）。
check_runtime_play() {
  [ -f "$APP_DIR/runtime.json" ] || return 0
  local msg
  msg=$(node -e '
    const fs = require("fs");
    const out = [];
    try {
      const c = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const p = c.play || {};
      const topN = Number((c.output && c.output.topN) || 66);
      const n = Number(p.deepProbeN || 0);
      if (n > 0 && n < topN) {
        out.push("play.deepProbeN=" + n + " 小于 topN=" + topN + "，深探最多只覆盖 " + n + " 个站，榜单很可能填不满；新版建议设 0（探完整个 CMS 池，耗时由 deepBudgetMs 兜住）");
      }
      if (p.requirePlayable === false) {
        out.push("play.requirePlayable=false，未验证可播的站也会进榜；要「宁缺毋滥」应设为 true");
      }
    } catch {}
    process.stdout.write(out.join("\n"));
  ' "$APP_DIR/runtime.json" 2>/dev/null) || msg=""
  if [ -n "$msg" ]; then
    printf '%s\n' "$msg" | while IFS= read -r line; do
      [ -n "$line" ] && warn "$line"
    done
    if printf '%s' "$msg" | grep -q deepProbeN; then
      warn "改法：sed -i 's/\"deepProbeN\": *[0-9]*/\"deepProbeN\": 0/' $APP_DIR/runtime.json"
    fi
  fi
  return 0
}

# ── 4. systemd + 菜单 ────────────────────────────────────────────
install_systemd() {
  say "安装 systemd 单元与菜单命令…"
  cp "$UNIT_SRC/tvbox.service" /etc/systemd/system/tvbox.service
  cp "$UNIT_SRC/tvbox.timer" /etc/systemd/system/tvbox.timer
  cp "$UNIT_SRC/tvbox" "$BIN"
  chmod +x "$BIN"
  systemctl daemon-reload
  systemctl enable tvbox.timer >/dev/null 2>&1 || warn '定时器启用失败，可用 tvbox start 重试'
  say "定时器已启用（每天 06:00，Persistent=true）"
}

# ── 5. 打印路径 ──────────────────────────────────────────────────
print_result() {
  local dir
  dir=$(node -e '
    const fs=require("fs");
    try {
      const c=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
      process.stdout.write(String((c.publish&&c.publish.local&&c.publish.local.dir)||""));
    } catch {}
  ' "$APP_DIR/runtime.json")

  echo
  say "===== 安装完成 ====="
  echo
  echo "  代码目录              $APP_DIR"
  echo "  配置文件              $APP_DIR/runtime.json"
  echo "  发布目录（web 根目录）  ${dir:-未配置}"
  echo "  JSON 文件完整路径      ${dir:-<未配置>}/config.json"
  echo
  echo "  1Panel 建站：网站目录填 ${dir:-<未配置>}，站点根目录即 config.json 所在目录"
  echo "  FongMi 配置地址：https://<你的域名>/config.json"
  echo
  echo "  下一步："
  echo "    1) 编辑 $APP_DIR/runtime.json 填写 publish.local.dir / SFTP / 邮箱等"
  echo "    2) tvbox paths     查看 JSON 完整路径"
  echo "    3) tvbox run       立即跑一次，生成 config.json"
  echo "    4) tvbox status    查看状态 / 下次运行时间"
  echo
}

install_node
install_code
check_runtime_play
install_ffmpeg
install_systemd
print_result
