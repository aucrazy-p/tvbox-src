import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSourceListHtml, fetchSourceList } from '../daily.mjs';

const HTML = readFileSync('tests/fixtures/source-list.html', 'utf8');

test('解析出全部线路并区分正常/异常', () => {
  const rows = parseSourceListHtml(HTML);
  assert.equal(rows.length, 3);
  assert.equal(rows.filter((r) => r.status === 0).length, 2);
  assert.equal(rows.filter((r) => r.status !== 0).length, 1);
});

test('解析出名称、URL、响应毫秒数', () => {
  const rows = parseSourceListHtml(HTML);
  assert.deepEqual(rows[0], {
    name: '机缘巧盒凯弟1',
    url: 'https://jihulab.com/jyqhkd/kd/-/raw/main/kai.json',
    status: 0,
    speed: 58,
  });
  assert.equal(rows[1].speed, 253);
});

test('页面改版解析出 0 条时抛错，不静默返回空数组', () => {
  assert.throws(() => parseSourceListHtml('<html><body>改版了</body></html>'), /SourceListEmpty/);
});

test('只返回正常线路', async () => {
  const fakeRes = { ok: true, status: 200, text: async () => HTML };
  const list = await fetchSourceList({ url: 'x' }, async () => fakeRes);
  assert.equal(list.length, 2);
  assert.ok(list.every((x) => x.url.startsWith('http')));
});

test('按 URL 去重，同地址只保留第一次出现', async () => {
  const dup = HTML.replace(
    'https://jihulab.com/jyqhkd/kd/-/raw/main/kai.json',
    'http://home.jundie.top:81/top98.json'
  );
  const fakeRes = { ok: true, status: 200, text: async () => dup };
  const list = await fetchSourceList({ url: 'x' }, async () => fakeRes);
  assert.equal(list.length, 1);
  assert.equal(list[0].url, 'http://home.jundie.top:81/top98.json');
});

test('分页全部失败时抛错，错误里带上每个分页的原因', async () => {
  const fakeRes = { ok: false, status: 503, text: async () => '' };
  await assert.rejects(
    () => fetchSourceList({ url: 'x' }, async () => fakeRes),
    /503/
  );
});

test('单仓页与多仓页都抓，合并去重', async () => {
  const manyHtml = HTML.replace(
    'https://jihulab.com/jyqhkd/kd/-/raw/main/kai.json',
    'https://example.com/many.json'
  );
  const hits = [];
  const fake = async (u, init) => {
    if (init && init.method === 'POST') return { ok: true, status: 200, text: async () => '' };
    hits.push(u);
    return { ok: true, status: 200, text: async () => (u.includes('type=many') ? manyHtml : HTML) };
  };
  const list = await fetchSourceList(
    { source: { listUrl: 'https://h.com/jsonlist', luna: { enabled: false }, zhuiju: { enabled: false } } },
    fake
  );
  assert.equal(hits.length, 2);
  assert.ok(hits[1].endsWith('?type=many'));
  assert.ok(list.some((x) => x.url === 'https://example.com/many.json'));
  assert.equal(list.length, 3);
});

test('一个分页挂掉不影响另一个分页的结果', async () => {
  const fake = async (u) =>
    u.includes('type=many')
      ? { ok: false, status: 500, text: async () => '' }
      : { ok: true, status: 200, text: async () => HTML };
  const list = await fetchSourceList({ source: { listUrl: 'https://h.com/jsonlist' } }, fake);
  assert.equal(list.length, 2);
});

test('已带 type 参数的地址不重复追加分页', async () => {
  const hits = [];
  const fake = async (u, init) => {
    if (init && init.method === 'POST') return { ok: true, status: 200, text: async () => '' };
    hits.push(u);
    return { ok: true, status: 200, text: async () => HTML };
  };
  await fetchSourceList(
    { source: { listUrl: 'https://h.com/jsonlist?type=many', luna: { enabled: false }, zhuiju: { enabled: false } } },
    fake
  );
  assert.deepEqual(hits, ['https://h.com/jsonlist?type=many']);
});

// ── T2: 源列表翻页 ────────────────────────────────────────────

const sourceRow = (i, status = 0) =>
  `<label>源${i}</label><input value="https://s${i}.example.com/c.json">` +
  `<a data-status="${status}" data-speed="100"></a>`;

const pageHtml = (from, count, bad = []) =>
  Array.from({ length: count }, (_, k) => {
    const i = from + k;
    return sourceRow(i, bad.includes(i) ? 1 : 0);
  }).join('');

