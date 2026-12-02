import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeFinalScore, applyHardElimination, rankAndSelect } from '../daily.mjs';

const base = {
  key: 'a', ok: true, ttfbMs: 200, mbps: 3, segOk: 3, segTotal: 3,
  firstSegTtfbMs: 100, coverage: 0.8, leadScore: 0.9, freshnessScore: 0.8, doneRate: 0.2,
};

test('computeFinalScore 按七维权重算出 0~100 总分', () => {
  const s = computeFinalScore(base);
  assert.ok(s > 0 && s <= 100, 'score=' + s);
  assert.equal(typeof s, 'number');
});

test('computeFinalScore 播放吞吐权重最高：吞吐翻倍总分明显上升', () => {
  const slow = computeFinalScore({ ...base, mbps: 1 });
  const fast = computeFinalScore({ ...base, mbps: 4 });
  assert.ok(fast - slow >= 20, `fast=${fast} slow=${slow}`);
});

test('computeFinalScore 内容好但接口慢的站仍可赢过接口快但内容差的站', () => {
  const rich = computeFinalScore({ ...base, ttfbMs: 1500, coverage: 1, leadScore: 1, freshnessScore: 1 });
  const empty = computeFinalScore({ ...base, ttfbMs: 100, coverage: 0.1, leadScore: 0.1, freshnessScore: 0.1 });
  assert.ok(rich > empty, `rich=${rich} empty=${empty}`);
});

test('computeFinalScore 缺失深度指标时退化为仅接口分，不抛错', () => {
  const s = computeFinalScore({ key: 'x', ok: true, ttfbMs: 300 });
  assert.ok(Number.isFinite(s));
});

test('applyHardElimination 淘汰吞吐<0.8Mbps', () => {
  const out = applyHardElimination([{ ...base, key: 'slow', mbps: 0.5 }, { ...base, key: 'ok', mbps: 2 }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].key, 'ok');
});

test('applyHardElimination 淘汰分片 0 成功', () => {
  const out = applyHardElimination([{ ...base, key: 'dead', segOk: 0, segTotal: 3, mbps: 0 }, base]);
  assert.ok(!out.some((x) => x.key === 'dead'));
});

test('applyHardElimination 淘汰热片覆盖为 0 的站', () => {
  const out = applyHardElimination([{ ...base, key: 'nocontent', coverage: 0 }, base], { requireHot: true });
  assert.ok(!out.some((x) => x.key === 'nocontent'));
});

test('applyHardElimination 对未做深度探测的站不误杀（coverage/吞吐缺失）', () => {
  const out = applyHardElimination([{ key: 'x', ok: true, ttfbMs: 200 }], { requireHot: true });
  assert.equal(out.length, 1);
});

test('rankAndSelect 启用综合评分时按 score 降序而非 TTFB', () => {
  const entries = [
    { ...base, key: 'fast-empty', ttfbMs: 100, coverage: 0.1, leadScore: 0.1, freshnessScore: 0.1, domain: 'a.com', score: 40 },
    { ...base, key: 'rich-slow', ttfbMs: 1200, coverage: 1, leadScore: 1, freshnessScore: 1, domain: 'b.com', score: 90 },
  ];
  const { main } = rankAndSelect(entries, { topN: 10, useScore: true });
  assert.equal(main[0].key, 'rich-slow');
});

test('rankAndSelect 默认仍按 TTFB 排序（向后兼容）', () => {
  const entries = [
    { key: 'slow', ok: true, ttfbMs: 900, domain: 'a.com' },
    { key: 'fast', ok: true, ttfbMs: 100, domain: 'b.com' },
  ];
  const { main } = rankAndSelect(entries, { topN: 10 });
  assert.equal(main[0].key, 'fast');
});
