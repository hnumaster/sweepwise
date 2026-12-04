// Chromium 系浏览器里各网站占用的本地存储（IndexedDB、旧版文件系统 API、存储桶）。
// 浏览器设置页往往只显示其中一部分，比如旧版文件系统存储就不计入。
import fs from 'node:fs/promises';
import path from 'node:path';
import { run, home, exists, duBytes, pMap, readdirSafe, statSafe, ago, isRunning, formatBytes } from '../util.js';
import { tr } from '../i18n.js';
import { finding } from '../model.js';

export const id = 'browser';
export const label = () => tr('浏览器', 'browsers');

const BROWSERS = [
  { name: 'Chrome', dir: 'Library/Application Support/Google/Chrome', scheme: 'chrome', proc: 'Google Chrome.app' },
  { name: 'Chrome Beta', dir: 'Library/Application Support/Google/Chrome Beta', scheme: 'chrome', proc: 'Google Chrome Beta.app' },
  { name: 'Chrome Canary', dir: 'Library/Application Support/Google/Chrome Canary', scheme: 'chrome', proc: 'Google Chrome Canary.app' },
  { name: 'Edge', dir: 'Library/Application Support/Microsoft Edge', scheme: 'edge', proc: 'Microsoft Edge.app' },
  { name: 'Brave', dir: 'Library/Application Support/BraveSoftware/Brave-Browser', scheme: 'brave', proc: 'Brave Browser.app' },
  { name: 'Arc', dir: 'Library/Application Support/Arc/User Data', scheme: 'chrome', proc: 'Arc.app' },
  { name: 'Vivaldi', dir: 'Library/Application Support/Vivaldi', scheme: 'vivaldi', proc: 'Vivaldi.app' },
];

export async function detect(ctx) {
  const out = [];
  for (const b of BROWSERS) {
    const base = home(b.dir);
    if (!(await exists(base))) continue;
    for (const prof of await readdirSafe(base)) {
      const pdir = path.join(base, prof);
      if (!(await exists(path.join(pdir, 'Preferences')))) continue;
      ctx.tick(id, 0, 0, `${b.name}/${prof}`);
      out.push(...(await scanProfile(b, prof, pdir, ctx)));
    }
  }
  return out;
}

/** "https_www.example.com_0" -> "https://www.example.com" */
export function originFromId(s) {
  const m = s.match(/^([a-z][a-z0-9+.-]*)_(.+)_(\d+)$/i);
  if (!m) return s;
  return `${m[1]}://${m[2]}${m[3] !== '0' ? ':' + m[3] : ''}`;
}

/** 从 File System/Origins 的 LevelDB 日志里解析「目录编号 -> 网站」。 */
export function parseOriginsDb(buf) {
  const map = {};
  const marker = Buffer.from('ORIGIN:');
  let i = 0;
  while ((i = buf.indexOf(marker, i)) !== -1) {
    const klen = buf[i - 1];
    if (klen > marker.length && klen < 128) {
      const key = buf.subarray(i, i + klen).toString('latin1');
      const vlen = buf[i + klen];
      if (vlen > 0 && vlen < 16) {
        const val = buf.subarray(i + klen + 1, i + klen + 1 + vlen).toString('latin1');
        if (/^\d+$/.test(val)) map[val] = key.slice(marker.length);
      }
    }
    i += marker.length;
  }
  return map;
}

function normalizeOrigin(s) {
  return s.split('^')[0].replace(/\/$/, '');
}