const fakePaged = (pageMap) => async (u, init) => {
  if (init && init.method === 'POST') {
    const paged = Number(new URLSearchParams(init.body).get('paged'));
    const html = pageMap.get(paged) || '';
    return { ok: true, status: 200, text: async () => html };
  }
  const many = u.includes('type=many');
  return { ok: true, status: 200, text: async () => (many ? '' : pageMap.get(1) || '') };
};

test('翻页抓满 4 页：78 条里 6 条异常被筛掉，去重后 72 条', async () => {
  const map = new Map([
    [1, pageHtml(1, 20)],
    [2, pageHtml(21, 20)],
    [3, pageHtml(41, 20, [41, 42])],
    [4, pageHtml(61, 18, [61, 62, 63, 64])],
  ]);
  const list = await fetchSourceList(
    { source: { listUrl: 'https://h.com/jsonlist', pageDelayMs: 0 } },
    fakePaged(map)
  );
  assert.equal(list.length, 72);
  assert.ok(list.every((x) => /^https:/.test(x.url)));
});

test('第 3 页返回空即停止，不死循环到上限', async () => {
  const hits = [];
  const map = new Map([[1, pageHtml(1, 20)], [2, pageHtml(21, 20)]]);
  const fake = async (u, init) => {
    hits.push(init && init.method === 'POST' ? 'POST' : 'GET');
    return fakePaged(map)(u, init);
  };
  await fetchSourceList({ source: { listUrl: 'https://h.com/jsonlist', pageDelayMs: 0 } }, fake);
  assert.equal(hits.filter((x) => x === 'POST').length, 2, '应只翻 2 次');
});

test('第 2 页 HTTP 500 时保留第 1 页结果，不抛错', async () => {
  const calls = [];
  const fake = async (u, init) => {
    if (init && init.method === 'POST') {
      const p = Number(new URLSearchParams(init.body).get('paged'));
      calls.push(p);
      if (p === 2) return { ok: false, status: 500, text: async () => '' };
      return { ok: true, status: 200, text: async () => '' };
    }
    return { ok: true, status: 200, text: async () => (u.includes('type=many') ? '' : pageHtml(1, 3)) };
  };
  const list = await fetchSourceList(
    { source: { listUrl: 'https://h.com/jsonlist', pageDelayMs: 0 } },
    fake
  );
  assert.equal(list.length, 3);
  assert.ok(calls.includes(2));
});

test('单仓整体失败时多仓结果仍可用', async () => {
  const fake = async (u, init) => {
    if (init && init.method === 'POST') return { ok: true, status: 200, text: async () => '' };
    if (u.includes('type=many'))
      return { ok: true, status: 200, text: async () => pageHtml(201, 4) };
    return { ok: false, status: 503, text: async () => '' };
  };
  const list = await fetchSourceList(
    { source: { listUrl: 'https://h.com/jsonlist', pageDelayMs: 0 } },
    fake
  );
  assert.equal(list.length, 4);
});

test('翻页 POST 参数带 type/action/paged/append', async () => {
  const bodies = [];
  const fake = async (u, init) => {
    if (init && init.method === 'POST') {
      bodies.push(new URLSearchParams(init.body));
      return { ok: true, status: 200, text: async () => '' };
    }
    return { ok: true, status: 200, text: async () => (u.includes('type=many') ? pageHtml(201, 1) : pageHtml(1, 2)) };
  };
  await fetchSourceList({ source: { listUrl: 'https://h.com/jsonlist', pageDelayMs: 0 } }, fake);
  assert.equal(bodies.length, 2, '单仓与多仓各翻一页');
  const one = bodies[0];
  assert.equal(one.get('page'), 'source');
  assert.equal(one.get('type'), 'one');
  assert.equal(one.get('action'), 'load');
  assert.equal(one.get('paged'), '2');
  assert.equal(one.get('append'), 'list-home');
  assert.equal(bodies[1].get('type'), 'many');
});

test('POST 地址为站点 /ajax/load', async () => {
  const urls = [];
  const fake = async (u, init) => {
    if (init && init.method === 'POST') {
      urls.push(u);
      return { ok: true, status: 200, text: async () => '' };
    }
    return { ok: true, status: 200, text: async () => (u.includes('type=many') ? '' : pageHtml(1, 2)) };
  };
  await fetchSourceList({ source: { listUrl: 'https://h.com/jsonlist', pageDelayMs: 0 } }, fake);
  assert.ok(urls.every((u) => u === 'https://h.com/ajax/load'), JSON.stringify(urls));
});
