import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadRuntime, DEFAULTS } from '../daily.mjs';

test('无配置文件时返回默认值', () => {
  const r = loadRuntime('/nonexistent/runtime.json');
  assert.equal(r.output.topN, 66);
  assert.equal(r.output.maxTtfbMs, 8000);
  assert.equal(r.probe.concurrency, 16);
  assert.equal(r.probe.timeoutMs, 8000);
  assert.equal(r.probe.budgetMs, 360000);
  assert.equal(r.publish.sftp.port, 3535);
  assert.equal(r.publish.sftp.keyPath, '/opt/tvbox/id_ed25519');
  assert.equal(r.schedule.onCalendar, '*-*-* 06:00:00');
});

test('配置文件字段覆盖默认值，未写字段保留默认', () => {
  const r = loadRuntime('tests/fixtures/runtime.partial.json');
  assert.equal(r.output.topN, 30);
  assert.equal(r.output.maxTtfbMs, 8000);
  assert.equal(r.probe.concurrency, 16);
});

test('返回的是深拷贝，改返回值不污染 DEFAULTS', () => {
  const a = loadRuntime('/nonexistent/runtime.json');
  a.output.topN = 1;
  a.publish.sftp.port = 1;
  assert.equal(DEFAULTS.output.topN, 66);
  assert.equal(DEFAULTS.publish.sftp.port, 3535);
});

test('JSON 非法时抛出可读错误', () => {
  assert.throws(
    () => loadRuntime('tests/fixtures/runtime.broken.json'),
    /runtime\.json 解析失败/
  );
});
