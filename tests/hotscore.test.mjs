import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchOne, scoreHotSearch } from '../daily.mjs';

const NOW = Date.parse('2026-12-02 12:00:00');

const hitRes = (title, time, remarks) => ({
  ok: true, status: 200, text: async () => JSON.stringify({
    list: [{ vod_name: title, vod_time: time, vod_remarks: remarks }],
  }),
});

test('searchOne 按 wd 参数搜索并精确匹配片名，返回时效与集数', async () => {
  let url = '';
  const fake = async (u) => { url = u; return hitRes('古乐风华录', '2026-12-02 09:00:00', '更新至第8集'); };
  const r = await searchOne('https://x.com/api.php/provide/vod/', '古乐风华录', { fetchImpl: fake });
  assert.equal(r.hit, true);
  assert.equal(r.ep, 8);
  assert.equal(r.ongoing, true);
  assert.ok(r.time.includes('2026-12-02'));
  assert.ok(url.includes('wd=' + encodeURIComponent('古乐风华录')));
});

test('searchOne 对同名但不完全相等的片不误判命中', async () => {
  const fake = async () => hitRes('古乐风华录 第二部', '2026-12-02 09:00:00', '更新至第8集');
  const r = await searchOne('https://x.com/api/', '古乐风华录', { fetchImpl: fake });
  assert.equal(r.hit, false);
});

test('searchOne 搜不到或接口失败时不抛错，hit=false', async () => {
  const empty = async () => ({ ok: true, status: 200, text: async () => '{"list":[]}' });
  assert.equal((await searchOne('https://x.com/api/', 'A', { fetchImpl: empty })).hit, false);
  const bad = async () => { throw new Error('ECONNRESET'); };
  const r = await searchOne('https://x.com/api/', 'A', { fetchImpl: bad });
  assert.equal(r.hit, false);
  assert.match(r.error, /ECONNRESET/);
});

test('scoreHotSearch 命中数/10 算覆盖率，完结片只计覆盖不计时效', () => {
  const all = [
    { key: 'A', searches: [
      { title: '剧1', hit: true, time: '2026-12-02 11:00:00', ep: 10, ongoing: true },
      { title: '剧2', hit: true, time: '2026-12-01 11:00:00', ep: 20, ongoing: false },
    ] },
  ];
  const map = scoreHotSearch(all, { nowMs: NOW, total: 10 });
  const s = map.get('A');
  assert.equal(s.coverage, 0.2);
  assert.equal(s.hits, 2);
  assert.ok(s.leadScore > 0, '连载剧应参与领先度');
});

test('scoreHotSearch 时效分：更新越近分越高', () => {
  const mk = (time) => ({ key: 'X', searches: [
    { title: '剧1', hit: true, time, ep: 10, ongoing: true },
  ] });
  const fresh = scoreHotSearch([mk('2026-12-02 11:30:00')], { nowMs: NOW, total: 10 }).get('X');
  const stale = scoreHotSearch([mk('2026-11-28 11:00:00')], { nowMs: NOW, total: 10 }).get('X');
  assert.ok(fresh.freshnessScore > stale.freshnessScore, `fresh=${fresh.freshnessScore} stale=${stale.freshnessScore}`);
});

test('scoreHotSearch 集数领先度 = 本站集数 / 全网最大集数', () => {
  const all = [
    { key: 'A', searches: [
      { title: '剧1', hit: true, time: '2026-12-02 11:00:00', ep: 10, ongoing: true },
      { title: '剧2', hit: true, time: '2026-12-02 11:00:00', ep: 40, ongoing: true },
    ] },
    { key: 'B', searches: [
      { title: '剧1', hit: true, time: '2026-12-02 11:00:00', ep: 8, ongoing: true },
      { title: '剧2', hit: true, time: '2026-12-02 11:00:00', ep: 40, ongoing: true },
    ] },
  ];
  const map = scoreHotSearch(all, { nowMs: NOW, total: 2 });
  assert.ok(map instanceof Map);
  assert.equal(map.get('A').leadScore, 1, 'A 两部都达全网最快');
  assert.ok(Math.abs(map.get('B').leadScore - 0.9) < 0.01, 'B=(8/10+40/40)/2=0.9，实际' + map.get('B').leadScore);
});

test('scoreHotSearch 防刷：集数超过全网最快按 1.0 截断', () => {
  const all = [
    { key: 'S', searches: [{ title: '剧1', hit: true, time: '2026-12-02 11:00:00', ep: 99, ongoing: true }] },
    { key: 'A', searches: [{ title: '剧1', hit: true, time: '2026-12-02 11:00:00', ep: 12, ongoing: true }] },
  ];
  const map = scoreHotSearch(all, { nowMs: NOW, total: 1 });
  assert.ok(map.get('S').leadScore <= 1.001);
});

test('scoreHotSearch 全未命中时 coverage=0 且各分为 0', () => {
  const all = [{ key: 'X', searches: [{ title: '剧1', hit: false, time: '', ep: null, ongoing: true }] }];
  const s = scoreHotSearch(all, { nowMs: NOW, total: 1 }).get('X');
  assert.equal(s.coverage, 0);
  assert.equal(s.leadScore, 0);
});

test('searchOne 区分「答了且有片单」与「空列表」，供 playable-fallback 判定', async () => {
  const withList = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ list: [{ vod_name: '别的剧' }] }) });
  const r1 = await searchOne('https://x.com/api/', '古乐风华录', { fetchImpl: withList });
  assert.equal(r1.hit, false);
  assert.equal(r1.error, '');
  assert.equal(r1.hasResults, true, '有片单但没这部热片，说明站点内容活着');

  const empty = async () => ({ ok: true, status: 200, text: async () => '{"list":[]}' });
  const r2 = await searchOne('https://x.com/api/', '古乐风华录', { fetchImpl: empty });
  assert.equal(r2.hasResults, false, '空列表要留着给短词兜底');

  const broken = async () => ({ ok: false, status: 500, text: async () => '' });
  const r3 = await searchOne('https://x.com/api/', '古乐风华录', { fetchImpl: broken });
  assert.equal(r3.hasResults, false);
  assert.match(r3.error, /HTTP 500/);
});
