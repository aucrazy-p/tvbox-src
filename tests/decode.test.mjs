import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripBom, stripJsonComments, decrypt2423, fetchConfig } from '../daily.mjs';

const F = (n) => readFileSync('tests/fixtures/' + n, 'utf8');

test('stripBom 去掉开头的 U+FEFF，其余不动', () => {
  assert.equal(stripBom('\uFEFF{"a":1}'), '{"a":1}');
  assert.equal(stripBom('{"a":1}'), '{"a":1}');
  assert.equal(stripBom('\uFEFF'), '');
});

test('stripJsonComments 剥掉行注释与块注释', () => {
  const out = stripJsonComments(F('commented.json'));
  assert.ok(!out.includes('行注释'));
  assert.ok(!out.includes('块注释'));
  const parsed = JSON.parse(out);
  assert.equal(parsed.sites.length, 2);
});

test('stripJsonComments 不动字符串里的 //', () => {
  const parsed = JSON.parse(stripJsonComments(F('commented.json')));
  assert.equal(parsed.wallpaper, 'https://img.example.com/a//b.png');
  assert.equal(parsed.sites[1].api, 'https://x.com/api?ac=list');
});

test('decrypt2423 解开真实 2423 密文', async () => {
  const raw = F('encrypted.txt').trim();
  assert.ok(raw.startsWith('2423'));
  const plain = await decrypt2423(raw);
  const cfg = JSON.parse(plain);
  assert.ok(Array.isArray(cfg.sites));
  assert.ok(cfg.sites.length > 0);
});

test('decrypt2423 对非 2423 数据抛出可读错误', async () => {
  await assert.rejects(() => decrypt2423('7b2261223a317d'), /2423/);
});

test('fetchConfig 能处理带注释的配置', async () => {
  const fake = async () => ({ ok: true, status: 200, text: async () => F('commented.json') });
  const { config, via } = await fetchConfig('https://x.com/c.json', fake);
  assert.equal(config.sites.length, 2);
  assert.equal(via, 'comments');
});

test('fetchConfig 能处理带 BOM 的配置', async () => {
  const fake = async () => ({ ok: true, status: 200, text: async () => F('bom.json') });
  const { config, via } = await fetchConfig('https://x.com/c.json', fake);
  assert.equal(config.sites[0].key, 'c');
  assert.equal(via, 'bom');
});

test('fetchConfig 能处理 2423 加密配置', async () => {
  const fake = async () => ({ ok: true, status: 200, text: async () => F('encrypted.txt') });
  const { config, via } = await fetchConfig('https://x.com/c.json', fake);
  assert.ok(Array.isArray(config.sites));
  assert.equal(via, '2423');
});

test('fetchConfig 明文 JSON 走 raw 路径', async () => {
  const fake = async () => ({ ok: true, status: 200, text: async () => '{"sites":[{"key":"z"}]}' });
  const { config, via } = await fetchConfig('https://x.com/c.json', fake);
  assert.equal(config.sites[0].key, 'z');
  assert.equal(via, 'raw');
});

test('fetchConfig 全部路径失败时抛错并说明原因', async () => {
  const fake = async () => ({ ok: true, status: 200, text: async () => '<html>not json</html>' });
  await assert.rejects(() => fetchConfig('https://x.com/c.json', fake), /无法解析/);
});

// ── T3: UA 阶梯重试 ───────────────────────────────────────────

test('fetchConfig 遇到 403 时按 okhttp → TVBox → 短浏览器 阶梯换 UA', async () => {
  const uas = [];
  let n = 0;
  const fake = async (u, init) => {
    uas.push(init.headers['User-Agent']);
    n++;
    return n < 3
      ? { ok: false, status: 403, text: async () => 'forbidden' }
      : { ok: true, status: 200, text: async () => '{"sites":[{"key":"ok"}]}' };
  };
  const { config } = await fetchConfig('https://x.com/c.json', fake);
  assert.equal(config.sites[0].key, 'ok');
  assert.deepEqual(uas, ['okhttp/3.12.0', 'TVBox/1.0.0', 'Mozilla/5.0']);
});

test('fetchConfig 遇到 500 时不换 UA，只请求一次', async () => {
  let calls = 0;
  const fake = async () => { calls++; return { ok: false, status: 500, text: async () => '' }; };
  await assert.rejects(() => fetchConfig('https://x.com/c.json', fake), /HTTP 500/);
  assert.equal(calls, 1);
});

test('fetchConfig 网络异常时不换 UA，只请求一次', async () => {
  let calls = 0;
  const fake = async () => { calls++; throw new Error('ECONNRESET'); };
  await assert.rejects(() => fetchConfig('https://x.com/c.json', fake), /ECONNRESET/);
  assert.equal(calls, 1);
});

test('fetchConfig 第一发成功时不发多余请求', async () => {
  let calls = 0;
  const fake = async (u, init) => {
    calls++;
    assert.equal(init.headers['User-Agent'], 'okhttp/3.12.0');
    return { ok: true, status: 200, text: async () => '{"sites":[{"key":"a"}]}' };
  };
  await fetchConfig('https://x.com/c.json', fake);
  assert.equal(calls, 1);
});
