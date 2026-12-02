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

test('install.sh 安装 systemd 单元并启用定时器', () => {
  const sh = read('deploy/install.sh');
  assert.match(sh, /systemctl enable tvbox\.timer/);
  assert.match(sh, /etc\/systemd\/system\/tvbox\.service/);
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
