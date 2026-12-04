import fs from 'node:fs/promises';
import path from 'node:path';
import { home, exists, freeSpace, progress, progressDone, isInside } from './util.js';
import { CATEGORIES } from './model.js';
import { tr, getLang } from './i18n.js';
import { createRepoIndex } from './repos.js';
import * as worktrees from './detectors/worktrees.js';
import * as ignored from './detectors/ignored.js';
import * as bigfiles from './detectors/bigfiles.js';
import * as browsers from './detectors/browsers.js';
import * as leftovers from './detectors/leftovers.js';
import * as nodeModules from './detectors/nodeModules.js';
import * as xcode from './detectors/xcode.js';
import * as docker from './detectors/docker.js';
import * as caches from './detectors/caches.js';

export const DETECTORS = [worktrees, ignored, bigfiles, browsers, leftovers, nodeModules, xcode, docker, caches];

const DEFAULT_ROOTS = [
  'Documents', 'Desktop', 'Downloads', 'code', 'Code', 'projects', 'Projects', 'dev', 'Developer',
  'src', 'workspace', 'work', 'repos', 'git', 'github', 'Sites',
];

export const LAST_SCAN = home('Library', 'Caches', 'sweepwise', 'last-scan.json');

export async function defaultRoots() {
  const out = [];
  for (const r of DEFAULT_ROOTS) {
    const p = home(r);
    // 大小写不敏感的文件系统上 code / Code 是同一个目录
    if ((await exists(p)) && !out.some((o) => o.toLowerCase() === p.toLowerCase())) out.push(await fs.realpath(p));
  }
  return out;
}

export async function scan(opts) {
  const started = Date.now();
  const roots = opts.roots?.length ? opts.roots.map((r) => path.resolve(r)) : await defaultRoots();
  const selected = opts.only?.length ? DETECTORS.filter((d) => opts.only.includes(d.id)) : DETECTORS;

  const status = new Map(selected.map((d) => [d.id, '…']));
  let lastRender = 0;
  const render = (force) => {
    if (!force && Date.now() - lastRender < 120) return;
    lastRender = Date.now();
    const pending = [...status].filter(([, s]) => s !== 'done');
    const parts = pending.slice(0, 3).map(([id, s]) => `${DETECTORS.find((d) => d.id === id).label()} ${s}`);
    const n = `${selected.length - pending.length}/${selected.length}`;
    progress(tr(`扫描中（${n}）`, `Scanning (${n})`) + `  ${parts.join('  ·  ')}`);
  };

  const ctx = {
    roots,
    minSize: opts.minSize,
    cacheMin: Math.min(opts.minSize, 200e6),
    staleDays: opts.staleDays,
    tick(id, i, n, note) {
      status.set(id, n ? `${i}/${n}` : note ? String(note).split('/').pop() : '…');
      render();
    },
  };
  ctx.repoIndex = createRepoIndex(ctx);

  const errors = [];
  const results = await Promise.all(
    selected.map(async (d) => {
      try {
        return await d.detect(ctx);
      } catch (e) {
        errors.push(`${d.label()}${tr('：', ': ')}${e.message}`);
        return [];
      } finally {
        status.set(d.id, 'done');
        render(true);
      }
    }),
  );
  progressDone();

  const findings = dedupe(results.flat());
  const order = Object.fromEntries(CATEGORIES.map((c, i) => [c.key, i]));
  findings.sort((a, b) => order[a.category] - order[b.category] || b.bytes - a.bytes);
  findings.forEach((f, i) => (f.id = i + 1));

  const result = {
    tool: 'sweepwise',
    version: 1,
    lang: getLang(),
    createdAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    roots,
    disk: await freeSpace(),
    findings,
    errors,
  };
  await save(result);
  return result;
}

/** 如果一条发现的所有路径都在另一条发现的某个路径里面，就去掉它（避免重复计算）。 */
export function dedupe(findings) {
  return findings.filter(
    (f) =>
      !f.paths.length ||
      !findings.some(
        (g) => g !== f && g.paths.length && f.paths.every((p) => g.paths.some((q) => isInside(p, q))),
      ),
  );
}

export async function save(result) {
  await fs.mkdir(path.dirname(LAST_SCAN), { recursive: true });
  await fs.writeFile(LAST_SCAN, JSON.stringify(result, null, 2));
}

export async function loadLast() {
  try {
    return JSON.parse(await fs.readFile(LAST_SCAN, 'utf8'));
  } catch {
    return null;
  }
}
