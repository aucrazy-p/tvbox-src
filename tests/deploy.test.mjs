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

test('菜单 cmd_publish 选本机目录时现场询问发布路径（可自定义）', () => {
  const sh = read('deploy/tvbox');
  assert.match(sh, /本机发布目录/, '应询问本机发布目录');
  assert.match(sh, /json_set publish\.local\.dir "\$ldir"/, '应把用户输入写入 local.dir');
  assert.match(sh, /publish\.ftp\.enabled/, '应有 FTP 启用开关写入');
  assert.match(sh, /publish\.ftp\.host/, '应有 FTP 主机交互采集');
  assert.match(sh, /publish\.ftp\.secure/, '应有 TLS 开关');
  assert.match(sh, /--list-only/, 'cmd_test 应用 curl 列目录测连通');
  assert.match(sh, /-K/, 'cmd_test 凭据应走 stdin 配置');
  assert.doesNotMatch(sh, /两者同时/, '旧三选项文案应已替换');
});

test('systemd service 用 oneshot + 超时，timer 有 Persistent', () => {
  const svc = read('deploy/tvbox.service');
  const timer = read('deploy/tvbox.timer');
  assert.match(svc, /Type=oneshot/);
  assert.match(svc, /TimeoutStartSec=900/);
  assert.match(timer, /Persistent=true/);
  assert.match(timer, /OnCalendar/);
});

test('菜单脚本含状态/启动/停止/运行/日志/配置/测试/卸载八项', () => {
  const sh = read('deploy/tvbox');
  for (const cmd of ['status', 'run', 'start', 'stop', 'logs', 'config', 'publish', 'test', 'uninstall', 'paths']) {
    assert.match(sh, new RegExp('\\b' + cmd + '\\b'));
  }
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
