import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchPlayUrl, applyHardElimination, computeFinalScore, rankAndSelect } from '../daily.mjs';

/** 造一个只认 JSON 的假 fetch，按 url 返回预设 body，并记录调用顺序 */
function mockFetch(routes) {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    const body = routes[url];
    if (body === undefined) return { ok: false, status: 404, text: async () => '' };
    return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body };
  };
  impl.calls = calls;
  return impl;
}

const detailBody = (list) => ({ code: 1, list });

test('fetchPlayUrl 列表已给完整 m3u8 时只发一次请求', async () => {
  const api = 'https://a.com/api.php/provide/vod';
  const impl = mockFetch({
    [`${api}?ac=videolist&pg=1`]: detailBody([
      { vod_id: 1, vod_name: '片A', vod_play_url: '第01集$https://p.com/a/index.m3u8#第02集$https://p.com/a/2.m3u8' },
    ]),
  });
  const r = await fetchPlayUrl(api, { fetchImpl: impl });
  assert.equal(r.ok, true);
  assert.equal(r.m3u8, 'https://p.com/a/index.m3u8');
  assert.equal(r.via, 'list');
  assert.equal(impl.calls.length, 1);
});

test('fetchPlayUrl 列表给截断的 index.m3u 时走 ids 取完整地址', async () => {
  const api = 'https://b.com/api.php/provide/vod';
  const impl = mockFetch({
    [`${api}?ac=videolist&pg=1`]: detailBody([
      { vod_id: 77, vod_name: '片B', vod_play_url: '第01集$https://p.com/b/index.m3u' },
    ]),
    [`${api}?ac=detail&ids=77`]: detailBody([
      { vod_id: 77, vod_name: '片B', vod_play_url: '第01集$https://p.com/b/index.m3u8#第02集$https://p.com/b/2.m3u8' },
    ]),
  });
  const r = await fetchPlayUrl(api, { fetchImpl: impl });
  assert.equal(r.ok, true);
  assert.equal(r.m3u8, 'https://p.com/b/index.m3u8');
  assert.equal(r.via, 'ids');
  assert.equal(r.vodId, '77');
});

test('fetchPlayUrl 首条没有播放地址时自动试第二条', async () => {
  const api = 'https://c.com/api.php/provide/vod';
  const impl = mockFetch({
    [`${api}?ac=videolist&pg=1`]: detailBody([
      { vod_id: 1, vod_name: '预告', vod_play_url: '' },
      { vod_id: 2, vod_name: '正片', vod_play_url: '第01集$https://p.com/c/index.m3u8' },
    ]),
  });
  const r = await fetchPlayUrl(api, { fetchImpl: impl });
  assert.equal(r.ok, true);
  assert.equal(r.m3u8, 'https://p.com/c/index.m3u8');
  assert.equal(r.vodName, '正片');
});

test('fetchPlayUrl 全部失败时返回 ok:false 且不抛错', async () => {
  const api = 'https://d.com/api.php/provide/vod';
  const impl = mockFetch({
    [`${api}?ac=videolist&pg=1`]: detailBody([{ vod_id: 1, vod_name: '空', vod_play_url: '' }]),
    [`${api}?ac=detail&ids=1`]: detailBody([{ vod_id: 1, vod_name: '空', vod_play_url: '' }]),
  });
  const r = await fetchPlayUrl(api, { fetchImpl: impl });
  assert.equal(r.ok, false);
  assert.equal(r.m3u8, '');
  assert.ok(r.error);
});

test('fetchPlayUrl 在多线路（$$$ 分隔）里挑出完整 m3u8', async () => {
  const api = 'https://g.com/api.php/provide/vod';
  const impl = mockFetch({
    [`${api}?ac=videolist&pg=1`]: detailBody([
      {
        vod_id: 1,
        vod_name: '多线路',
        vod_play_url:
          '第1集$https://play.hhuus.com/play/abc#第2集$https://play.hhuus.com/play/def' +
          '$$$第1集$https://play.hhuus.com/play/abc/index.m3u8#第2集$https://play.hhuus.com/play/def/index.m3u8',
      },
    ]),
  });
  const r = await fetchPlayUrl(api, { fetchImpl: impl });
  assert.equal(r.ok, true);
  assert.equal(r.m3u8, 'https://play.hhuus.com/play/abc/index.m3u8');
});

