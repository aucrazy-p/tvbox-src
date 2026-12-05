import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchPlayUrl, derivePlayTotalMs, applyHardElimination, computeFinalScore, rankAndSelect, selectDeepPool, siteReferer, probePlayback, parseM3u8, scoreHotSearch, explainEligibleFunnel } from '../daily.mjs';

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

test('fetchPlayUrl 域名解析不到时不再空耗其余端点', async () => {
  let calls = 0;
  const impl = async () => {
    calls++;
    throw Object.assign(new Error('getaddrinfo ENOTFOUND dead.com'), { code: 'ENOTFOUND' });
  };
  const r = await fetchPlayUrl('https://dead.com/api.php/provide/vod', { fetchImpl: impl, timeoutMs: 300 });
  assert.equal(r.ok, false);
  assert.equal(r.error, '接口不可达');
  assert.equal(calls, 1, `三个端点同域名，不该重复请求，实际 ${calls} 次`);
});

test('fetchPlayUrl 首端点超时不算硬失败，仍试下一端点', async () => {
  const api = 'https://slow-one.com/api.php/provide/vod';
  const tried = [];
  const impl = async (url) => {
    tried.push(url);
    if (url.includes('ac=videolist')) {
      // 模拟服务端对 videolist 特别慢后被 abort
      throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ list: [
        { vod_id: 3, vod_name: '片', vod_play_url: '第01集$https://p.com/y/index.m3u8' },
      ] }),
    };
  };
  const r = await fetchPlayUrl(api, { fetchImpl: impl, timeoutMs: 500 });
  assert.equal(r.ok, true, '超时不该导致整站被放弃');
  assert.equal(r.via, 'list');
  assert.ok(tried.length >= 2, `应继续试 detail 端点，实际 ${tried.length} 次`);
});

test('fetchPlayUrl 端点可达但 404 时继续试下一个端点', async () => {
  const api = 'https://live.com/api.php/provide/vod';
  const tried = [];
  const impl = async (url) => {
    tried.push(url);
    if (url.includes('ac=videolist')) return { ok: false, status: 404, text: async () => '' };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ list: [
        { vod_id: 1, vod_name: '片', vod_play_url: '第01集$https://p.com/x/index.m3u8' },
      ] }),
    };
  };
  const r = await fetchPlayUrl(api, { fetchImpl: impl, timeoutMs: 500 });
  assert.equal(r.ok, true);
  assert.equal(r.via, 'list');
  assert.ok(tried.length >= 2, `应继续试第二个端点，实际 ${tried.length} 次`);
});

test('applyHardElimination requirePlayable 时网盘/磁力一并淘汰（不再单列）', () => {
  const kept = applyHardElimination(
    [{ key: 'pan', pan: 'B' }, { key: 'cms', mbps: 2 }, { key: 'dead', mbps: 0 }],
    { requirePlayable: true }
  );
  assert.deepEqual(kept.map((x) => x.key), ['cms']);
});

test('applyHardElimination 无条件丢弃网盘/磁力 B 类，不看 requirePlayable', () => {
  const kept = applyHardElimination(
    [
      { key: 'pan', pan: 'B', mbps: 5, segOk: 1, segTotal: 1 },
      { key: 'cms', mbps: 2 },
    ],
    {}
  );
  assert.deepEqual(kept.map((x) => x.key), ['cms']);
});

test('fetchPlayUrl 总预算耗尽即停，不把 3 个端点的超时叠成 3 倍', async () => {
  const api = 'https://slow.com/api.php/provide/vod';
  let calls = 0;
  // 完全不响应的站：只有 abort 才会结束
  const impl = (url, opts = {}) => {
    calls++;
    return new Promise((_, reject) => {
      const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      const sig = opts.signal;
      if (sig) {
        if (sig.aborted) return abort();
        sig.addEventListener('abort', abort, { once: true });
      }
    });
  };
  const t0 = Date.now();
  const r = await fetchPlayUrl(api, { fetchImpl: impl, timeoutMs: 800, totalMs: 1000 });
  const cost = Date.now() - t0;
  assert.equal(r.ok, false);
  // 没有总预算时 3 端点 × 800ms ≈ 2400ms；有预算必须明显更短
  assert.ok(cost < 1900, `总耗时 ${cost}ms 说明总预算没生效`);
  assert.ok(cost >= 700, `总耗时 ${cost}ms 过短，超时等待没走到`);
  assert.ok(calls <= 3, `请求次数 ${calls} 超过端点数`);
});

