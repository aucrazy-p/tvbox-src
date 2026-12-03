import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseM3u8, probePlayback, clarityFactor, computeFinalScore } from '../daily.mjs';

const master = (res) =>
  `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=${res}\n1080/index.m3u8\n` +
  `#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720\n720/index.m3u8\n`;

const media = '#EXTM3U\n#EXTINF:6,\na.ts\n#EXTINF:6,\nb.ts\n#EXT-X-ENDLIST\n';

const streamRes = (text, chunks = []) => ({
  ok: true,
  status: 200,
  text: async () => text,
  body: {
    getReader() {
      let i = 0;
      return {
        async read() {
          if (i >= chunks.length) return { done: true, value: undefined };
          return { done: false, value: chunks[i++] };
        },
        async cancel() {},
      };
    },
  },
});

test('parseM3u8 取 master 第一个 RESOLUTION', () => {
  const r = parseM3u8(master('1920x1080'), 'https://p.com/x/index.m3u8');
  assert.equal(r.isMaster, true);
  assert.deepEqual(r.resolution, { width: 1920, height: 1080 });
});

test('parseM3u8 媒体列表没有 RESOLUTION 时为 null', () => {
  const r = parseM3u8(media, 'https://p.com/x/index.m3u8');
  assert.equal(r.resolution, null);
});

test('probePlayback master 的分辨率不被子列表覆盖', async () => {
  const impl = async (url) => {
    if (url.endsWith('index.m3u8') && url.includes('/x/')) return streamRes(master('1920x1080'));
    if (url.includes('1080/index.m3u8')) return streamRes(media);
    return streamRes(media, [Buffer.alloc(2000, 0x41)]);
  };
  const r = await probePlayback('https://p.com/x/index.m3u8', { fetchImpl: impl, ffprobe: { enabled: false } });
  assert.equal(r.height, 1080);
  assert.deepEqual(r.resolution, { width: 1920, height: 1080 });
});

test('probePlayback 无 RESOLUTION 时用 ffprobe 兜底取高度', async () => {
  let called = 0;
  const impl = async (url) => {
    if (url.includes('index.m3u8')) return streamRes(media);
    return streamRes(media, [Buffer.alloc(4096, 0x41)]);
  };
  const r = await probePlayback('https://p.com/y/index.m3u8', {
    fetchImpl: impl,
    ffprobe: { enabled: true, path: 'ffprobe', timeoutMs: 3000 },
    ffprobeImpl: async () => {
      called++;
      return '1920,1080\n';
    },
  });
  assert.equal(called, 1);
  assert.equal(r.height, 1080);
  assert.equal(r.resolutionSource, 'ffprobe');
});

test('probePlayback ffprobe 不存在（ENOENT）时不抛错、高度留空', async () => {
  const impl = async (url) => {
    if (url.includes('index.m3u8')) return streamRes(media);
    return streamRes(media, [Buffer.alloc(4096, 0x41)]);
  };
  const err = new Error('spawn ffprobe ENOENT');
  err.code = 'ENOENT';
  const r = await probePlayback('https://p.com/z/index.m3u8', {
    fetchImpl: impl,
    ffprobe: { enabled: true },
    ffprobeImpl: async () => {
      throw err;
    },
  });
  assert.equal(r.height, undefined);
  assert.equal(r.ffprobeMissing, true);
});

test('clarityFactor 四档乘数', () => {
  assert.equal(clarityFactor(1080), 1);
  assert.equal(clarityFactor(2160), 1);
  assert.equal(clarityFactor(720), 0.97);
  assert.equal(clarityFactor(480), 0.88);
  assert.equal(clarityFactor(360), 0.78);
  assert.equal(clarityFactor(undefined), 1);
  assert.equal(clarityFactor(0), 1);
});

test('computeFinalScore 1080p 不打折，480p 乘 0.88', () => {
  const x = { ok: true, ttfbMs: 100, mbps: 2, segOk: 3, segTotal: 3, firstSegTtfbMs: 200, leadScore: 1, coverage: 0.8, freshnessScore: 0.5 };
  const full = computeFinalScore({ ...x, height: 1080 });
  const low = computeFinalScore({ ...x, height: 480 });
  assert.equal(full, computeFinalScore(x));
  assert.equal(low, Number((full * 0.88).toFixed(2)));
});
