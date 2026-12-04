import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { tr, plural } from './i18n.js';

const execFileP = promisify(execFile);

export const HOME = os.homedir();
export const home = (...parts) => path.join(HOME, ...parts);

/** 运行外部命令，从不抛异常。 */
export async function run(cmd, args = [], opts = {}) {
  try {
    const { stdout, stderr } = await execFileP(cmd, args, {
      maxBuffer: 512 * 1024 * 1024,
      timeout: opts.timeout ?? 180_000,
      cwd: opts.cwd,
      env: opts.env ? { ...process.env, ...opts.env } : process.env,
    });
    return { ok: true, code: 0, stdout, stderr };
  } catch (e) {
    return {
      ok: false,
      code: typeof e.code === 'number' ? e.code : 1,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? String(e.message),
    };
  }
}

export async function git(cwd, args, opts = {}) {
  return run('git', ['--no-optional-locks', '-C', cwd, ...args], opts);
}

const whichCache = new Map();
export async function which(cmd) {
  if (whichCache.has(cmd)) return whichCache.get(cmd);
  let found = null;
  for (const dir of (process.env.PATH || '').split(':')) {
    if (!dir) continue;
    const p = path.join(dir, cmd);
    try {
      await fs.access(p, fs.constants.X_OK);
      found = p;
      break;
    } catch {}
  }
  whichCache.set(cmd, found);
  return found;
}

export async function exists(p) {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

export async function statSafe(p) {
  try {
    return await fs.stat(p);
  } catch {
    return null;
  }
}

export async function readdirSafe(p) {
  try {
    return await fs.readdir(p);
  } catch {
    return [];
  }
}

/** 列出目录的直接子项（完整路径）。 */
export async function children(dir) {
  return (await readdirSafe(dir)).filter((n) => n !== '.DS_Store').map((n) => path.join(dir, n));
}

/** 用 du 计算占用的磁盘空间（字节）。 */
export async function duBytes(p) {
  const r = await run('du', ['-sk', p], { timeout: 600_000 });
  const first = r.stdout.trim().split('\n').pop() || '';
  const kb = parseInt(first.split('\t')[0], 10);
  return Number.isFinite(kb) ? kb * 1024 : 0;
}

export async function duMany(paths, concurrency = 6) {
  const sizes = await pMap(paths, (p) => duBytes(p), concurrency);
  return sizes.reduce((a, b) => a + b, 0);
}

export async function pMap(items, fn, concurrency = 6) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

export async function isRunning(pattern) {
  const r = await run('pgrep', ['-f', pattern], { timeout: 5000 });
  return r.ok && r.stdout.trim().length > 0;
}

/** 文件是否被某个进程打开着，返回 PID 列表。 */
export async function openBy(file) {
  const r = await run('lsof', ['-t', '--', file], { timeout: 15000 });
  return r.stdout.trim().split('\n').filter(Boolean);
}

export async function freeSpace() {
  const r = await run('df', ['-k', HOME]);
  const line = r.stdout.trim().split('\n').pop() || '';
  const cols = line.split(/\s+/);
  return { total: Number(cols[1]) * 1024, used: Number(cols[2]) * 1024, free: Number(cols[3]) * 1024 };
}

// ---------- 格式化 ----------

export function formatBytes(n) {
  if (!n || n < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export function parseSize(s) {
  const m = String(s).trim().match(/^([\d.]+)\s*([kmgt]?)b?$/i);
  if (!m) throw new Error(tr(`无法识别的大小：${s}`, `Can't parse size: ${s}`));
  const mult = { '': 1, k: 1e3, m: 1e6, g: 1e9, t: 1e12 }[m[2].toLowerCase()];
  return Math.round(parseFloat(m[1]) * mult);
}

export function daysSince(ms) {
  if (!ms) return null;
  return Math.max(0, Math.floor((Date.now() - ms) / 86_400_000));
}

export function ago(ms) {
  const d = daysSince(ms);
  if (d === null) return tr('时间未知', 'at an unknown time');
  if (d === 0) {
    const h = Math.floor((Date.now() - ms) / 3_600_000);
    return h <= 0 ? tr('刚刚', 'just now') : tr(`${h} 小时前`, `${plural(h, 'hour')} ago`);
  }
  if (d < 60) return tr(`${d} 天前`, `${plural(d, 'day')} ago`);
  if (d < 730) {
    const m = Math.floor(d / 30);
    return tr(`${m} 个月前`, `${plural(m, 'month')} ago`);
  }
  const y = Math.floor(d / 365);
  return tr(`${y} 年前`, `${plural(y, 'year')} ago`);
}

export function tildify(p) {
  return p.startsWith(HOME + '/') ? '~' + p.slice(HOME.length) : p;
}

export function shellQuote(s) {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

export function isInside(child, parent) {
  return child !== parent && child.startsWith(parent.endsWith('/') ? parent : parent + '/');
}

// ---------- 终端颜色与进度 ----------

let colorOn = process.stdout.isTTY && !process.env.NO_COLOR;
export function setColor(on) {
  colorOn = on;
}
const wrap = (code) => (s) => (colorOn ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const c = {
  bold: wrap('1'),
  dim: wrap('2'),
  red: wrap('31'),
  green: wrap('32'),
  yellow: wrap('33'),
  blue: wrap('34'),
  cyan: wrap('36'),
  gray: wrap('90'),
};

let progressShown = false;
export function progress(msg) {
  if (!process.stderr.isTTY) return;
  const cols = process.stderr.columns || 80;
  process.stderr.write('\r\x1b[2K' + c.gray(truncateWidth(msg, cols - 1)));
  progressShown = true;
}
export function progressDone() {
  if (progressShown && process.stderr.isTTY) process.stderr.write('\r\x1b[2K');
  progressShown = false;
}

/** 中文按 2 列宽计算。 */
export function strWidth(s) {
  let w = 0;
  for (const ch of String(s).replace(/\x1b\[[\d;]*m/g, '')) {
    const cp = ch.codePointAt(0);
    w += cp > 0x2e80 && !(cp >= 0xff61 && cp <= 0xff9f) ? 2 : 1;
  }
  return w;
}

export function truncateWidth(s, max) {
  if (strWidth(s) <= max) return s;
  let out = '';
  let w = 0;
  for (const ch of s) {
    const cw = strWidth(ch);
    if (w + cw > max - 1) break;
    out += ch;
    w += cw;
  }
  return out + '…';
}

export function padStart(s, width) {
  const w = strWidth(s);
  return w >= width ? s : ' '.repeat(width - w) + s;
}