test('单站取流总预算按端点数推导，第 3 个端点不会被饿死', () => {
  // 默认 searchTimeoutMs=10000 时，总预算必须容得下 3 个端点各跑满一次
  const auto = derivePlayTotalMs(10000, 0);
  assert.ok(auto >= 10000 * 3, `自动预算 ${auto}ms 不足以让 3 个端点各跑满`);
  assert.equal(derivePlayTotalMs(12000, 0), 38000);
  // 显式给了就尊重显式值
  assert.equal(derivePlayTotalMs(12000, 50000), 50000);
  // 参数缺失时退回默认 12000
  assert.equal(derivePlayTotalMs(undefined, undefined), 38000);
  assert.equal(derivePlayTotalMs(0, 0), 38000);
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

// ── 深探候选池：脚本站必须被挡在取流之外 ─────────────────────────
// 2026-12-03 VPS：深探 40 只有 3 个可测，因为按 TTFB 取前 40 时，
// api 是 .js 的脚本站（20~96ms）先把池子占满了，它们永远产不出 m3u8。
test('selectDeepPool 排除 type3 脚本站，只留 CMS 直连', () => {
  const pool = selectDeepPool([
    { key: 'script', ok: true, kind: 'script', api: 'https://c.com/x.js', ttfbMs: 20 },
    { key: 'cms', ok: true, kind: 'cms', api: 'https://a.com/api.php/provide/vod', ttfbMs: 500 },
    { key: 'csp-root', ok: true, kind: 'csp', api: 'https://b.com', ttfbMs: 100 },
    { key: 'dead', ok: false, kind: 'cms', api: 'https://d.com/api.php', ttfbMs: 10 },
    { key: 'pan', ok: true, kind: 'cms', api: 'https://e.com/api.php', pan: 'B', ttfbMs: 30 },
  ]);
  assert.deepEqual(pool.map((x) => x.key), ['cms']);
});

test('selectDeepPool 按 TTFB 升序，慢站排后面', () => {
  const pool = selectDeepPool([
    { key: 'slow', ok: true, kind: 'cms', api: 'https://a.com/api.php', ttfbMs: 3000 },
    { key: 'fast', ok: true, kind: 'cms', api: 'https://b.com/api.php', ttfbMs: 120 },
  ]);
  assert.deepEqual(pool.map((x) => x.key), ['fast', 'slow']);
});

/** 造一个播放测试用的假 fetch：m3u8 正常，分片按参数成功/403/抛错 */
function playFetch({ segOk = true, segStatus = 200, throwErr = null } = {}) {
  return async (url) => {
    if (String(url).endsWith('.m3u8')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          '#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nseg0.ts\n#EXTINF:10,\nseg1.ts\n#EXTINF:10,\nseg2.ts\n',
      };
    }
    if (throwErr) throw throwErr;
    if (!segOk) return { ok: false, status: segStatus, text: async () => '' };
    return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('x'.repeat(2048)) };
  };
}

test('probePlayback 分片 403 时错误带上 HTTP 状态，不再笼统说全失败', async () => {
  const r = await probePlayback('https://p.com/a/index.m3u8', {
    fetchImpl: playFetch({ segOk: false, segStatus: 403 }),
  });
  assert.equal(r.mbps, 0);
  assert.match(r.error, /HTTP 403/);
  assert.deepEqual(r.segFails, ['HTTP 403']);
});

test('probePlayback 分片超时时错误信息标明超时', async () => {
  const err = Object.assign(new Error('timeout after 8000ms'), { name: 'TimeoutError' });
  const r = await probePlayback('https://p.com/a/index.m3u8', {
    fetchImpl: playFetch({ throwErr: err }),
  });
  assert.equal(r.mbps, 0);
  assert.match(r.error, /超时/);
});

test('siteReferer 取站点根，丢掉接口路径与查询串', () => {
  assert.equal(siteReferer('https://a.com/api.php/provide/vod/?ac=list'), 'https://a.com/');
  assert.equal(siteReferer('not-a-url'), 'not-a-url');
});

test('fetchPlayUrl：videolist 返回 HTML 时仍回退到 detail，不误判接口不可达', async () => {
  const api = 'https://h.com/api.php/provide/vod';
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    if (url.includes('ac=videolist')) {
      return { ok: true, status: 200, text: async () => '<html>WAF</html>' };
    }
    if (url.includes('ac=detail&pg=1')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify(detailBody([
            { vod_id: 9, vod_name: '片C', vod_play_url: '第01集$https://p.com/c/1000.m3u8' },
          ])),
      };
    }
    return { ok: false, status: 404, text: async () => '' };
  };
  const r = await fetchPlayUrl(api, { fetchImpl: impl });
  assert.equal(r.ok, true, 'detail 端点应能救回，而不是报接口不可达');
  assert.equal(r.m3u8, 'https://p.com/c/1000.m3u8');
  assert.ok(calls.some((u) => u.includes('ac=detail')), '必须继续尝试 detail 端点');
});

