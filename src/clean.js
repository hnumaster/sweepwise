// 清理：先重新确认（文件还在？worktree 有没有新改动？日志有没有被打开？），再执行。
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline/promises';
import { c, git, home, exists, formatBytes, freeSpace, openBy, shellQuote, tildify } from './util.js';
import { tr } from './i18n.js';
import { RISKS } from './model.js';
import { save } from './scan.js';
import { spotlightHasApp } from './detectors/leftovers.js';

const s = (n) => (n === 1 ? '' : 's');

export function select(findings, tokens) {
  const picked = new Map();
  const errors = [];
  for (const tok of tokens.flatMap((t) => String(t).split(/[\s,，]+/)).filter(Boolean)) {
    if (RISKS[tok]) {
      for (const f of findings) if (f.risk === tok && f.action.type !== 'manual') picked.set(f.id, f);
      continue;
    }
    const m = tok.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) {
      errors.push(tr(`看不懂「${tok}」`, `Can't parse "${tok}"`));
      continue;
    }
    const [a, b] = [Number(m[1]), Number(m[2] ?? m[1])];
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
      const f = findings.find((x) => x.id === i);
      if (f) picked.set(i, f);
      else errors.push(tr(`没有编号 ${i}`, `No item #${i}`));
    }
  }
  return { picked: [...picked.values()].filter((f) => !f.done), errors };
}

function describeAction(f, del) {
  const a = f.action;
  if (a.type === 'trash') {
    const verb = del ? tr('直接删除', 'Delete') : tr('移到废纸篓', 'Move to Trash:');
    const n = a.paths.length;
    return n === 1 ? `${verb} ${tildify(a.paths[0])}` : tr(`${verb} ${n} 个路径`, `${verb} ${n} paths`);
  }
  if (a.type === 'command') {
    const show = (x) => {
      const t = tildify(x);
      return t.startsWith('~/') ? '~/' + shellQuote(t.slice(2)) : shellQuote(t);
    };
    return tr('运行 ', 'Run: ') + a.argv.map(show).join(' ');
  }
  return tr('需手动：', 'Manual: ') + a.hint;
}

