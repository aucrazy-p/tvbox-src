import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULTS } from '../daily.mjs';

const read = (p) => readFileSync(p, 'utf8');

test('install.sh 包含 Node 安装与版本校验', () => {
  const sh = read('deploy/install.sh');
  assert.match(sh, /MIN_NODE=18/);
  assert.match(sh, /apt-get install -y nodejs/);
  assert.match(sh, /node --version/);
});

test('install.sh 打印 JSON 完整路径并提示 1Panel 网站目录', () => {
  const sh = read('deploy/install.sh');
  assert.match(sh, /JSON 文件完整路径/);
  assert.match(sh, /config\.json/);
  assert.match(sh, /1Panel/);
});

test('install.sh 不覆盖已有 runtime.json', () => {
  const sh = read('deploy/install.sh');
  assert.match(sh, /runtime\.json 已存在，保留不覆盖/);
});

test('install.sh 不 chmod daily.mjs（权限位漂移会挡 git pull，服务用 node 跑不需要执行位）', () => {
  const sh = read('deploy/install.sh');
  assert.doesNotMatch(sh, /chmod \+x ["$]?\$?APP_DIR\/daily\.mjs/, 'chmod daily.mjs 会造成 mode 漂移');
  assert.match(sh, /chmod \+x "\$BIN"/, '菜单脚本仍需执行位');
});

test('install.sh 安装 systemd 单元并启用定时器', () => {
  const sh = read('deploy/install.sh');
  assert.match(sh, /systemctl enable tvbox\.timer/);
  assert.match(sh, /etc\/systemd\/system\/tvbox\.service/);
});

test('install.sh 不再安装时自动探测1Panel，改为提示菜单可改（时序问题：建站可能晚于安装）', () => {
  const sh = read('deploy/install.sh');
  assert.doesNotMatch(sh, /检测到 1Panel 站点目录，发布目录已设为/, '不应在安装时自动改发布目录');
  assert.match(sh, /tvbox 菜单 6/, '应提示建站后用菜单修改');
});

test('菜单 cmd_publish 目标独立配置独立启用，无组合选项（2026-12-02 用户反馈简化）', () => {
  const sh = read('deploy/tvbox');
  assert.match(sh, /本机发布目录/, '应询问本机发布目录');
  assert.match(sh, /json_set publish\.local\.dir "\$ldir"/, '应把用户输入写入 local.dir');
  assert.match(sh, /publish\.ftp\.enabled/, '应有 FTP 启用开关写入');
  assert.match(sh, /publish\.ftp\.host/, '应有 FTP 主机交互采集');
  assert.match(sh, /publish\.ftp\.secure/, '应有 TLS 开关');
  assert.match(sh, /--list-only/, 'cmd_test 应用 curl 列目录测连通');
  assert.match(sh, /-K/, 'cmd_test 凭据应走 stdin 配置');
  // 组合选项移除：选哪个目标就只动哪个目标，不碰其他目标的开关
  assert.doesNotMatch(sh, /两者同时|本机 \+ SFTP|本机 \+ FTP/, '不应再有排列组合选项');
  // 每个目标独立启用 + 可单独关闭
  assert.match(sh, /关闭哪个/, '应有单独关闭目标的入口');
  const pub = sh.slice(sh.indexOf('cmd_publish()'), sh.indexOf('cmd_test()'));
  assert.match(pub, /publish\.local\.enabled true/, '选本机只启用本机');
  assert.match(pub, /publish\.sftp\.enabled true/, '选SFTP只启用SFTP');
  assert.match(pub, /publish\.ftp\.enabled true/, '选FTP只启用FTP');
});

test('菜单 cmd_publish 可设置订阅域名 publicBaseUrl', () => {
  const sh = read('deploy/tvbox');
  const pub = sh.slice(sh.indexOf('cmd_publish()'), sh.indexOf('cmd_test()'));
  assert.match(pub, /5\) 订阅域名|订阅域名 publicBaseUrl/, '发布目标菜单应列出订阅域名设置项');
  assert.match(pub, /json_set publish\.publicBaseUrl/, '应把输入的域名写入 publish.publicBaseUrl');
});

test('systemd service 用 oneshot + 超时，timer 有 Persistent', () => {
  const svc = read('deploy/tvbox.service');
  const timer = read('deploy/tvbox.timer');
  assert.match(svc, /Type=oneshot/);
  // 深探按 TTFB 往外探（预算 15 分钟）+ 站点并发 6 + 探测预算 6 分钟，超时放宽到 45 分钟
  assert.match(svc, /TimeoutStartSec=2700/);
  assert.match(timer, /Persistent=true/);
  assert.match(timer, /OnCalendar/);
});

test('安装脚本会尝试装 ffmpeg（清晰度 B 兜底），失败不致命', () => {
  const sh = read('deploy/install.sh');
  assert.match(sh, /apt-get install -y ffmpeg/);
  assert.match(sh, /install_ffmpeg/);
  // 非致命：失败只 warn 并 return 0
  assert.match(sh, /ffmpeg 安装失败[\s\S]{0,80}return 0/);
});

test('菜单脚本含状态/启动/停止/运行/日志/配置/测试/卸载八项', () => {
  const sh = read('deploy/tvbox');
  for (const cmd of ['status', 'run', 'start', 'stop', 'logs', 'config', 'publish', 'test', 'uninstall', 'paths']) {
    assert.match(sh, new RegExp('\\b' + cmd + '\\b'));
  }
});

test('菜单 9 更新代码：pull + 同步菜单/单元，保留自定义定时时间', () => {
  const sh = read('deploy/tvbox');
  assert.match(sh, /9\) 更新代码/);
  assert.match(sh, /update\)\s+cmd_update/);
  const body = sh.slice(sh.indexOf('cmd_update()'), sh.indexOf('menu()'));
  assert.match(body, /pull --ff-only/, '应只做快进合并，不覆盖本地改动');
  assert.match(body, /core\.fileMode=false/, '应规避权限位漂移导致的 pull 失败');
  assert.match(body, /cp "\$APP_DIR\/deploy\/tvbox" "\$BIN\.new"[\s\S]{0,120}mv -f/, '菜单要先写临时文件再原子替换');
  assert.match(body, /\/etc\/systemd\/system\/tvbox\.service/);
  assert.match(body, /\/etc\/systemd\/system\/tvbox\.timer/);
  assert.match(body, /json_get schedule\.onCalendar/, '同步 timer 后要恢复用户自定义的 OnCalendar');
  assert.match(body, /systemctl daemon-reload/);
  assert.match(body, /return 1/, 'pull 失败必须报错，不能继续刷新菜单');
  assert.match(sh, /^BIN="\/usr\/local\/bin\/tvbox"$/m, '菜单是独立脚本，必须自带 BIN 定义（set -u 下漏定义会直接炸）');
});

