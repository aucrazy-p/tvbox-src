import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probeOne, probeAll, buildProbeTarget } from '../daily.mjs';

const okRes = (bytes = 2048) => ({ ok: true, status: 200, text: async () => 'x'.repeat(bytes) });

test('buildProbeTarget 对 CMS 站点拼 ac=list', () => {
  const t = buildProbeTarget({ key: 'k', type: 1, api: 'https://a.com/api.php/provide/vod' }, null);
  assert.equal(t.kind, 'cms');
  assert.equal(t.url, 'https://a.com/api.php/provide/vod?ac=list');
});

test('buildProbeTarget 对已带 ? 的 CMS 地址用 & 追加', () => {
  const t = buildProbeTarget({ key: 'k', type: 0, api: 'https://a.com/api?x=1' }, null);
  assert.equal(t.url, 'https://a.com/api?x=1&ac=list');
});

test('buildProbeTarget 对 csp 站点取已解析的源站', () => {
  const map = new Map([['k', { origin: 'https://o.com/', domain: 'o.com', pan: null }]]);
  const t = buildProbeTarget({ key: 'k', type: 3, api: 'csp_XBPQ' }, map);
  assert.equal(t.kind, 'csp');
  assert.equal(t.url, 'https://o.com/');
  assert.equal(t.domain, 'o.com');
});

test('buildProbeTarget 对未解析出源站的 csp 返回 null', () => {
  assert.equal(buildProbeTarget({ key: 'k', type: 3, api: 'csp_XBPQ' }, new Map()), null);
});

test('buildProbeTarget 对 type3 且 api 是 http 直接测该地址', () => {
  const t = buildProbeTarget({ key: 'k', type: 3, api: 'https://js.example.com/drpy2.min.js' }, null);
  assert.equal(t.kind, 'script');
  assert.equal(t.url, 'https://js.example.com/drpy2.min.js');
});

test('buildProbeTarget 对无法测速的类型返回 null', () => {
  assert.equal(buildProbeTarget({ key: 'k', type: 3, api: 'assets://x/a.js' }, null), null);
  assert.equal(buildProbeTarget({ key: 'k', type: 4, api: '' }, null), null);
});

test('validate=cms 时要求返回 JSON 且含非空 list', async () => {
  const r = await probeOne('https://x/', {
    timeoutMs: 1000,
    validate: 'cms',
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ list: [{ id: 1 }] }) }),
  });
  assert.equal(r.ok, true);
});

test('validate=cms 时纯 HTML 判为不 ok', async () => {
  const r = await probeOne('https://x/', {
    timeoutMs: 1000,
    validate: 'cms',
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => '<html>' + 'x'.repeat(2000) }),
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /不是 JSON|list/i);
});

test('validate=cms 时 list 为空数组判为不 ok', async () => {
  const r = await probeOne('https://x/', {
    timeoutMs: 1000,
    validate: 'cms',
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ list: [] }) }),
  });
  assert.equal(r.ok, false);
});

test('200 且响应体 >= 1KB 判为 ok，记录 ttfb 与字节数', async () => {
  const r = await probeOne('https://x/', { timeoutMs: 1000, fetchImpl: async () => okRes(2048) });
  assert.equal(r.ok, true);
  assert.equal(r.status, 200);
  assert.equal(r.bytes, 2048);
  assert.ok(typeof r.ttfbMs === 'number' && r.ttfbMs >= 0);
});

test('响应体过小判为不 ok（空壳页/拦截页）', async () => {
  const r = await probeOne('https://x/', { timeoutMs: 1000, fetchImpl: async () => okRes(100) });
  assert.equal(r.ok, false);
  assert.match(r.error, /内容过小/);
});

test('非 2xx 判为不 ok', async () => {
  const r = await probeOne('https://x/', {
    timeoutMs: 1000,
    fetchImpl: async () => ({ ok: false, status: 404, text: async () => 'x'.repeat(4096) }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.status, 404);
});

test('抛错时记为不 ok 并保留原因', async () => {
  const r = await probeOne('https://x/', {
    timeoutMs: 1000,
    fetchImpl: async () => { throw new Error('ECONNRESET'); },
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /ECONNRESET/);
});

test('并发池不超过上限，结果条数等于输入', async () => {
  let running = 0;
  let peak = 0;
  const fake = async () => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 10));
    running--;
    return okRes();
  };
  const items = Array.from({ length: 20 }, (_, i) => ({ key: 'k' + i, url: 'https://x/' + i }));
  const out = await probeAll(items, { concurrency: 4, timeoutMs: 1000, budgetMs: 60000, fetchImpl: fake });
  assert.equal(out.length, 20);
  assert.ok(peak <= 4, 'peak=' + peak);
});

test('超出预算的条目记为超时，不无限等待', async () => {
  const fake = () => new Promise(() => {});
  const out = await probeAll([{ key: 'k', url: 'https://x/' }], {
    concurrency: 1,
    timeoutMs: 50,
    budgetMs: 100,
    fetchImpl: fake,
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].ok, false);
  assert.match(out[0].error, /timeout|超时/i);
});

test('结果带回输入的 key，便于回填站点', async () => {
  const out = await probeAll([{ key: 'abc', url: 'https://x/' }], {
    concurrency: 1,
    timeoutMs: 1000,
    budgetMs: 60000,
    fetchImpl: async () => okRes(),
  });
  assert.equal(out[0].key, 'abc');
  assert.equal(out[0].url, 'https://x/');
});

test('buildProbeTarget 对有真实 API 的 csp 站改为测 CMS 接口', () => {
  const map = new Map([['k', {
    origin: 'https://o.com/', domain: 'o.com', pan: null,
    api: 'https://o.com/api.php/provide/vod/', kind: 'cms',
  }]]);
  const t = buildProbeTarget({ key: 'k', type: 3, api: 'csp_XBPQ' }, map);
  assert.equal(t.kind, 'cms');
  assert.equal(t.url, 'https://o.com/api.php/provide/vod/?ac=list');
  assert.equal(t.origin, 'https://o.com/');
});

test('buildProbeTarget 对无 API 的 csp 站保持测首页并标 web', () => {
  const map = new Map([['k', {
    origin: 'https://o.com/', domain: 'o.com', pan: null, api: null, kind: 'web',
  }]]);
  const t = buildProbeTarget({ key: 'k', type: 3, api: 'csp_XBPQ' }, map);
  assert.equal(t.kind, 'csp');
  assert.equal(t.url, 'https://o.com/');
});

test('probeOne 遇 403 时换 UA 重试并记录成功那次的 TTFB', async () => {
  const uas = [];
  let n = 0;
  const fake = async (u, init) => {
    uas.push(init.headers['User-Agent']);
    n++;
    return n < 2
      ? { ok: false, status: 403, text: async () => '' }
      : okRes(2048);
  };
  const r = await probeOne('https://x/', { timeoutMs: 1000, fetchImpl: fake });
  assert.equal(r.ok, true);
  assert.deepEqual(uas, ['okhttp/3.12.0', 'TVBox/1.0.0']);
});

test('probeOne 遇 500 不换 UA', async () => {
  let calls = 0;
  const fake = async () => { calls++; return { ok: false, status: 500, text: async () => '' }; };
  const r = await probeOne('https://x/', { timeoutMs: 1000, fetchImpl: fake });
  assert.equal(r.ok, false);
  assert.equal(r.status, 500);
  assert.equal(calls, 1);
});
