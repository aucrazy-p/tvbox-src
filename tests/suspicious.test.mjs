import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanSuspicious } from '../daily.mjs';

test('scanSuspicious 命中高危单项即判可疑（eval(atob()', () => {
  const r = scanSuspicious('<html><script>eval(atob("ZGF0YQ=="))</script></html>', 'text/html');
  assert.equal(r.suspicious, true);
  assert.ok(r.score >= 2);
  assert.ok(r.reasons.some((x) => x.includes('eval')));
});

test('scanSuspicious 命中隐藏 iframe 判可疑', () => {
  const r = scanSuspicious('<iframe src="//evil.com" style="display:none;width=0;height=0"></iframe>', 'text/html');
  assert.equal(r.suspicious, true);
});

test('scanSuspicious 两个普通词累计 2 分判可疑', () => {
  const r = scanSuspicious('<html>博彩 时时彩 开户送</html>', 'text/html');
  assert.equal(r.suspicious, true);
  assert.ok(r.score >= 2);
});

test('scanSuspicious 单个普通词不判可疑（防误报）', () => {
  const r = scanSuspicious('<html>页面底部有个博彩广告链接</html>', 'text/html');
  assert.equal(r.suspicious, false);
  assert.equal(r.score, 1);
});

test('scanSuspicious 普通正文与 JSON 不判可疑', () => {
  assert.equal(scanSuspicious('<html><body>最近更新了 20 集</body></html>', 'text/html').suspicious, false);
  assert.equal(scanSuspicious('{"list":[{"name":"木马"}]}', 'application/json').suspicious, false);
});

test('scanSuspicious 非 HTML 内容跳过扫描', () => {
  assert.equal(scanSuspicious('eval(atob("x"))', 'application/javascript').suspicious, false);
  assert.equal(scanSuspicious('<html>博彩</html>', 'image/png').suspicious, false);
});

test('scanSuspicious 超大正文跳过，避免扫整包 JS 误报', () => {
  const big = '<html>' + '博彩 '.repeat(300000) + '</html>';
  assert.equal(scanSuspicious(big, 'text/html').suspicious, false);
});

test('scanSuspicious 空值不抛错', () => {
  assert.equal(scanSuspicious('', 'text/html').suspicious, false);
  assert.equal(scanSuspicious(null, 'text/html').suspicious, false);
});