test('parseM3u8：第一个码流没写 RESOLUTION 时不拿后面码流的清晰度顶上', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000',
    'low/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080',
    'high/index.m3u8',
  ].join('\n');
  const p = parseM3u8(text, 'https://p.com/a/master.m3u8');
  assert.equal(p.isMaster, true);
  assert.equal(p.resolution, null, '第一个码流没标分辨率，就该交给 ffprobe，而不是标 1080p');
  assert.equal(p.segments[0], 'https://p.com/a/low/index.m3u8');
});

test('parseM3u8：第一个码流自带 RESOLUTION 时正常取到', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720',
    'hd/index.m3u8',
  ].join('\n');
  const p = parseM3u8(text, 'https://p.com/a/master.m3u8');
  assert.deepEqual(p.resolution, { width: 1280, height: 720 });
});

test('probePlayback：索引返回网页时判为索引问题，不再拿 HTML 行去请求假分片', async () => {
  const calls = [];
  const impl = async (url) => {
    calls.push(url);
    return { ok: true, status: 200, text: async () => '<html><body>403 Forbidden</body></html>' };
  };
  const r = await probePlayback('https://p.com/a/index.m3u8', { fetchImpl: impl });
  assert.equal(r.mbps, 0);
  assert.equal(r.errorKind, 'index');
  assert.match(r.error, /不是 m3u8/);
  assert.equal(calls.length, 1, '索引不合格就停，不该再请求分片');
});

test('probePlayback：索引 404 归为索引问题，不算播不出来', async () => {
  const r = await probePlayback('https://p.com/a/index.m3u8', {
    fetchImpl: async () => ({ ok: false, status: 404, text: async () => '' }),
  });
  assert.equal(r.mbps, 0);
  assert.equal(r.errorKind, 'index');
});

test('probePlayback：带 Referer 被 403 时，去掉 Referer 重试后能正常测速', async () => {
  const m3u8 = '#EXTM3U\n#EXTINF:10,\nseg0.ts\n#EXTINF:10,\nseg1.ts\n';
  const impl = async (url, opts = {}) => {
    const h = opts.headers || {};
    if (String(url).endsWith('.m3u8')) {
      return { ok: true, status: 200, text: async () => m3u8 };
    }
    // 带 Referer 一律 403（含 Range 探针），不带 Referer 才放行
    if (h.Referer) return { ok: false, status: 403, text: async () => '' };
    await new Promise((res) => setTimeout(res, 3)); // 让 cost > 0，否则会被判零耗时
    return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('x'.repeat(4096)) };
  };
  const r = await probePlayback('https://p.com/a/index.m3u8', {
    fetchImpl: impl,
    referer: 'https://p.com/',
  });
  assert.equal(r.segOk, r.segTotal, '换头后分片应全部成功');
  assert.ok(r.mbps > 0, '换头后应测出吞吐，实际 mbps=' + r.mbps);
});

test('probePlayback：带 Referer 被 403 且去掉 Referer 仍 403 时，如实报 403', async () => {
  const m3u8 = '#EXTM3U\n#EXTINF:10,\nseg0.ts\n';
  const impl = async (url) => {
    if (String(url).endsWith('.m3u8')) {
      return { ok: true, status: 200, text: async () => m3u8 };
    }
    return { ok: false, status: 403, text: async () => '' };
  };
  const r = await probePlayback('https://p.com/a/index.m3u8', {
    fetchImpl: impl,
    referer: 'https://p.com/',
  });
  assert.equal(r.mbps, 0);
  assert.equal(r.errorKind, 'segment');
  assert.match(r.error, /403/);
});

test('probePlayback：索引带 Referer 被 403 时，去掉 Referer 能拿到索引并继续测速', async () => {
  const m3u8 = '#EXTM3U\n#EXTINF:10,\nseg0.ts\n';
  const impl = async (url, opts = {}) => {
    const h = opts.headers || {};
    if (h.Referer) return { ok: false, status: 403, text: async () => '' };
    if (String(url).endsWith('.m3u8')) {
      return { ok: true, status: 200, text: async () => m3u8 };
    }
    await new Promise((res) => setTimeout(res, 3));
    return { ok: true, status: 200, arrayBuffer: async () => Buffer.from('x'.repeat(4096)) };
  };
  const r = await probePlayback('https://p.com/a/index.m3u8', {
    fetchImpl: impl,
    referer: 'https://p.com/',
  });
  assert.equal(r.errorKind, '');
  assert.equal(r.segOk, r.segTotal, '换头拿到索引后，分片也应跟着用同一组头');
  assert.ok(r.mbps > 0, 'mbps=' + r.mbps);
});

