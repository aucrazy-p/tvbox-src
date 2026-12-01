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
  const fake = async (u) => {
    hits.push(u);
    return { ok: true, status: 200, text: async () => (u.includes('type=many') ? manyHtml : HTML) };
  };
  const list = await fetchSourceList({ source: { listUrl: 'https://h.com/jsonlist' } }, fake);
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
  const fake = async (u) => {
    hits.push(u);
    return { ok: true, status: 200, text: async () => HTML };
  };
  await fetchSourceList({ source: { listUrl: 'https://h.com/jsonlist?type=many' } }, fake);
  assert.deepEqual(hits, ['https://h.com/jsonlist?type=many']);
});