test('菜单单列排布：9 项各占一行，不与 0) 退出挤在同一行', () => {
  const sh = read('deploy/tvbox');
  const menuBody = sh.slice(sh.indexOf('menu()'), sh.indexOf('case "${1:-}"'));
  const lines = menuBody.split('\n').map((l) => l.trim());
  for (const label of ['1) 详细状态', '2) 立即运行一次', '3) 启动定时器', '4) 停止定时器',
    '5) 查看日志', '6) 配置发布目标', '7) 测试发布连接', '8) 卸载', '9) 更新代码', '0) 退出']) {
    assert.ok(lines.includes(`echo "  ${label}"`), label + ' 必须独占一行');
  }
});

test('菜单「立即运行」直接前台跑 node，不再等 systemctl 阻塞后才订阅日志', () => {
  const sh = read('deploy/tvbox');
  const body = sh.slice(sh.indexOf('cmd_run()'), sh.indexOf('cmd_start()'));
  assert.match(body, /node "\$entry"/, '应前台直跑 node');
  assert.match(body, /cd "\$APP_DIR"/, '应在应用目录下运行');
  assert.doesNotMatch(body, /journalctl[^\n]*-n 0/, '不应先 systemctl start 再订阅日志——那时任务已结束，-n 0 抓不到任何行');
  assert.match(body, /is-active --quiet "\$SERVICE"/, '应挡掉与定时任务并发');
  assert.match(body, /"\$rc"/, '应回报退出码');
});

test('runtime.example.json 与 DEFAULTS 关键字段一致', () => {
  const eg = JSON.parse(read('runtime.example.json').replace(/^\uFEFF/, ''));
  for (const k of ['source', 'output', 'filter', 'probe', 'play', 'publish', 'schedule']) {
    assert.ok(k in eg, '示例配置缺字段: ' + k);
    assert.ok(k in DEFAULTS, 'DEFAULTS 缺字段: ' + k);
  }
  assert.equal(eg.filter.suspiciousWarnOnly, DEFAULTS.filter.suspiciousWarnOnly);
  assert.equal(eg.play.minMbps, DEFAULTS.play.minMbps);
});
