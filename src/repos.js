// 找出本机的 Git 仓库和它们的 worktree，供多个检测器共用。
import fs from 'node:fs/promises';
import path from 'node:path';
import { run, git, home, exists, progress } from './util.js';
import { tr } from './i18n.js';

/** AI 编程工具在仓库外存放 worktree 的位置。 */
export const AGENT_HOMES = [
  [home('.cursor', 'worktrees'), 'Cursor'],
  [home('.codex', 'worktrees'), 'Codex'],
  [home('.claude', 'worktrees'), 'Claude Code'],
  [home('.windsurf', 'worktrees'), 'Windsurf'],
  [home('conductor', 'workspaces'), 'Conductor'],
];

/** 仓库内部由 AI 工具创建 worktree 的目录片段。 */
const IN_REPO_AGENT_DIRS = [
  ['/.claude/worktrees/', 'Claude Code'],
  ['/.cursor/worktrees/', 'Cursor'],
  ['/.codex/worktrees/', 'Codex'],
  ['/.conductor/', 'Conductor'],
  ['/.worktrees/', null],
];

export function agentOf(p) {
  for (const [dir, name] of AGENT_HOMES) if (p.startsWith(dir + '/')) return name;
  for (const [frag, name] of IN_REPO_AGENT_DIRS) if (p.includes(frag)) return name;
  return null;
}

export function parseWorktreeList(out) {
  const items = [];
  let cur = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice('worktree '.length) };
      items.push(cur);
    } else if (!cur) {
      continue;
    } else if (line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (line === 'detached') cur.detached = true;
    else if (line === 'bare') cur.bare = true;
    else if (line.startsWith('locked')) cur.locked = true;
    else if (line.startsWith('prunable')) cur.prunable = true;
  }
  return items;
}

/** 读取 worktree 目录里的 .git 文件，返回 gitdir（不存在则 null）。 */
export async function readGitdirFile(dir) {
  try {
    const txt = await fs.readFile(path.join(dir, '.git'), 'utf8');
    const m = txt.match(/^gitdir:\s*(.+)$/m);
    return m ? path.resolve(dir, m[1].trim()) : null;
  } catch {
    return null;
  }
}

export function createRepoIndex(ctx) {
  let promise;
  return () => (promise ??= build(ctx));
}

async function build(ctx) {
  progress(tr('查找 Git 仓库…', 'Finding git repositories…'));
  const repoSet = new Set();
  for (const root of ctx.roots) {
    const r = await run('find', [
      root, '-maxdepth', '6',
      '(', '-name', 'node_modules', '-o', '-name', '.Trash', '-o', '-name', 'Library', ')', '-prune',
      '-o', '-name', '.git', '-type', 'd', '-print',
    ]);
    for (const line of r.stdout.split('\n')) if (line.endsWith('/.git')) repoSet.add(path.dirname(line));
  }

  // 仓库外的 AI 工具 worktree：顺着 .git 文件找回主仓库
  const agentDirs = [];
  for (const [base] of AGENT_HOMES) {
    if (!(await exists(base))) continue;
    const r = await run('find', [base, '-maxdepth', '3', '-name', '.git', '-prune', '-print']);
    for (const line of r.stdout.split('\n').filter(Boolean)) {
      const dir = path.dirname(line);
      const gitdir = await readGitdirFile(dir);
      agentDirs.push({ dir, gitdir });
      const m = gitdir && gitdir.match(/^(.*)\/\.git\/worktrees\/[^/]+$/);
      if (m && (await exists(m[1]))) repoSet.add(m[1]);
    }
  }

  const repos = [];
  const worktreePaths = new Set();
  for (const repo of [...repoSet].sort()) {
    const r = await git(repo, ['worktree', 'list', '--porcelain']);
    if (!r.ok) continue;
    const list = parseWorktreeList(r.stdout);
    if (!list.length || list[0].bare) continue;
    // 主仓库是 list[0]；如果发现的是某个 worktree 的主仓库路径不一致（比如软链接），以 git 的为准
    repos.push({ path: list[0].path, main: list[0], linked: list.slice(1) });
    for (const wt of list.slice(1)) worktreePaths.add(wt.path);
  }
  // 去重（同一个仓库可能通过不同路径发现）
  const seen = new Set();
  const uniq = repos.filter((r) => (seen.has(r.path) ? false : seen.add(r.path)));
  return { repos: uniq, worktreePaths, agentDirs };
}
