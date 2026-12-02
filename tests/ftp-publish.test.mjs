import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { publishFtp, publish, DEFAULTS } from '../daily.mjs';

const fakeSpawn = (impl) => (cmd, args, opts) => {
  const p = impl(cmd, args, opts);
  if (!p.stdin) {
    p.stdin = { end() {}, write() {} };
  }
  if (!p.stdout) p.stdout = new EventEmitter();
  if (!p.stderr) p.stderr = new EventEmitter();
  setImmediate(() => p.emit('close', 0));
  return p;
};

const FILES = { 'config.json': '{"a":1}', 'luna.json': '[]' };

test('FTP 未启用时跳过，不启动 curl', async () => {
  let spawned = 0;
  const r = await publishFtp({ enabled: false }, FILES, {
    spawnImpl: () => { spawned++; throw new Error('should not spawn'); },
  });
  assert.equal(r.ok, true);
  assert.equal(r.skipped, true);
  assert.equal(spawned, 0);
});

test('FTP 缺 host/user 时失败且不启动 curl', async () => {
  let spawned = 0;
  const r = await publishFtp({ enabled: true, host: '', user: '' }, FILES, {
    spawnImpl: () => { spawned++; return new EventEmitter(); },
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /主机|用户名/);
  assert.equal(spawned, 0);
});

test('FTP 每个文件一次 curl -T 上传，命令行不含密码', async () => {
  const calls = [];
  const spawnImpl = fakeSpawn((cmd, args) => {
    calls.push({ cmd, args });
    return new EventEmitter();
  });

  const r = await publishFtp(
    {
      enabled: true, host: '004.3vftp.cn', port: 3535,
      user: 'sosgood', password: 'p@ss"w\\rd', remoteDir: '/tvbox', secure: false,
    },
    FILES,
    { spawnImpl }
  );

  assert.equal(r.ok, true);
  assert.equal(calls.length, 2, '每个文件一次 curl');
  for (const c of calls) {
    assert.equal(c.cmd, 'curl');
    assert.ok(c.args.includes('-T'), '应有 -T 上传');
    assert.ok(c.args.some((a) => /config\.json|luna\.json$/.test(a) && !a.startsWith('-')), '目标含文件名');
    const flat = c.args.join(' ');
    assert.ok(!flat.includes('p@ss'), '密码不得出现在命令行');
    assert.ok(!flat.includes('sosgood:'), '凭据不得出现在 URL');
    assert.ok(c.args.includes('-K') && c.args.includes('-'), '凭据应走 stdin 配置');
    assert.ok(c.args.includes('-sS'), '应静默但保留错误');
  }
});

test('FTP stdin 配置含转义后的 user 行与 ftp-create-dirs，URL 含端口与远端目录', async () => {
  const configs = [];
  const urls = [];
  const spawnImpl = fakeSpawn((cmd, args) => {
    const p = new EventEmitter();
    p.stdin = {
      end(chunk) { configs.push(String(chunk || '')); },
      write(chunk) { configs.push(String(chunk || '')); },
    };
    urls.push(args.filter((a) => a.startsWith('ftp://')).join(','));
    return p;
  });

  const r = await publishFtp(
    {
      enabled: true, host: '004.3vftp.cn', port: 3535,
      user: 'sosgood', password: 'p@ss"w\\rd', remoteDir: '/tvbox', secure: false,
    },
    FILES,
    { spawnImpl }
  );

  assert.equal(r.ok, true);
  assert.equal(configs.length, 2);
  // 密码字面量 p@ss"w\rd（JS 源里 'p@ss"w\\rd'），转义后应为 p@ss\"w\\rd
  const expectedUserLine = 'user = "sosgood:p@ss\\"w\\\\rd"';
  for (const cfgText of configs) {
    assert.ok(cfgText.includes(expectedUserLine), 'user 行需转义引号与反斜杠，实际: ' + JSON.stringify(cfgText.split('\n')[0]));
    assert.match(cfgText, /ftp-create-dirs/);
    assert.doesNotMatch(cfgText, /ssl-reqd/, 'secure:false 不应要求 TLS');
  }
  for (const u of urls) {
    assert.match(u, /ftp:\/\/004\.3vftp\.cn:3535\/tvbox\//);
  }
});

test('FTP secure 默认要求 TLS（ssl-reqd），防明文回退', async () => {
  const configs = [];
  const spawnImpl = fakeSpawn((cmd, args) => {
    const p = new EventEmitter();
    p.stdin = { end(c) { configs.push(String(c || '')); }, write(c) { configs.push(String(c || '')); } };
    return p;
  });

  await publishFtp(
    { enabled: true, host: 'h', port: 21, user: 'u', password: 'p', remoteDir: '/tvbox' },
    FILES,
    { spawnImpl }
  );
  assert.equal(configs.length, 2);
  for (const c of configs) assert.match(c, /ssl-reqd/);
});

test('FTP curl 退出码非 0 时返回失败带原因', async () => {
  const spawnImpl = () => {
    const p = new EventEmitter();
    p.stdin = { end() {}, write() {} };
    p.stderr = new EventEmitter();
    setImmediate(() => {
      p.stderr.emit('data', '530 Login incorrect');
      p.emit('close', 67);
    });
    return p;
  };

  const r = await publishFtp(
    { enabled: true, host: 'h', port: 21, user: 'u', password: 'p', remoteDir: '/tvbox' },
    FILES,
    { spawnImpl }
  );
  assert.equal(r.ok, false);
  assert.match(r.error, /530|67/);
});

test('publish() 派发 ftp 目标且 FTP 失败不阻断整体', async () => {
  const spawnImpl = () => {
    const p = new EventEmitter();
    p.stdin = { end() {}, write() {} };
    p.stderr = new EventEmitter();
    setImmediate(() => {
      p.stderr.emit('data', 'connection refused');
      p.emit('close', 7);
    });
    return p;
  };

  const runtime = {
    publish: {
      local: { enabled: true, dir: '/nonexistent-tvbox-test/pub' },
      sftp: { enabled: false },
      ftp: { enabled: true, host: 'h', port: 21, user: 'u', password: 'p', remoteDir: '/tvbox' },
    },
  };
  const r = await publish(runtime, FILES, { spawnImpl });
  assert.ok(r.ftp, '返回结构应有 ftp 字段');
  assert.equal(r.ftp.ok, false);
  assert.ok(r.local.ok, '本机发布独立成功');
  assert.equal(r.ok, true, 'FTP 失败不阻断（与 SFTP 同策略）');
});

test('DEFAULTS.publish 含 ftp 段且默认关闭、要求 TLS', () => {
  const ftp = DEFAULTS.publish.ftp;
  assert.ok(ftp, 'DEFAULTS.publish.ftp 缺失');
  assert.equal(ftp.enabled, false);
  assert.equal(ftp.secure, true);
});
