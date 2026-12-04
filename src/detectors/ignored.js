// 仓库里被 .gitignore 忽略、但体积很大的目录或文件（构建产物、临时实验输出、虚拟环境…）。
import fs from 'node:fs/promises';
import path from 'node:path';
import { git, run, pMap, ago, isInside, formatBytes, tildify } from '../util.js';
import { tr, list } from '../i18n.js';
import { finding } from '../model.js';

export const id = 'ignored';
export const label = () => tr('被忽略的大目录', 'ignored dirs');

const BUILD = new Set([
  'dist', 'build', 'out', '.next', '.nuxt', '.output', 'target', '.turbo', '.cache', '.parcel-cache',
  'coverage', '.svelte-kit', 'DerivedData', '.gradle', '.expo', '.vercel', 'storybook-static',
  '__pycache__', '.pytest_cache', '.mypy_cache', '.angular', '.docusaurus', '.vite', 'Pods',
]);
const TEMP = new Set(['.tmp', 'tmp', 'temp', '.temp', 'logs', 'log']);
const VENV = new Set(['.venv', 'venv', 'env']);

export async function detect(ctx) {
  const { repos, worktreePaths } = await ctx.repoIndex();
  const wts = [...worktreePaths];
  const out = [];
  let i = 0;
  for (const repo of repos) {
    ctx.tick(id, ++i, repos.length);
    const r = await git(repo.path, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], {
      timeout: 300_000,
    });
    if (!r.ok) continue;
    const entries = r.stdout
      .split('\0')
      .filter(Boolean)
      .filter((e) => !e.split('/').includes('node_modules')) // node_modules 有单独的检测器
      .map((e) => path.join(repo.path, e.replace(/\/$/, '')))
      // 含有 worktree 的目录不算（worktree 单独判断），worktree 内部也不算
      .filter((full) => !wts.some((w) => w === full || isInside(w, full) || isInside(full, w)));

    const sized = await pMap(entries, (full) => measure(full), 6);
    for (const s of sized) {
      if (!s || s.bytes < ctx.minSize) continue;
      const base = path.basename(s.full);
      let risk = 'review';
      let why = tr('不在版本库里', 'Not tracked by git');
      if (BUILD.has(base)) {
        risk = 'safe';
        why = tr('构建产物或缓存，可重新生成', 'Build output or cache — can be regenerated');
      } else if (TEMP.has(base)) {
        why = tr('临时/日志目录，不在版本库里', 'Temp/log directory, not tracked by git');
      } else if (VENV.has(base)) {
        why = tr('Python 虚拟环境，需要时重新创建', 'Python virtualenv — recreate when needed');
      }
      const details = [why, tr(`${ago(s.mtime)}有变动`, `Changed ${ago(s.mtime)}`)];
      if (s.top.length) details.push(tr('最大的：', 'Largest: ') + list(s.top.map((t) => `${t.name} ${formatBytes(t.bytes)}`)));
      out.push(
        finding({
          category: id,
          title: tildify(s.full),
          tag: s.isDir ? tr('目录', 'dir') : tr('文件', 'file'),
          bytes: s.bytes,
          risk,
          details,
          paths: [s.full],
          action: { type: 'trash', paths: [s.full] },
        }),
      );
    }
  }
  return out;
}

async function measure(full) {
  const st = await fs.lstat(full).catch(() => null);
  if (!st || st.isSymbolicLink()) return null;
  if (!st.isDirectory()) return { full, bytes: st.blocks * 512, isDir: false, mtime: st.mtimeMs, top: [] };
  // 一次 du 同时拿到总大小和一级子目录大小
  const r = await run('du', ['-k', '-d', '1', full], { timeout: 600_000 });
  const rows = r.stdout
    .trim()
    .split('\n')
    .map((l) => {
      const tab = l.indexOf('\t');
      return { bytes: parseInt(l.slice(0, tab), 10) * 1024, p: l.slice(tab + 1) };
    })
    .filter((x) => Number.isFinite(x.bytes));
  const total = rows.find((x) => x.p === full)?.bytes ?? 0;
  const top = rows
    .filter((x) => x.p !== full)
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 3)
    .filter((x) => x.bytes > total * 0.05)
    .map((x) => ({ name: path.basename(x.p), bytes: x.bytes }));
  return { full, bytes: total, isDir: true, mtime: st.mtimeMs, top };
}
