import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeZip, buildPackage } from '../pack/windows/build.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const NODE_VERSION = 'v22.22.2';

// ── run.bat ──

test('run.bat 切 UTF-8 并切到自身目录', () => {
  const bat = read('pack/windows/run.bat');
  assert.match(bat, /chcp 65001/);
  assert.match(bat, /cd \/d "%~dp0"/);
});

test('run.bat 用包内 node 运行 daily.mjs 并指定 runtime.json', () => {
  const bat = read('pack/windows/run.bat');
  assert.match(bat, /node\\node\.exe daily\.mjs --config runtime\.json/);
});

test('run.bat 结束 pause 留窗口，失败时明确报错不静默关窗', () => {
  const bat = read('pack/windows/run.bat');
  assert.match(bat, /pause/);
  assert.match(bat, /EXITCODE/);
  assert.match(bat, /运行失败/);
});

test('run.bat 缺 node.exe 时报包不完整并退出', () => {
  const bat = read('pack/windows/run.bat');
  assert.match(bat, /if not exist "node\\node\.exe"/);
  assert.match(bat, /包可能不完整/);
});

test('run.bat 缺 runtime.json 时从 runtime.windows.json 生成', () => {
  const bat = read('pack/windows/run.bat');
  assert.match(bat, /copy \/y "runtime\.windows\.json" "runtime\.json"/);
});

test('run.bat 完成时打印 config.json 完整路径', () => {
  const bat = read('pack/windows/run.bat');
  assert.match(bat, /out\\latest\\config\.json/);
});

// ── runtime.windows.json ──

test('Windows 配置发布全禁且凭据清空', () => {
  const cfg = JSON.parse(read('pack/windows/runtime.windows.json').replace(/^\uFEFF/, ''));
  assert.equal(cfg.publish.local.enabled, false);
  assert.equal(cfg.publish.sftp.enabled, false);
  for (const k of ['host', 'user', 'password', 'keyPath', 'remoteDir']) {
    assert.equal(cfg.publish.sftp[k], '', 'sftp 凭据字段未清空: ' + k);
  }
  assert.equal(cfg.publish.local.dir, '');
});

test('Windows 配置测速/评分参数与示例一致', () => {
  const cfg = JSON.parse(read('pack/windows/runtime.windows.json').replace(/^\uFEFF/, ''));
  const eg = JSON.parse(read('runtime.example.json').replace(/^\uFEFF/, ''));
  assert.equal(cfg.play.minMbps, eg.play.minMbps);
  assert.equal(cfg.output.topN, eg.output.topN);
  assert.equal(cfg.probe.timeoutMs, eg.probe.timeoutMs);
  assert.equal(cfg.filter.suspiciousWarnOnly, eg.filter.suspiciousWarnOnly);
  assert.equal(cfg.source.retries, eg.source.retries);
});

// ── build.mjs ──

test('build.mjs 提供零依赖 zip 组装与 CLI 入口', () => {
  const src = read('pack/windows/build.mjs');
  assert.match(src, /export function makeZip/);
  assert.match(src, /export async function buildPackage/);
  assert.match(src, /--node/);
});

function extractZip(zipPath, destDir) {
  execFileSync('powershell', [
    '-NoProfile', '-Command',
    `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${destDir}' -Force`,
  ]);
}

test('run.bat 缺 runtime.json 且无法生成时报错退出，不静默落默认配置', () => {
  const bat = read('pack/windows/run.bat');
  assert.match(bat, /copy \/y "runtime\.windows\.json" "runtime\.json"/);
  // copy 之后必须有二次存在性检查，失败即退出
  assert.match(bat, /if not exist "runtime\.json"/g);
  const checks = bat.match(/if not exist "runtime\.json"/g).length;
  assert.ok(checks >= 2, 'runtime.json 缺失时没有二次检查，会静默落到 daily.mjs 默认配置(启用publish)');
  assert.match(bat, /无法生成/);
});

test('run.bat 不含裸尖括号占位符（cmd 会当重定向符解析）', () => {
  const bat = read('pack/windows/run.bat');
  assert.doesNotMatch(bat, /<时间戳>/);
});

