/**
 * tvbox-src Windows 免安装包组装脚本（零依赖）。
 *
 * 职责边界（见 out/specs/2026-12-02-windows-portable.md §7）：
 *   - 只接收【已校验】的 node.exe 路径，不下载、不校验哈希——
 *     下载与 SHASUMS256 校验在 GitHub Actions workflow 层完成。
 *   - 组装 zip：node/node.exe + daily.mjs + runtime.json(由 runtime.windows.json 改名)
 *     + run.bat + README.txt + vendor/dduotv_decode.wasm，
 *     stored 方式写入（node.exe 约 80MB，再压缩收益低）。
 *
 * 用法：
 *   node pack/windows/build.mjs --node <node.exe路径> [--out <输出zip>] [--root <仓库根>]
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

// ─────────────────── CRC32 ───────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** 标准 CRC-32（IEEE 802.3），zip 必需。 */
export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ─────────────────── zip（stored，零依赖） ───────────────────

// 固定 DOS 时间 2026-12-02 00:00:00，保证同输入同输出（可复现构建）
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (12 << 5) | 2;

function zipEntryHeader(name, crc, size, offset) {
  const nameBuf = Buffer.from(name, 'utf8');
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0); // local file header sig
  h.writeUInt16LE(20, 4); // version needed
  h.writeUInt16LE(0, 6); // flags
  h.writeUInt16LE(0, 8); // method: stored
  h.writeUInt16LE(DOS_TIME, 10);
  h.writeUInt16LE(DOS_DATE, 12);
  h.writeUInt32LE(crc, 14);
  h.writeUInt32LE(size, 18); // compressed = stored 同值
  h.writeUInt32LE(size, 22); // uncompressed
  h.writeUInt16LE(nameBuf.length, 26);
  h.writeUInt16LE(0, 28); // extra len
  return Buffer.concat([h, nameBuf]);
}

/**
 * 组装 zip（stored 无压缩）。
 * @param {Array<{name: string, data: Buffer|Uint8Array}>} entries
 * @returns {Buffer} 完整 zip 字节流
 */
export function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const crc = crc32(buf);
    locals.push(zipEntryHeader(name, crc, buf.length, offset), buf);

    const nameBuf = Buffer.from(name, 'utf8');
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); // central dir sig
    c.writeUInt16LE(20, 4); // version made by
    c.writeUInt16LE(20, 6); // version needed
    c.writeUInt16LE(0, 8);
    c.writeUInt16LE(0, 10);
    c.writeUInt16LE(DOS_TIME, 12);
    c.writeUInt16LE(DOS_DATE, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(buf.length, 20);
    c.writeUInt32LE(buf.length, 24);
    c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42); // local header offset
    centrals.push(Buffer.concat([c, nameBuf]));

    offset += 30 + nameBuf.length + buf.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16); // central dir offset = 总 local 字节数

  return Buffer.concat([...locals, centralBuf, eocd]);
}

// ─────────────────── 包组装 ───────────────────

/**
 * 组装免安装包 zip。
 * 包内带顶层目录 tvbox-src-windows-v<版本>/（对应 spec §5.1）；
 * run.bat 打包时归一为 CRLF 行尾（cmd 多行块解析安全）。
 * @param {object} opts
 * @param {string} opts.nodeExePath  已校验的 node.exe 路径（必填）
 * @param {string} opts.rootDir      仓库根（取 daily.mjs 与 pack/windows/*）
 * @param {string} opts.outZip       输出 zip 路径
 * @returns {Promise<{zipPath: string, entries: string[]}>}
 */
export async function buildPackage({ nodeExePath, rootDir, outZip }) {
  const packDir = join(rootDir, 'pack', 'windows');
  const { VERSION } = await import(pathToFileURL(join(rootDir, 'daily.mjs')).href);
  const top = `tvbox-src-windows-v${VERSION}/`;
  const toCrlf = (buf) => Buffer.from(buf.toString('utf8').replace(/\r?\n/g, '\r\n'), 'utf8');
  const entries = [
    { name: `${top}node/node.exe`, data: readFileSync(nodeExePath) },
    { name: `${top}daily.mjs`, data: readFileSync(join(rootDir, 'daily.mjs')) },
    { name: `${top}runtime.json`, data: readFileSync(join(packDir, 'runtime.windows.json')) },
    { name: `${top}run.bat`, data: toCrlf(readFileSync(join(packDir, 'run.bat'))) },
    { name: `${top}README.txt`, data: readFileSync(join(packDir, 'README.txt')) },
    { name: `${top}vendor/dduotv_decode.wasm`, data: readFileSync(join(rootDir, 'vendor', 'dduotv_decode.wasm')) },
  ];
  const zip = makeZip(entries);
  mkdirSync(dirname(outZip), { recursive: true });
  writeFileSync(outZip, zip);
  return { zipPath: outZip, entries: entries.map((e) => e.name) };
}

// ─────────────────── CLI ───────────────────

function printHelp() {
  console.log(`tvbox-src Windows 包组装（零依赖）

用法:
  node pack/windows/build.mjs --node <node.exe路径> [--out <输出zip>] [--root <仓库根>]

说明:
  --node   必填。必须是【已经过 SHASUMS256 校验】的 node.exe；
           下载与哈希校验由 GitHub Actions workflow 层负责，本脚本不联网。
  --out    输出 zip 路径，默认 out/windows/tvbox-src-windows-v<版本>.zip
  --root   仓库根，默认以本脚本位置上两级推断`);
}

export async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) {
    printHelp();
    return 0;
  }
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };

  const nodeExePath = arg('--node');
  if (!nodeExePath) {
    console.error('错误: 缺 --node <node.exe路径>（已校验的 node.exe）');
    return 1;
  }

  const rootDir = resolve(arg('--root') || join(dirname(fileURLToPath(import.meta.url)), '..', '..'));
  const { VERSION } = await import(pathToFileURL(join(rootDir, 'daily.mjs')).href);
  const outZip = resolve(arg('--out') || join(rootDir, 'out', 'windows', `tvbox-src-windows-v${VERSION}.zip`));

  const { zipPath, entries } = await buildPackage({ nodeExePath, rootDir, outZip });
  console.log(`已组装 ${entries.length} 个文件 → ${zipPath}`);
  for (const name of entries) console.log(`  ${name}`);
  return 0;
}

const isDirectRun =
  process.argv[1] &&
  import.meta.url.toLowerCase() === pathToFileURL(process.argv[1]).href.toLowerCase();

if (isDirectRun) {
  main().then((code) => process.exit(code)).catch((e) => {
    console.error('失败: ' + e.message);
    process.exit(1);
  });
}