test('fetchPlayUrl videolist 被拒时回退 ac=detail&pg=1', async () => {
  const api = 'https://e.com/api.php/provide/vod';
  const impl = async (url) => {
    if (url.includes('ac=videolist')) return { ok: false, status: 403, text: async () => '' };
    if (url.includes('ac=detail&pg=1')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(detailBody([
          { vod_id: 9, vod_name: '片E', vod_play_url: '第01集$https://p.com/e/index.m3u8' },
        ])),
      };
    }
    return { ok: false, status: 404, text: async () => '' };
  };
  const r = await fetchPlayUrl(api, { fetchImpl: impl });
  assert.equal(r.ok, true);
  assert.equal(r.m3u8, 'https://p.com/e/index.m3u8');
});

test('fetchPlayUrl 两种 ac 都空时回退到根地址', async () => {
  const api = 'https://f.com/api.php/provide/vod';
  const impl = async (url) => {
    if (!url.includes('?')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(detailBody([
          { vod_id: 3, vod_name: '片F', vod_play_url: '第01集$https://p.com/f/index.m3u8' },
        ])),
      };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(detailBody([])) };
  };
  const r = await fetchPlayUrl(api, { fetchImpl: impl });
  assert.equal(r.ok, true);
  assert.equal(r.m3u8, 'https://p.com/f/index.m3u8');
});

test('applyHardElimination requirePlayable 不淘汰网盘/磁力单列', () => {
  const kept = applyHardElimination(
    [{ key: 'pan', pan: 'B' }, { key: 'cms', mbps: 2 }, { key: 'dead', mbps: 0 }],
    { requirePlayable: true }
  );
  assert.deepEqual(kept.map((x) => x.key).sort(), ['cms', 'pan']);
});

test('fetchPlayUrl 有总预算，慢站不会把超时放大成数倍', async () => {
  const api = 'https://slow.com/api.php/provide/vod';
  let calls = 0;
  const impl = async () => {
    calls++;
    await new Promise((r) => setTimeout(r, 60));
    return { ok: false, status: 500, text: async () => '' };
  };
  const t0 = Date.now();
  const r = await fetchPlayUrl(api, { fetchImpl: impl, timeoutMs: 500, totalMs: 200 });
  const cost = Date.now() - t0;
  assert.equal(r.ok, false);
  assert.ok(cost < 600, `总耗时 ${cost}ms 应受 totalMs 约束`);
  assert.ok(calls <= 4, `请求次数 ${calls} 应受预算约束`);
});

test('applyHardElimination requirePlayable 时淘汰没有速率证据的站', () => {
  const list = [
    { key: 'a', mbps: 0 },
    { key: 'b', mbps: 1.2 },
    { key: 'c' },
  ];
  const kept = applyHardElimination(list, { requirePlayable: true });
  assert.deepEqual(kept.map((x) => x.key), ['b']);
});

test('applyHardElimination requirePlayable=false 时保留未验证站（旧行为）', () => {
  const list = [{ key: 'a', mbps: 0 }, { key: 'b', mbps: 1.2 }];
  const kept = applyHardElimination(list, { requirePlayable: false });
  assert.deepEqual(kept.map((x) => x.key), ['a', 'b']);
});

test('排序时已验证可播的站排在未验证站之前，即使分数更低', () => {
  const base = {
    type: 0, api: 'https://x.com/api', ok: true, pan: null,
    coverage: 0, leadScore: 0, freshnessScore: 0, segOk: 1, segTotal: 1,
  };
  const out = rankAndSelect(
    [
      { ...base, key: 'unverified', domain: 'u.com', ttfbMs: 10, mbps: 0, score: 90 },
      { ...base, key: 'verified', domain: 'v.com', ttfbMs: 900, mbps: 3, score: 40 },
    ],
    { topN: 66, useScore: true }
  );
  assert.equal(out.main[0].key, 'verified');
});

test('验证通过的站不足 topN 时按实际数量返回，不补位', () => {
  const base = {
    type: 0, ok: true, pan: null, coverage: 0, leadScore: 0, freshnessScore: 0, segOk: 1, segTotal: 1,
  };
  const out = rankAndSelect(
    [
      { ...base, key: 'a', domain: 'a.com', api: 'https://a.com/x', ttfbMs: 10, mbps: 2 },
      { ...base, key: 'b', domain: 'b.com', api: 'https://b.com/x', ttfbMs: 20, mbps: 0 },
    ],
    { topN: 66, useScore: true, requirePlayable: true }
  );
  assert.equal(out.main.length, 1);
  assert.equal(out.main[0].key, 'a');
});

test('computeFinalScore 未提供 height 时与旧值完全一致', () => {
  const x = { ok: true, ttfbMs: 100, mbps: 2, segOk: 3, segTotal: 3, firstSegTtfbMs: 200, leadScore: 1, coverage: 0.8, freshnessScore: 0.5 };
  assert.equal(computeFinalScore({ ...x, height: undefined }), computeFinalScore(x));
});
