import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  fetchBinaryAsset, localizeFeaturedJar, fetchBlueSource, insertPinnedSite,
  localizeSpider, BLUE_SITE_FALLBACK, DEFAULTS,
} from '../daily.mjs';

const fakeFetch = (bytes, status = 200) => async () => ({
  ok: status >= 200 && status < 300,
  status,
  arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  text: async () => bytes.toString('utf8'),
});

test('二进制抓取：PK 头 + md5 相符返回 ok', async () => {
  const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
  const md5 = createHash('md5').update(bytes).digest('hex');
  const r = await fetchBinaryAsset('https://x.test/spider.jar', {
    requirePk: true, expectedMd5: md5, fetchImpl: fakeFetch(bytes),
  });
  assert.equal(r.ok, true);
  assert.equal(r.md5, md5);
  assert.deepEqual(r.buffer, bytes);
});

test('二进制抓取：HTML 错误页被 PK 校验拦下', async () => {
  const r = await fetchBinaryAsset('https://x.test/spider.jar', {
    requirePk: true, fetchImpl: fakeFetch(Buffer.from('<html>404</html>')),
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /PK/);
});

test('二进制抓取：md5 不符返回 md5Mismatch 但不抛错', async () => {
  const r = await fetchBinaryAsset('https://x.test/a.jar', {
    expectedMd5: '0'.repeat(32), fetchImpl: fakeFetch(Buffer.from([0x50, 0x4b])),
  });
  assert.equal(r.ok, false);
  assert.equal(r.md5Mismatch, true);
});

test('二进制抓取：HTTP 404 不抛错，返回失败原因', async () => {
  const r = await fetchBinaryAsset('https://x.test/missing.jar', {
    fetchImpl: fakeFetch(Buffer.from('nope'), 404),
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /404/);
});

test('豆瓣 jar 本地化：md5 相符改相对路径', async () => {
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const md5 = '5c98ab9adb1c5ae8aecc03749fc007fb';
  const featured = {
    jar: `http://w.junce.dpdns.org/pandaQ261201.png;md5;${md5}`,
    api: 'csp_Douban',
  };
  const r = await localizeFeaturedJar(featured, async () => ({ ok: true, buffer: bytes, md5 }));
  assert.equal(r.jar, './pandaQ261201.png;md5;' + md5);
  assert.equal(r.asset.name, 'pandaQ261201.png');
  assert.deepEqual(r.asset.buffer, bytes);
  assert.equal(r.warn, '');
});

test('豆瓣 jar 本地化：md5 不符保留远程并告警', async () => {
  const remote = 'http://w.junce.dpdns.org/pandaQ261201.png;md5;5c98ab9adb1c5ae8aecc03749fc007fb';
  const r = await localizeFeaturedJar({ jar: remote, api: 'csp_Douban' }, async () => ({
    ok: false, md5Mismatch: true, error: 'md5 mismatch',
  }));
  assert.equal(r.jar, remote);
  assert.equal(r.asset, null);
  assert.match(r.warn, /md5/);
});

test('豆瓣 jar 本地化：下载失败保留远程并告警', async () => {
  const remote = 'http://w.junce.dpdns.org/pandaQ261201.png;md5;5c98ab9adb1c5ae8aecc03749fc007fb';
  const r = await localizeFeaturedJar({ jar: remote, api: 'csp_Douban' }, async () => ({
    ok: false, error: 'timeout',
  }));
  assert.equal(r.jar, remote);
  assert.equal(r.asset, null);
  assert.match(r.warn, /timeout/);
});

test('蓝光源抓取：按 api 匹配而不是按名字', async () => {
  const jsm = {
    spider: './jar/spider.jar;md5;eed94600331e52c853b7d62f621967c8',
    sites: [{ key: 'a', name: '改名了', api: 'csp_YunDuo', type: 3, ext: { host: 'https://h.test' } }],
  };
  const r = await fetchBlueSource('https://x.test/jsm.json', 'csp_YunDuo', async () => ({
    ok: true, json: async () => jsm,
  }));
  assert.equal(r.source, 'live');
  assert.equal(r.site.api, 'csp_YunDuo');
  assert.equal(r.site.key, 'bubu-blue');
  assert.equal(r.site.name, '布布·蓝光（固定）');
  assert.deepEqual(r.site.ext, { host: 'https://h.test' });
  assert.equal(r.spider, jsm.spider);
});

test('蓝光源抓取：上游无 csp_YunDuo 用兜底常量', async () => {
  const r = await fetchBlueSource('https://x.test/jsm.json', 'csp_YunDuo', async () => ({
    ok: true, json: async () => ({ sites: [{ key: 'other', api: 'csp_X' }] }),
  }));
  assert.equal(r.source, 'fallback');
  assert.equal(r.site.api, 'csp_YunDuo');
  assert.equal(r.site.ext.finger, BLUE_SITE_FALLBACK.ext.finger);
});

test('蓝光源抓取：网络异常用兜底常量且记录原因', async () => {
  const r = await fetchBlueSource('https://x.test/jsm.json', 'csp_YunDuo', async () => {
    throw new Error('ECONNRESET');
  });
  assert.equal(r.source, 'fallback');
  assert.match(r.error, /ECONNRESET/);
});

test('蓝光源抓取：兜底常量必须自带 spider 声明，否则蓝光无 jar', async () => {
  const r = await fetchBlueSource('https://x.test/jsm.json', 'csp_YunDuo', async () => {
    throw new Error('down');
  });
  assert.match(r.spider, /spider\.jar;md5;[0-9a-f]{32}/,
    '兜底必须带 spider 声明，否则 localizeSpider 返回空 jar，蓝光源继承不含 YunDuo 的全局 spider');
});

test('本地化函数读 runtime.asset 配置，而非写死 DEFAULTS', async () => {
  let captured = null;
  await localizeFeaturedJar(
    { jar: 'http://x.test/pandaQ261201.png;md5;5c98ab9adb1c5ae8aecc03749fc007fb', api: 'csp_Douban' },
    async (url, opts) => { captured = opts; return { ok: false, error: 'stub' }; },
    { timeoutMs: 1234, retries: 7 }
  );
  assert.equal(captured.timeoutMs, 1234);
  assert.equal(captured.retries, 7);

  let spiderOpts = null;
  await localizeSpider(
    './jar/spider.jar;md5;' + 'a'.repeat(32),
    'https://x.test/jsm.json',
    async (url, opts) => { spiderOpts = opts; return { ok: false, error: 'stub' }; },
    { timeoutMs: 5678, retries: 9 }
  );
  assert.equal(spiderOpts.timeoutMs, 5678);
  assert.equal(spiderOpts.retries, 9);
});

test('蓝光源抓取：兜底常量返回独立副本，不被调用方改写', async () => {
  const r = await fetchBlueSource('https://x.test/jsm.json', 'csp_YunDuo', async () => {
    throw new Error('down');
  });
  r.site.ext.host = 'https://mutated.test';
  assert.notEqual(BLUE_SITE_FALLBACK.ext.host, 'https://mutated.test');
});

test('固定站点插入 sites[1]，豆瓣保持 sites[0]', () => {
  const sites = [{ key: 'mrbone-douban' }, { key: 'a' }, { key: 'b' }];
  const r = insertPinnedSite(sites, { key: 'bubu-blue', name: '布布·蓝光（固定）' });
  assert.equal(r.added, true);
  assert.deepEqual(r.sites.map((s) => s.key), ['mrbone-douban', 'bubu-blue', 'a', 'b']);
});

test('固定站点：key 重复不插入', () => {
  const sites = [{ key: 'mrbone-douban' }, { key: 'bubu-blue' }];
  const r = insertPinnedSite(sites, { key: 'bubu-blue' });
  assert.equal(r.added, false);
  assert.equal(r.reason, 'duplicate-key');
});

test('spider 本地化：成功写本地相对路径', async () => {
  const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  const md5 = createHash('md5').update(bytes).digest('hex');
  const jsmUrl = 'https://raw.githubusercontent.com/qist/tvbox/master/jsm.json';
  const r = await localizeSpider(
    './jar/spider.jar;md5;' + md5,
    jsmUrl,
    async () => ({ ok: true, buffer: bytes, md5 })
  );
  assert.equal(r.jar, './spider.jar;md5;' + md5);
  assert.equal(r.asset.name, 'spider.jar');
  assert.equal(r.warn, '');
});

test('spider 本地化：md5 变化告警但不阻断', async () => {
  const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  const actual = createHash('md5').update(bytes).digest('hex');
  const r = await localizeSpider(
    './jar/spider.jar;md5;' + '0'.repeat(32),
    'https://x.test/jsm.json',
    async () => ({ ok: true, buffer: bytes, md5: actual })
  );
  assert.equal(r.jar, './spider.jar;md5;' + actual);
  assert.match(r.warn, /md5 changed/);
});

test('spider 本地化：下载失败退回远程 URL', async () => {
  const r = await localizeSpider(
    './jar/spider.jar;md5;' + 'a'.repeat(32),
    'https://x.test/jsm.json',
    async () => ({ ok: false, error: 'timeout' })
  );
  assert.equal(r.asset, null);
  assert.match(r.jar, /^https:\/\/x\.test\/jar\/spider\.jar;md5;/);
  assert.match(r.warn, /timeout/);
});

test('DEFAULTS 新增 githubBlue 与 asset 段', () => {
  assert.equal(DEFAULTS.source.githubBlue.api, 'csp_YunDuo');
  assert.equal(DEFAULTS.source.githubBlue.url, 'https://raw.githubusercontent.com/qist/tvbox/master/jsm.json');
  assert.equal(DEFAULTS.asset.retries, 2);
});
