// AI 编程工具（Claude Code / Cursor / Codex…）和手动创建的 git worktree。
// 关键判断：有没有未提交改动、是否已合并、是否推送、最近是否还在用。
import path from 'node:path';
import { git, duBytes, statSafe, pMap, ago, daysSince, exists } from '../util.js';
import { tr } from '../i18n.js';
import { finding, maxRisk } from '../model.js';
import { agentOf, readGitdirFile } from '../repos.js';

export const id = 'worktree';
export const label = () => 'worktree';

export async function detect(ctx) {
  const { repos, agentDirs, worktreePaths } = await ctx.repoIndex();
  const jobs = [];
  for (const repo of repos) for (const wt of repo.linked) jobs.push({ repo, wt });

  let done = 0;
  const results = await pMap(
    jobs,
    async ({ repo, wt }) => {
      const f = await analyze(repo, wt);
      ctx.tick(id, ++done, jobs.length);
      return f;
    },
    4,
  );

  // 孤立的 worktree：目录还在，但主仓库已经不记得它了
  for (const { dir, gitdir } of agentDirs) {
    if (worktreePaths.has(dir)) continue;
    if (gitdir && (await exists(gitdir))) continue;
    const bytes = await duBytes(dir);
    results.push(
      finding({
        category: id,
        title: tr(`${path.basename(dir)}（孤立）`, `${path.basename(dir)} (orphaned)`),
        tag: agentOf(dir) ?? 'git',
        bytes,
        risk: 'review',
        details: [
          tr('主仓库里已没有这个 worktree 的记录（仓库被删或已 prune）', 'The main repo no longer knows this worktree (repo deleted or pruned)'),
          tr('里面没提交的内容会一起删除', 'Anything uncommitted inside goes with it'),
        ],
        paths: [dir],
        action: { type: 'trash', paths: [dir] },
      }),
    );
  }
  return results.filter(Boolean);
}

async function analyze(repo, wt) {
  if (wt.prunable || !(await exists(wt.path))) return null;
  const gitdir = await readGitdirFile(wt.path);

  // 最后活动时间：HEAD / reflog（提交、切换分支时更新）+ 提交时间 + 未提交文件的修改时间。
  // 不用 index 的时间：任何工具跑一次 git status 都会刷新它，不代表有人在用。
  const times = [];
  for (const f of gitdir ? ['HEAD', 'logs/HEAD'] : []) {
    const s = await statSafe(path.join(gitdir, f));
    if (s) times.push(s.mtimeMs);
  }
  const ct = await git(wt.path, ['log', '-1', '--format=%ct', 'HEAD']);
  if (ct.ok && ct.stdout.trim()) times.push(Number(ct.stdout.trim()) * 1000);

  const st = await git(wt.path, ['status', '--porcelain']);
  const changed = st.ok ? st.stdout.split('\n').filter(Boolean) : [];
  const dirty = st.ok ? changed.length : null;
  for (const line of changed.slice(0, 50)) {
    const rel = line.slice(3).replace(/^.* -> /, '').replace(/^"(.*)"$/, '$1');
    const s = await statSafe(path.join(wt.path, rel));
    if (s) times.push(s.mtimeMs);
  }
  const lastActive = times.length ? Math.max(...times) : null;

  const mergedInto = await findMergedInto(repo, wt);
  const remote = await remoteState(repo, wt);
  const bytes = await duBytes(wt.path);

  let risk = 'safe';
  const details = [];
  if (dirty === null) {
    risk = 'careful';
    details.push(tr('读不到 git 状态', "Couldn't read git status"));
  } else if (dirty > 0) {
    risk = 'careful';
    details.push(tr(`${dirty} 处未提交改动，删除后会丢失`, `${dirty} uncommitted change${dirty === 1 ? '' : 's'} — would be lost`));
  } else {
    details.push(tr('没有未提交改动', 'No uncommitted changes'));
  }

  if (mergedInto) {
    details.push(tr(`已合并到 ${mergedInto}`, `Merged into ${mergedInto}`));
  } else {
    risk = maxRisk(risk, 'review');
    const n = remote.ahead;
    if (n > 0) details.push(tr(`未合并，${n} 个提交没推送（分支会保留）`, `Not merged; ${n} unpushed commit${n === 1 ? '' : 's'} (the branch is kept)`));
    else if (remote.onRemote) details.push(tr('未合并，分支已推送', 'Not merged; branch is pushed'));
    else details.push(tr('未合并，分支只在本地（删 worktree 不删分支）', 'Not merged; branch is local only (removing the worktree keeps the branch)'));
  }

  const days = daysSince(lastActive);
  if (days !== null && days < 2) {
    risk = maxRisk(risk, 'review');
    details.push(tr(`${ago(lastActive)}还在用`, `Active ${ago(lastActive)} — may still be in use`));
  } else {
    details.push(tr(`最后活动 ${ago(lastActive)}`, `Last active ${ago(lastActive)}`));
  }

  let action;
  if (wt.locked) {
    risk = 'careful';
    details.push(tr('已被 git worktree lock 锁定', 'Locked with git worktree lock'));
    action = {
      type: 'manual',
      hint: tr(
        `先确认没人在用，再运行 git -C ${repo.path} worktree unlock ${wt.path}`,
        `Make sure nothing is using it, then run git -C ${repo.path} worktree unlock ${wt.path}`,
      ),
    };
  } else {
    const argv = ['git', '-C', repo.path, 'worktree', 'remove'];
    if (dirty > 0) argv.push('--force');
    argv.push(wt.path);
    action = { type: 'command', argv };
  }

  return finding({
    category: id,
    title: `${path.basename(repo.path)} · ${wt.branch ?? `detached@${(wt.head || '').slice(0, 7)}`}`,
    tag: agentOf(wt.path) ?? 'git',
    bytes,
    risk,
    details,
    paths: [wt.path],
    action,
    check: { kind: 'worktree', path: wt.path, dirty },
  });
}

function integrationRefs(repo) {
  return (repo._refs ??= (async () => {
    const refs = [];
    const add = (r) => r && !refs.includes(r) && refs.push(r);
    const oh = await git(repo.path, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']);
    if (oh.ok) add(oh.stdout.trim());
    for (const b of ['main', 'master', 'develop', 'dev']) {
      if ((await git(repo.path, ['rev-parse', '--verify', '-q', `refs/heads/${b}`])).ok) add(b);
      if ((await git(repo.path, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${b}`])).ok) add(`origin/${b}`);
    }
    if (repo.main.branch) add(repo.main.branch);
    return refs;
  })());
}

async function findMergedInto(repo, wt) {
  if (!wt.head) return null;
  for (const ref of await integrationRefs(repo)) {
    if (ref === wt.branch) continue;
    const r = await git(repo.path, ['merge-base', '--is-ancestor', wt.head, ref]);
    if (r.ok) return ref;
  }
  return null;
}

async function remoteState(repo, wt) {
  if (wt.branch) {
    const up = await git(repo.path, ['rev-parse', '--abbrev-ref', `${wt.branch}@{upstream}`]);
    if (up.ok && up.stdout.trim()) {
      const n = await git(repo.path, ['rev-list', '--count', `${up.stdout.trim()}..${wt.head}`]);
      return { onRemote: true, ahead: Number(n.stdout.trim()) || 0 };
    }
  }
  const r = await git(repo.path, ['for-each-ref', '--contains', wt.head, '--count=1', '--format=%(refname)', 'refs/remotes']);
  return { onRemote: r.ok && r.stdout.trim().length > 0, ahead: 0 };
}
