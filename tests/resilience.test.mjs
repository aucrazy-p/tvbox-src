import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fetchConfig, fetchSourceList, DEFAULTS } from '../daily.mjs';

const cachePath = (dir, url) =>
  join(dir, createHash('sha1').update(url).digest('hex').slice(0, 16) + '.json');

test('fetchConfig 瞬态错误（ECONNRESET）按 retries 重试后成功', async () => {
  let calls = 0;
  const fake = async () => {
    calls++;
    if (calls <= 2) throw new Error('ECONNRESET');
    return { ok: true, status: 200, text: async () => '{"sites":[{"key":"ok"}]}' };
  };
  const { config, via } = await fetchConfig('https://x.com/c.json', fake, { retries: 2 });
  assert.equal(config.sites[0].key, 'ok');
  assert.equal(via, 'raw');
  assert.equal(calls, 3);
});

test('fetchConfig 确定性错误（500）不重试', async () => {
  let calls = 0;
  const fake = async () => { calls++; return { ok: false, status: 500, text: async () => '' }; };
  await assert.rejects(() => fetchConfig('https://x.com/c.json', fake, { retries: 2 }), /HTTP 500/);
  assert.equal(calls, 1);
});

test('fetchConfig 全部失败时读 last-good 缓存继续参与聚合', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tvbox-lg-'));
  const url = 'https://x.com/cached.json';
  mkdirSync(dir, { recursive: true });
  writeFileSync(cachePath(dir, url), JSON.stringify({ sites: [{ key: 'old' }] }));
  const fake = async () => { throw new Error('ETIMEDOUT'); };
  const { config, via } = await fetchConfig(url, fake, { retries: 0, lastGoodDir: dir });
  assert.equal(via, 'cached');
  assert.equal(config.sites[0].key, 'old');
});

test('fetchConfig 成功时写 last-good 缓存', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tvbox-lg-'));
  const url = 'https://x.com/fresh.json';
  const fake = async () => ({ ok: true, status: 200, text: async () => '{"sites":[{"key":"fresh"}]}' });
  await fetchConfig(url, fake, { lastGoodDir: dir });
  assert.ok(existsSync(cachePath(dir, url)));
  assert.equal(JSON.parse(readFileSync(cachePath(dir, url), 'utf8')).sites[0].key, 'fresh');
});

test('fetchSourceList 合并 extraUrls 中的三个新源', async () => {
  const fake = async (u, init) => {
    if (init && init.method === 'POST') return { ok: true, status: 200, text: async () => '' };
    return { ok: true, status: 200, text: async () => (String(u).includes('type=many') ? '' : '<label>源</label><input value="https://a.com/x.json"><a data-status="0" data-speed="1"></a>') };
  };
  const list = await fetchSourceList({
    source: {
      listUrl: 'https://h.com/jsonlist',
      pageDelayMs: 0,
      extraUrls: [
        { name: '肥猫', url: 'https://6296.kstore.vip/facat.json' },
        { name: '老刘备', url: 'https://raw.liucn.cc/box/m.json' },
        { name: '饭太硬', url: 'http://www.xn--sss604efuw.net/tv' },
      ],
    },
  }, fake);
  assert.equal(list.length, 4);
  assert.ok(list.some((x) => x.name === '肥猫' && x.url.includes('kstore.vip')));
  assert.ok(list.some((x) => x.name === '饭太硬' && x.url.includes('xn--')));
});

test('extraUrls 与列表页地址重复时只保留一条', async () => {
  const dup = 'https://a.com/x.json';
  const fake = async (u, init) => {
    if (init && init.method === 'POST') return { ok: true, status: 200, text: async () => '' };
    return { ok: true, status: 200, text: async () => (String(u).includes('type=many') ? '' : `<label>源</label><input value="${dup}"><a data-status="0" data-speed="1"></a>`) };
  };
  const list = await fetchSourceList({
    source: { listUrl: 'https://h.com/jsonlist', pageDelayMs: 0, extraUrls: [dup] },
  }, fake);
  assert.equal(list.length, 1);
});

test('DEFAULTS 内置三个新源与缓存/重试配置', () => {
  assert.equal(DEFAULTS.source.extraUrls.length, 3);
  assert.ok(DEFAULTS.source.extraUrls.some((x) => x.name === '肥猫'));
  assert.ok(DEFAULTS.source.lastGoodDir);
  assert.ok(DEFAULTS.source.retries >= 1);
});