test('build.mjs 的 isDirectRun 用 pathToFileURL 判断（手搓 URL 在含空格/中文路径下失效）', () => {
  const src = read('pack/windows/build.mjs');
  assert.match(src, /pathToFileURL\(process\.argv\[1\]\)/);
  assert.doesNotMatch(src, /new URL\(`file:\/\/\/\$\{/);
});

test('makeZip 产出的 zip 结构合法（真解压+内容比对）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tvbox-zip-'));
  const zipPath = join(dir, 'a.zip');
  const payloads = [
    { name: 'hello.txt', data: Buffer.from('hello world') },
    { name: 'dir/inner.bin', data: Buffer.from([0, 1, 2, 3]) },
  ];
  writeFileSync(zipPath, makeZip(payloads));
  const dest = join(dir, 'out');
  extractZip(zipPath, dest);
  assert.equal(readFileSync(join(dest, 'hello.txt'), 'utf8'), 'hello world');
  assert.deepEqual(readFileSync(join(dest, 'dir/inner.bin')), Buffer.from([0, 1, 2, 3]));
});

test('buildPackage 组装的包含六个文件并带顶层目录，解码 wasm 一并打包', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tvbox-pkg-'));
  const zipPath = join(dir, 'pkg.zip');
  await buildPackage({ nodeExePath: process.execPath, rootDir: ROOT, outZip: zipPath });
  const dest = join(dir, 'out');
  extractZip(zipPath, dest);
  const top = 'tvbox-src-windows-v1.0.0';
  for (const name of ['node/node.exe', 'daily.mjs', 'runtime.json', 'run.bat', 'README.txt', 'vendor/dduotv_decode.wasm']) {
    assert.ok(existsSync(join(dest, top, ...name.split('/'))), '包缺文件: ' + top + '/' + name);
  }
  // zip 内 run.bat 必须是 CRLF（cmd 多行块解析安全），且无 BOM
  const batInZip = readFileSync(join(dest, top, 'run.bat'), 'utf8');
  assert.ok(batInZip.includes('\r\n'), 'zip 内 run.bat 不是 CRLF 行尾');
  assert.ok(!batInZip.startsWith('\uFEFF'), 'run.bat 带 BOM，@echo off 会失效');
  // runtime.json 内容 = runtime.windows.json（改名搬运）
  assert.equal(
    readFileSync(join(dest, top, 'runtime.json'), 'utf8'),
    read('pack/windows/runtime.windows.json')
  );
  // node.exe 字节完整（大小一致）
  assert.equal(
    statSync(join(dest, top, 'node', 'node.exe')).size,
    statSync(process.execPath).size
  );
});

// ── workflow ──

test('workflow 只允许手动触发，禁 push/tag/schedule/PR', () => {
  const yml = read('.github/workflows/windows-package.yml');
  assert.match(yml, /workflow_dispatch/);
  for (const banned of [/(^|\n)\s*push:/, /(^|\n)\s*schedule:/, /(^|\n)\s*pull_request:/, /(^|\n)\s*create:/]) {
    assert.doesNotMatch(yml, banned, 'workflow 含禁止的自动触发器');
  }
});

test('workflow 固定 Node ' + NODE_VERSION + ' 并用官方 SHASUMS256 校验', () => {
  const yml = read('.github/workflows/windows-package.yml');
  assert.match(yml, new RegExp(NODE_VERSION.replace('.', '\\.') + '-win-x64\\.zip'));
  assert.match(yml, /SHASUMS256\.txt/);
  assert.match(yml, /sha256sum/);
});

test('workflow 在 windows runner 构建并用 action-gh-release 发布', () => {
  const yml = read('.github/workflows/windows-package.yml');
  assert.match(yml, /runs-on: windows-latest/);
  assert.match(yml, /softprops\/action-gh-release/);
  assert.match(yml, /tvbox-src-windows-v/);
});

test('workflow Node 下载有重试与镜像回退（2026-12-02 CI 连接重置加固）', () => {
  const yml = read('.github/workflows/windows-package.yml');
  // 官方源重试（连接重置为瞬态故障，重试即可恢复）
  assert.match(yml, /nodejs\.org/, '应保留 nodejs.org 官方源');
  assert.match(yml, /npmmirror\.com/, '应有 npmmirror 镜像回退');
  assert.match(yml, /for\s+\w+\s+in\s+1\.\.3|for\s+\w+\s+in\s+\$\(seq|retries|RETRY/i, '应有重试循环');
  // 校验：文件名与 SHASUMS 清单不一致（node.zip vs node-v…zip），必须先取期望哈希再比对
  // （2026-12-02 CI 复跑暴露：sha256sum -c 按清单文件名找文件，报 No such file or directory）
  assert.match(yml, /expected=\$/, '应先从 SHASUMS 提取期望哈希');
  assert.match(yml, /sha256sum\s+-c/, '最终必须过 sha256sum 校验');
});