test('scoreHotSearch：区分「搜索报错」与「搜到但没命中」', () => {
  const rows = [
    {
      key: 'X',
      searches: [
        { title: 'a', hit: false, error: 'HTTP 403' },
        { title: 'b', hit: false, error: 'HTTP 403' },
      ],
    },
    {
      key: 'Y',
      searches: [
        { title: 'a', hit: false, error: '' },
        { title: 'b', hit: true, error: '' },
      ],
    },
  ];
  const m = scoreHotSearch(rows, { total: 2 });
  assert.equal(m.get('X').validSearches, 0, '全报错 = 一次都没问到源站');
  assert.equal(m.get('Y').validSearches, 2);
  assert.equal(m.get('Y').coverage, 0.5);
});

test('applyHardElimination：搜索接口全挂时不拿 coverage=0 判死，问过源站没命中才淘汰', () => {
  const base = { mbps: 2, segOk: 3, segTotal: 3 };
  const keep = applyHardElimination([{ ...base, key: 'A', coverage: 0, validSearches: 0 }], {
    requireHot: true,
    requirePlayable: true,
  });
  assert.equal(keep.length, 1, '搜索全报错说明尺子坏了，不能据此淘汰能播的站');

  const drop = applyHardElimination([{ ...base, key: 'B', coverage: 0, validSearches: 9 }], {
    requireHot: true,
    requirePlayable: true,
  });
  assert.equal(drop.length, 0, '问过源站且一部热片都没搜到，才该淘汰');
});

test('selectDeepPool：种子源优先于自动挖掘站，即使 TTFB 更慢', () => {
  const pool = selectDeepPool([
    { key: 'dug-fast', ok: true, kind: 'cms', api: 'https://dug.example/api.php', ttfbMs: 30 },
    { key: 'seed-slow', ok: true, kind: 'cms', api: 'https://seed.example/api.php', ttfbMs: 3000, seeded: true },
    { key: 'seed-fast', ok: true, kind: 'cms', api: 'https://seed2.example/api.php', ttfbMs: 500, seeded: true },
    { key: 'dug-slow', ok: true, kind: 'cms', api: 'https://dug2.example/api.php', ttfbMs: 800 },
  ]);
  assert.deepEqual(pool.map((x) => x.key), ['seed-fast', 'seed-slow', 'dug-fast', 'dug-slow']);
});

test('applyHardElimination：搜索有片单但没命中热片时不淘汰', () => {
  const base = { mbps: 2, segOk: 3, segTotal: 3, coverage: 0, validSearches: 9 };
  assert.equal(applyHardElimination([{ ...base, key: 'A' }], { requireHot: true }).length, 0);
  assert.equal(applyHardElimination([{ ...base, key: 'B', contentAlive: true }], { requireHot: true }).length, 1);
});

test('explainEligibleFunnel：达标站按热片/TTFB/同域逐关拆解', () => {
  const probed = [
    { playOk: true, hitCount: 1, ttfbMs: 200, domain: 'a.com' },
    { playOk: true, hitCount: 1, ttfbMs: 300, domain: 'a.com' },
    { playOk: true, hitCount: 0, ttfbMs: 100, domain: 'b.com' },
    { playOk: true, hitCount: 2, ttfbMs: 9000, domain: 'c.com' },
    { playOk: false, hitCount: 1, ttfbMs: 100, domain: 'd.com' },
  ];
  const r = explainEligibleFunnel(probed, { needHot: true, maxTtfb: 8000 });
  assert.deepEqual(r, {
    playable: 4, hotDropped: 1, ttfbDropped: 1, dupDropped: 1,
    eligible: 1, uniqueDomains: 1,
  });
});

test('explainEligibleFunnel：contentAlive 与热片规则关闭两种例外', () => {
  const probed = [
    { playOk: true, hitCount: 0, contentAlive: true, ttfbMs: 100, domain: 'a.com' },
    { playOk: true, hitCount: 0, ttfbMs: 200, domain: 'b.com' },
  ];
  const on = explainEligibleFunnel(probed, { needHot: true, maxTtfb: 8000 });
  assert.equal(on.hotDropped, 1, '内容活着的不算热片淘汰');
  assert.equal(on.eligible, 1, 'contentAlive 的站入榜，另一个仍按覆盖 0 淘汰');
  const off = explainEligibleFunnel(probed, { needHot: false, maxTtfb: 8000 });
  assert.equal(off.hotDropped, 0, '热片规则关掉时一律不淘汰');
  assert.equal(off.eligible, 2);
});