async function scanProfile(b, prof, pdir, ctx) {
  /** origin -> { idb, fs, buckets, paths[], lastAccess } */
  const sites = new Map();
  const site = (o) => {
    if (!sites.has(o)) sites.set(o, { idb: 0, fs: 0, buckets: 0, paths: [], lastAccess: 0 });
    return sites.get(o);
  };

  // 1) IndexedDB
  const idbDir = path.join(pdir, 'IndexedDB');
  const idbEntries = (await readdirSafe(idbDir)).filter((n) => /\.indexeddb\.(leveldb|blob)$/.test(n));
  await pMap(
    idbEntries,
    async (n) => {
      const p = path.join(idbDir, n);
      const bytes = await duBytes(p);
      const s = site(originFromId(n.replace(/\.indexeddb\.(leveldb|blob)$/, '')));
      s.idb += bytes;
      s.paths.push(p);
    },
    6,
  );

  // 2) 旧版文件系统 API（File System/<编号>）
  const fsDir = path.join(pdir, 'File System');
  let originMap = {};
  for (const n of await readdirSafe(path.join(fsDir, 'Origins'))) {
    if (!/\.(log|ldb)$/.test(n)) continue;
    const buf = await fs.readFile(path.join(fsDir, 'Origins', n)).catch(() => null);
    if (buf) originMap = { ...originMap, ...parseOriginsDb(buf) };
  }
  const fsIds = (await readdirSafe(fsDir)).filter((n) => /^\d+$/.test(n));
  await pMap(
    fsIds,
    async (n) => {
      const p = path.join(fsDir, n);
      const bytes = await duBytes(p);
      const s = site(originMap[n] ? originFromId(originMap[n]) : tr(`未知网站 #${n}`, `Unknown site #${n}`));
      s.fs += bytes;
      s.paths.push(p);
    },
    6,
  );

  // 3) 存储桶（WebStorage/<id>，由 QuotaManager 数据库记录归属和最后访问时间）
  const quota = path.join(pdir, 'WebStorage', 'QuotaManager');
  if (await exists(quota)) {
    const r = await run('/usr/bin/sqlite3', [
      '-readonly',
      '-separator',
      '\t',
      `file:${quota.replace(/\?/g, '%3f').replace(/#/g, '%23')}?immutable=1`,
      'select id, storage_key, last_accessed from buckets',
    ]);
    const rows = r.stdout.split('\n').filter(Boolean).map((l) => l.split('\t'));
    const lastByOrigin = new Map();
    for (const [, key, la] of rows) {
      const o = normalizeOrigin(key);
      const ms = Number(la) / 1000 - 11644473600000; // Chrome 时间：1601 年起的微秒数
      if (ms > (lastByOrigin.get(o) ?? 0)) lastByOrigin.set(o, ms);
    }
    await pMap(
      rows,
      async ([bid, key]) => {
        const p = path.join(pdir, 'WebStorage', bid);
        if (!(await statSafe(p))) return;
        const bytes = await duBytes(p);
        if (bytes < 1e6) return;
        const s = site(normalizeOrigin(key));
        s.buckets += bytes;
        s.paths.push(p);
      },
      6,
    );
    for (const [o, ms] of lastByOrigin) if (sites.has(o)) sites.get(o).lastAccess = ms;
  }

  const running = await isRunning(b.proc);
  const out = [];
  for (const [origin, s] of sites) {
    const bytes = s.idb + s.fs + s.buckets;
    if (bytes < ctx.minSize) continue;
    const parts = [];
    if (s.idb) parts.push(`IndexedDB ${formatBytes(s.idb)}`);
    if (s.fs) parts.push(tr(`旧版文件系统 ${formatBytes(s.fs)}`, `legacy FileSystem ${formatBytes(s.fs)}`));
    if (s.buckets) parts.push(tr(`存储桶 ${formatBytes(s.buckets)}`, `storage buckets ${formatBytes(s.buckets)}`));
    const details = [parts.join(' + ')];
    if (s.fs > 1e9) details.push(tr('旧版文件系统那部分浏览器设置页里看不到', "The legacy FileSystem part doesn't show in the browser's settings page"));
    if (s.lastAccess) details.push(tr(`最后访问 ${ago(s.lastAccess)}`, `Last visited ${ago(s.lastAccess)}`));
    if (/\/\/(localhost|127\.0\.0\.1)/.test(origin)) details.push(tr('本地开发站点', 'Local dev site'));
    const isKnown = origin.includes('://');
    const url = `${b.scheme}://settings/content/siteDetails?site=${encodeURIComponent(origin)}`;
    const all = `${b.scheme}://settings/content/all`;
    const hint = isKnown
      ? tr(`在 ${b.name} 打开 ${url} ，点「删除数据」`, `Open ${url} in ${b.name} and click "Delete data"`)
      : tr(
          `在 ${b.name} 打开 ${all} 按大小排序删除；或退出 ${b.name} 后删除 ${s.paths.join(' ')}`,
          `Open ${all} in ${b.name} and delete by size, or quit ${b.name} and delete ${s.paths.join(' ')}`,
        );
    out.push({
      ...finding({
        category: id,
        title: origin,
        tag: prof === 'Default' ? b.name : `${b.name}/${prof}`,
        bytes,
        risk: 'review',
        details,
        paths: s.paths,
        action: { type: 'manual', hint },
      }),
      browserRunning: running,
    });
  }
  return out;
}
