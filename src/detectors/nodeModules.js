// 长期没动的项目里的 node_modules：按仓库分组，用 git 活动和 lock 文件判断能不能删。
import path from 'node:path';
import { run, git, duMany, statSafe, pMap, ago, daysSince, isInside, tildify } from '../util.js';
import { tr } from '../i18n.js';
import { finding } from '../model.js';

export const id = 'node_modules';
export const label = () => 'node_modules';

const LOCKS = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb', 'bun.lock', 'npm-shrinkwrap.json'];

export async function detect(ctx) {
  const found = new Set();
  for (const root of ctx.roots) {
    const r = await run('find', [
      root, '-maxdepth', '8',
      '(', '-name', '.git', '-o', '-name', '.Trash', '-o', '-name', 'Library', ')', '-prune',
      '-o', '-type', 'd', '-name', 'node_modules', '-prune', '-print',
    ]);
    for (const l of r.stdout.split('\n')) if (l) found.add(l);
  }
  const { worktreePaths } = await ctx.repoIndex();
  const wts = [...worktreePaths];
  const candidates = [...found].filter((p) => !wts.some((w) => isInside(p, w)));

  // 按 git 仓库根目录分组（monorepo 里的多个 node_modules 合成一条）
  const groups = new Map();
  await pMap(
    candidates,
    async (nm) => {
      const proj = path.dirname(nm);
      const top = await git(proj, ['rev-parse', '--show-toplevel']);
      const root = top.ok ? top.stdout.trim() : proj;
      if (!groups.has(root)) groups.set(root, { root, isGit: top.ok, nms: [] });
      groups.get(root).nms.push(nm);
    },
    8,
  );

  const out = [];
  let i = 0;
  const all = [...groups.values()];
  for (const g of all) {
    ctx.tick(id, ++i, all.length);
    const last = await lastActivity(g);
    const days = daysSince(last);
    if (days === null || days < ctx.staleDays) continue;
    const bytes = await duMany(g.nms);
    if (bytes < ctx.minSize) continue;
    const hasLock = await anyLock(g);
    out.push(
      finding({
        category: id,
        title: tildify(g.root),
        tag: g.nms.length > 1 ? tr(`${g.nms.length} 个`, `${g.nms.length} dirs`) : undefined,
        bytes,
        risk: hasLock ? 'safe' : 'review',
        details: [
          tr(`项目最后改动 ${ago(last)}`, `Project last changed ${ago(last)}`),
          hasLock
            ? tr('有 lock 文件，需要时重新 install 即可', 'Has a lockfile — just reinstall when needed')
            : tr('没有 lock 文件，重装可能拿到不同版本', 'No lockfile — a reinstall may pull different versions'),
        ],
        paths: g.nms,
        action: { type: 'trash', paths: g.nms },
      }),
    );
  }
  return out;
}

async function lastActivity(g) {
  const times = [];
  const push = (s) => s && times.push(s.mtimeMs);
  push(await statSafe(g.root));
  if (g.isGit) {
    const ct = await git(g.root, ['log', '-1', '--format=%ct']);
    if (ct.ok && ct.stdout.trim()) times.push(Number(ct.stdout.trim()) * 1000);
    const gd = await git(g.root, ['rev-parse', '--absolute-git-dir']);
    if (gd.ok) push(await statSafe(path.join(gd.stdout.trim(), 'index')));
  }
  for (const nm of g.nms) {
    const proj = path.dirname(nm);
    push(await statSafe(path.join(proj, 'package.json')));
    for (const l of LOCKS) push(await statSafe(path.join(proj, l)));
  }
  return times.length ? Math.max(...times) : null;
}

async function anyLock(g) {
  const dirs = new Set([g.root, ...g.nms.map((nm) => path.dirname(nm))]);
  for (const d of dirs) for (const l of LOCKS) if (await statSafe(path.join(d, l))) return true;
  return false;
}