export async function clean(result, tokens, opts = {}) {
  const { picked, errors } = select(result.findings, tokens);
  for (const e of errors) console.log(c.yellow(e));
  if (!picked.length) {
    console.log(tr('没有选中可以清理的项。', 'Nothing selected that can be cleaned.'));
    return;
  }
  const actionable = picked.filter((f) => f.action.type !== 'manual');
  const manual = picked.filter((f) => f.action.type === 'manual');

  console.log('');
  if (actionable.length) {
    const total = formatBytes(actionable.reduce((a, f) => a + f.bytes, 0));
    const n = actionable.length;
    console.log(c.bold(tr(`将要清理 ${n} 项，共 ${total}：`, `About to clean ${n} item${s(n)}, ${total} in total:`)));
    for (const f of actionable) {
      console.log(`  [${f.id}] ${c[RISKS[f.risk].color]('●')} ${formatBytes(f.bytes).padStart(8)}  ${f.title}`);
      console.log(c.gray(`        ${describeAction(f, opts.delete)}`));
    }
  }
  if (manual.length) {
    console.log(c.bold('\n' + tr('这几项需要你手动处理：', 'These need to be handled by hand:')));
    for (const f of manual) console.log(`  [${f.id}] ${f.title}\n${c.yellow('        ' + f.action.hint)}`);
  }
  if (!actionable.length) return;

  if (actionable.some((f) => f.risk === 'careful')) {
    console.log(
      c.red(
        '\n' +
          tr(
            '注意：选中的项里有红色（谨慎）项，删除后可能丢失未提交的改动或数据。',
            'Heads up: the selection includes red (careful) items — uncommitted changes or data may be lost.',
          ),
      ),
    );
  }
  if (opts.delete) {
    console.log(c.red(tr('使用了 --delete：会直接删除，不能从废纸篓恢复。', '--delete is on: items are deleted outright and cannot be restored from the Trash.')));
  }

  if (!opts.yes) {
    if (!process.stdin.isTTY) {
      console.log(tr('非交互环境下请加 --yes 确认。', 'Not running in an interactive terminal — add --yes to confirm.'));
      return;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const ans = (await rl.question('\n' + tr('确认执行？(y/N) ', 'Proceed? (y/N) '))).trim().toLowerCase();
    rl.close();
    if (ans !== 'y' && ans !== 'yes') {
      console.log(tr('已取消，什么都没动。', 'Cancelled. Nothing was touched.'));
      return;
    }
  }

  const before = await freeSpace();
  let trashed = 0;
  console.log('');
  for (const f of actionable) {
    const skip = await revalidate(f);
    if (skip) {
      console.log(`${c.yellow(tr('跳过', 'Skipped'))} [${f.id}] ${f.title}${tr('：', ': ')}${skip}`);
      continue;
    }
    const ok = await execute(f, opts);
    if (ok === true) {
      f.done = true;
      if (f.action.type === 'trash' && !opts.delete) trashed += f.bytes;
      console.log(`${c.green('✓')} [${f.id}] ${f.title}  ${c.gray(formatBytes(f.bytes))}`);
    } else {
      console.log(`${c.red('✗')} [${f.id}] ${f.title}${tr('：', ': ')}${ok}`);
    }
  }
  await save(result);

  const after = await freeSpace();
  console.log('');
  console.log(tr('可用空间：', 'Free space: ') + `${formatBytes(before.free)} → ${c.bold(formatBytes(after.free))}`);
  if (trashed) {
    const t = formatBytes(trashed);
    console.log(c.gray(tr(`另有约 ${t} 在废纸篓里，清空废纸篓后才会真正释放。`, `About ${t} is now in the Trash — empty the Trash to actually free it.`)));
  }
}

async function revalidate(f) {
  const ck = f.check ?? {};
  if (ck.kind === 'worktree') {
    if (!(await exists(ck.path))) return tr('目录已经不在了', 'The directory is gone');
    const st = await git(ck.path, ['status', '--porcelain']);
    if (!st.ok) return tr('读不到 git 状态', "Couldn't read git status");
    const n = st.stdout.split('\n').filter(Boolean).length - (ck.dirty ?? 0);
    if (n > 0) return tr(`扫描之后又多了 ${n} 处改动，请重新扫描`, `${n} new change${s(n)} since the scan — please rescan`);
    return null;
  }
  if (ck.kind === 'log') {
    const pids = await openBy(ck.path);
    if (pids.length) return tr(`进程 ${pids.join(', ')} 正在使用它`, `In use by process ${pids.join(', ')}`);
  }
  if (ck.kind === 'leftover' && (await spotlightHasApp(ck.bid, ck.vendorOnly))) {
    return tr('对应的应用又出现了', 'The app is installed again');
  }
  if (f.action.type === 'trash') {
    const alive = [];
    for (const p of f.action.paths) if (await exists(p)) alive.push(p);
    if (!alive.length) return tr('已经不在了', 'Already gone');
    f.action.paths = alive;
  }
  return null;
}

async function execute(f, opts) {
  const a = f.action;
  if (a.type === 'trash') return opts.delete ? removeAll(a.paths) : moveToTrash(a.paths);
  if (a.type === 'command') {
    console.log(c.gray('$ ' + a.argv.map((x) => shellQuote(x)).join(' ')));
    const code = await new Promise((resolve) => {
      const p = spawn(a.argv[0], a.argv.slice(1), { stdio: 'inherit' });
      p.on('error', () => resolve(127));
      p.on('close', resolve);
    });
    return code === 0 ? true : tr(`命令退出码 ${code}`, `Command exited with code ${code}`);
  }
  return tr('需要手动处理', 'Needs to be handled by hand');
}

async function removeAll(paths) {
  try {
    for (const p of paths) await fs.rm(p, { recursive: true, force: true });
    return true;
  } catch (e) {
    return e.message;
  }
}

async function moveToTrash(paths) {
  // macOS 15+ 自带 /usr/bin/trash，能在 Finder 里「放回原处」
  if (!process.env.SWEEPWISE_TRASH_DIR && (await exists('/usr/bin/trash'))) {
    for (let i = 0; i < paths.length; i += 200) {
      const chunk = paths.slice(i, i + 200);
      const res = await new Promise((resolve) => {
        const p = spawn('/usr/bin/trash', chunk, { stdio: ['ignore', 'ignore', 'pipe'] });
        let err = '';
        p.stderr.on('data', (d) => (err += d));
        p.on('error', (e) => resolve(e.message));
        p.on('close', (code) => resolve(code === 0 ? true : err.trim() || `trash exited with code ${code}`));
      });
      if (res !== true) return res;
    }
    return true;
  }
  // 兜底（以及测试）：直接移动到废纸篓目录，同一个卷上是瞬间完成的重命名
  const trashDir = process.env.SWEEPWISE_TRASH_DIR || home('.Trash');
  try {
    await fs.mkdir(trashDir, { recursive: true });
    for (const p of paths) {
      let dest = path.join(trashDir, path.basename(p));
      if (await exists(dest)) dest += ` ${Date.now()}`;
      await fs.rename(p, dest);
    }
    return true;
  } catch (e) {
    return e.message;
  }
}
