import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { publishLocal, publishSftp } from '../daily.mjs';

test('publishLocal 写出全部文件，目录不存在时自动创建', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'tv-')), 'sub', 'dir');
  await publishLocal(dir, { 'config.json': '{"a":1}', 'report.md': '# r' });
  assert.equal(readFileSync(join(dir, 'config.json'), 'utf8'), '{"a":1}');
  assert.ok(existsSync(join(dir, 'report.md')));
});

test('publishLocal 写 Buffer 内容原样落盘', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'tvbox-buf-')), 'pub');
  const buf = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  await publishLocal(dir, { 'spider.jar': buf });
  assert.deepEqual(readFileSync(join(dir, 'spider.jar')), buf);
});

test('publishLocal 目录为空时抛错，不静默成功', async () => {
  await assert.rejects(() => publishLocal('', { a: '1' }), /发布目录/);
});

test('SFTP 未启用时直接跳过，不发起连接', async () => {
  let spawned = 0;
  const r = await publishSftp({ enabled: false }, {}, { spawnImpl: () => { spawned++; } });
  assert.equal(r.ok, true);
  assert.equal(r.skipped, true);
  assert.equal(spawned, 0);
});

test('SFTP 缺主机或用户名时报错，不发起连接', async () => {
  let spawned = 0;
  const r = await publishSftp({ enabled: true, host: '', user: '' }, {}, { spawnImpl: () => { spawned++; } });
  assert.equal(r.ok, false);
  assert.match(r.error, /主机|用户名/);
  assert.equal(spawned, 0);
});

test('SFTP 参数含端口、私钥与批处理模式', async () => {
  let captured = null;
  const spawnImpl = (cmd, args) => {
    captured = { cmd, args };
    const p = new EventEmitter();
    p.stdin = { end() {}, write() {} };
    p.stdout = new EventEmitter();
    p.stderr = new EventEmitter();
    setImmediate(() => p.emit('close', 0));
    return p;
  };

  const r = await publishSftp(
    {
      enabled: true,
      host: 'h.example.com',
      port: 3535,
      user: 'root',
      auth: 'key',
      keyPath: '/opt/tvbox/id_ed25519',
      remoteDir: '/tvbox',
    },
    { 'config.json': '{}' },
    { spawnImpl }
  );

  assert.equal(r.ok, true);
  assert.equal(captured.cmd, 'sftp');
  assert.ok(captured.args.includes('-P'));
  assert.ok(captured.args.includes('3535'));
  assert.ok(captured.args.includes('-i'));
  assert.ok(captured.args.includes('/opt/tvbox/id_ed25519'));
  assert.ok(captured.args.includes('BatchMode=yes'));
  assert.ok(captured.args.includes('root@h.example.com'));
});

test('SFTP 退出码非 0 时返回失败但带原因', async () => {
  const spawnImpl = () => {
    const p = new EventEmitter();
    p.stdin = { end() {}, write() {} };
    p.stdout = new EventEmitter();
    p.stderr = new EventEmitter();
    setImmediate(() => {
      p.stderr.emit('data', 'Permission denied (publickey)');
      p.emit('close', 255);
    });
    return p;
  };

  const r = await publishSftp(
    { enabled: true, host: 'h', port: 22, user: 'u', auth: 'key', keyPath: '/k', remoteDir: '/tvbox' },
    { 'config.json': '{}' },
    { spawnImpl }
  );
  assert.equal(r.ok, false);
  assert.match(r.error, /Permission denied|255/);
});

test('SFTP 批处理脚本包含 mkdir/cd/put，且先删旧文件', async () => {
  let written = '';
  const spawnImpl = () => {
    const p = new EventEmitter();
    p.stdin = { end(chunk) { written += String(chunk || ''); }, write(chunk) { written += String(chunk || ''); } };
    p.stdout = new EventEmitter();
    p.stderr = new EventEmitter();
    setImmediate(() => p.emit('close', 0));
    return p;
  };

  await publishSftp(
    { enabled: true, host: 'h', port: 22, user: 'u', auth: 'key', keyPath: '/k', remoteDir: '/tvbox' },
    { 'config.json': '{}', 'report.md': '# r' },
    { spawnImpl }
  );

  assert.match(written, /-mkdir \/tvbox/);
  assert.match(written, /cd \/tvbox/);
  assert.match(written, /-rm config\.json/);
  assert.match(written, /put /);
  assert.match(written, /report\.md/);
});
