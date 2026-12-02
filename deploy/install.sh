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
    # 1Panel 用户：站点根目录（唯一时）直接作为发布目录，之后无需手动拷贝
    local panel_site sites
    if [ -d /opt/1panel/www/sites ]; then
      sites=$(find /opt/1panel/www/sites -mindepth 2 -maxdepth 2 -type d -name index 2>/dev/null || true)
      if [ "$(printf '%s' "$sites" | grep -c .)" -eq 1 ]; then
        panel_site="$sites"
        sed -i "s#\"dir\": \"/www/wwwroot/tvbox\"#\"dir\": \"${panel_site}\"#" "$APP_DIR/runtime.json"
        say "检测到 1Panel 站点目录，发布目录已设为 $panel_site"
      fi
    fi
    say "已生成 runtime.json（来自示例配置）"
  else
    say "runtime.json 已存在，保留不覆盖"
  fi
  chmod +x "$APP_DIR/daily.mjs"
}

# ── 3. systemd + 菜单 ────────────────────────────────────────────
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

# ── 4. 打印路径 ──────────────────────────────────────────────────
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
install_systemd
print_result
