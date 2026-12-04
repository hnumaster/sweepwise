// 端到端测试：在一个临时造的假 $HOME 里扫描并清理，不碰真实文件。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(root, 'bin', 'sweepwise.js');
const ONLY = 'worktree,ignored,bigfile,leftover,node_modules,cache';

test('scan and clean inside a fake $HOME', { skip: process.platform !== 'darwin' }, () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sweepwise-e2e-')));
  try {
    execFileSync('bash', [path.join(root, 'test', 'fixtures', 'make-home.sh'), tmp]);
    const home = path.join(tmp, 'home');
    const env = { ...process.env, HOME: home, SWEEPWISE_TRASH_DIR: path.join(tmp, 'trash'), NO_COLOR: '1' };
    const run = (...args) =>
      spawnSync(process.execPath, [bin, ...args, '--lang', 'en', '--min-size', '100k', '--only', ONLY], { env, encoding: 'utf8' });

    const scanned = run('scan', '--json');
    assert.equal(scanned.status, 0, scanned.stderr);
    const { findings } = JSON.parse(scanned.stdout);
    const by = (pred) => findings.find(pred);
    const wt = (branch) => by((f) => f.category === 'worktree' && f.title.endsWith(branch));

    assert.equal(wt('claude/merged').risk, 'safe');
    assert.equal(wt('claude/unmerged').risk, 'review');
    assert.equal(wt('claude/dirty').risk, 'careful');
    assert.equal(by((f) => f.title.endsWith('/dist')).risk, 'safe');
    assert.equal(by((f) => f.title.endsWith('/.tmp')).risk, 'review');
    assert.ok(!by((f) => f.title.includes('/.claude')), 'an ignored dir holding worktrees must not be listed on its own');
    const log = by((f) => f.title.endsWith('worker.log'));
    assert.equal(log.risk, 'safe');
    assert.ok(log.details.some((d) => d.includes('redis not available')), 'shows the last log line');
    assert.equal(by((f) => f.category === 'leftover').title, 'com.example.goneapp');
    assert.equal(by((f) => f.category === 'node_modules').risk, 'safe');

    // 扫描之后往「已合并」的 worktree 里加文件：清理时必须跳过它
    fs.writeFileSync(path.join(home, 'Documents/proj/.claude/worktrees/merged/new.txt'), 'new');
    const cleaned = run('clean', 'safe', '--yes');
    assert.equal(cleaned.status, 0, cleaned.stderr);
    assert.match(cleaned.stdout, /Skipped \[\d+\] proj · claude\/merged/);
    assert.ok(fs.existsSync(path.join(home, 'Documents/proj/.claude/worktrees/merged')));

    const trash = fs.readdirSync(path.join(tmp, 'trash'));
    for (const name of ['dist', 'java_error_in_idea.hprof', 'node_modules', 'pip', 'worker.log']) {
      assert.ok(trash.includes(name), `${name} should be in the Trash`);
    }
    // 黄色、红色项不会被 clean safe 选中
    assert.ok(fs.existsSync(path.join(home, 'Documents/proj/.claude/worktrees/dirty')));
    assert.ok(fs.existsSync(path.join(home, 'Library/Containers/com.example.goneapp')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
