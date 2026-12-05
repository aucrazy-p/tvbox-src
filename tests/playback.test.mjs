import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseM3u8, classifyThroughput, probePlayback } from '../daily.mjs';

const streamRes = (chunks, delayMs = 0) => ({
  ok: true,
  status: 200,
  text: async () => Buffer.concat(chunks).toString('utf8'),
  body: {
    getReader() {
      let i = 0;
      return {
        async read() {
          if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
          if (i >= chunks.length) return { done: true, value: undefined };
          return { done: false, value: chunks[i++] };
        },
        async cancel() {},
      };
    },
  },
});

const chunk = (n) => Buffer.alloc(n, 0x41);

test('parseM3u8 解析媒体列表并把相对分片转成绝对地址', () => {
  const txt = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.4,\n10.ts\n#EXTINF:5.8,\n/sub/11.ts\n#EXT-X-ENDLIST\n';
  const r = parseM3u8(txt, 'https://play.com/2026/index.m3u8');
  assert.equal(r.isMaster, false);
  assert.deepEqual(r.segments, [
    'https://play.com/2026/10.ts',
    'https://play.com/sub/11.ts',
  ]);
});

test('parseM3u8 识别 master 播放列表（含 EXT-X-STREAM-INF）', () => {
  const txt = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\n720p/index.m3u8\n';
  const r = parseM3u8(txt, 'https://play.com/master.m3u8');
  assert.equal(r.isMaster, true);
  assert.deepEqual(r.segments, ['https://play.com/720p/index.m3u8']);
});

test('parseM3u8 对空索引返回空数组', () => {
  assert.deepEqual(parseM3u8('#EXTM3U\n#EXT-X-ENDLIST', 'https://x.com/a.m3u8').segments, []);
});

test('classifyThroughput 按 Mbps 分档并给出可否播放', () => {
  assert.deepEqual(classifyThroughput(5), { level: 'excellent', playable: true });
  assert.deepEqual(classifyThroughput(2.5), { level: 'good', playable: true });
  assert.deepEqual(classifyThroughput(1.2), { level: 'pass', playable: true });
  assert.deepEqual(classifyThroughput(0.79), { level: 'fail', playable: false });
  assert.deepEqual(classifyThroughput(0), { level: 'fail', playable: false });
});

test('probePlayback 抽首/中/尾三片算吞吐，记录索引与首片 TTFB', async () => {
  const calls = [];
  const fake = async (u, init) => {
    calls.push({ u, referer: init.headers.Referer });
    if (u.endsWith('index.m3u8')) {
      const txt = '#EXTM3U\n#EXTINF:6,\n0.ts\n#EXTINF:6,\n1.ts\n#EXTINF:6,\n2.ts\n#EXTINF:6,\n3.ts\n';
      return { ok: true, status: 200, text: async () => txt };
    }
    return streamRes([chunk(64000)], 1);
  };
  const r = await probePlayback('https://play.com/index.m3u8', {
    fetchImpl: fake,
    referer: 'https://api.site.com/',
    timeoutMs: 3000,
    maxBytesPerSegment: 512000,
  });
  assert.equal(r.ok, true);
  assert.equal(r.segTotal, 3, '4 片应抽首中尾 3 片');
  assert.equal(r.segOk, 3);
  assert.ok(r.mbps > 0, '应算出吞吐');
  assert.ok(r.indexTtfbMs >= 0 && r.firstSegTtfbMs >= 0);
  assert.ok(calls.every((c) => c.referer === 'https://api.site.com/'), '分片请求要带 Referer');
});

test('probePlayback master 子列表返回网页时立即报索引错误，不拿子列表当分片', async () => {
  const urls = [];
  const fake = async (u) => {
    urls.push(u);
    if (u.endsWith('master.m3u8'))
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\n720p/index.m3u8\n' };
    if (u.endsWith('/720p/index.m3u8'))
      return { ok: true, status: 200, text: async () => '<html>WAF</html>' };
    return streamRes([chunk(64000)], 1);
  };
  const r = await probePlayback('https://play.com/master.m3u8', { fetchImpl: fake, timeoutMs: 3000 });
  assert.equal(r.ok, false);
  assert.equal(r.errorKind, 'index');
  assert.match(r.error, /索引不是 m3u8/);
  assert.equal(urls.filter((u) => u.endsWith('/720p/index.m3u8')).length, 1, '子列表地址不应被当分片再请求一次');
});

test('probePlayback 单片时只测 1 片，不重复抽', async () => {
  let segCalls = 0;
  const fake = async (u) => {
    if (u.endsWith('index.m3u8'))
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXTINF:6,\nonly.ts\n#EXT-X-ENDLIST\n' };
    segCalls++;
    return streamRes([chunk(64000)], 1);
  };
  const r = await probePlayback('https://play.com/index.m3u8', { fetchImpl: fake, timeoutMs: 3000 });
  assert.equal(r.segTotal, 1);
  assert.equal(segCalls, 1);
});

test('probePlayback HTTPS 证书过期时自动降 HTTP 重试索引', async () => {
  const urls = [];
  const fake = async (u) => {
    urls.push(u);
    if (u.startsWith('https://')) throw Object.assign(new Error('expired'), { cause: { code: 'CERT_HAS_EXPIRED' } });
    if (u.endsWith('index.m3u8'))
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXTINF:6,\na.ts\n' };
    return streamRes([chunk(64000)], 1);
  };
  const r = await probePlayback('https://play.com/index.m3u8', { fetchImpl: fake, timeoutMs: 3000 });
  assert.equal(r.ok, true);
  assert.equal(r.certExpired, true);
  assert.equal(urls[1], 'http://play.com/index.m3u8');
});

test('probePlayback 分片 0 成功时 ok=false 且 mbps=0', async () => {
  const fake = async (u) => {
    if (u.endsWith('index.m3u8'))
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXTINF:6,\na.ts\n#EXTINF:6,\nb.ts\n' };
    throw new Error('ECONNRESET');
  };
  const r = await probePlayback('https://play.com/index.m3u8', { fetchImpl: fake, timeoutMs: 3000 });
  assert.equal(r.ok, false);
  assert.equal(r.mbps, 0);
  assert.equal(r.segOk, 0);
});

test('probePlayback 索引拿不到时 ok=false，不抛错', async () => {
  const fake = async () => { throw new Error('ETIMEDOUT'); };
  const r = await probePlayback('https://play.com/index.m3u8', { fetchImpl: fake, timeoutMs: 3000 });
  assert.equal(r.ok, false);
  assert.match(r.error, /ETIMEDOUT|CERT|HTTP|fetch/i);
});

test('probePlayback 吞吐低于 0.8Mbps 时 ok=false（硬淘汰）', async () => {
  const fake = async (u) => {
    if (u.endsWith('index.m3u8'))
      return { ok: true, status: 200, text: async () => '#EXTM3U\n#EXTINF:6,\na.ts\n' };
    return streamRes([chunk(1000)], 20); // 1000B / 20ms ≈ 0.4Mbps
  };
  const r = await probePlayback('https://play.com/index.m3u8', {
    fetchImpl: fake,
    timeoutMs: 3000,
    minMbps: 0.8,
  });
  assert.equal(r.ok, false);
  assert.ok(r.mbps < 0.8, 'mbps=' + r.mbps);
});
