import test from 'node:test';
import assert from 'node:assert/strict';
import { originFromId, parseOriginsDb } from '../src/detectors/browsers.js';
import { parseDockerSize } from '../src/detectors/docker.js';
import { similarInstalled } from '../src/detectors/leftovers.js';
import { parseWorktreeList } from '../src/repos.js';
import { select } from '../src/clean.js';
import { dedupe } from '../src/scan.js';
import { parseSize, formatBytes, strWidth } from '../src/util.js';
import { finding } from '../src/model.js';
import { setLang, detectLang } from '../src/i18n.js';
import { wrap } from '../src/report.js';

test('浏览器存储目录名还原成网址', () => {
  assert.equal(originFromId('https_www.example.com_0'), 'https://www.example.com');
  assert.equal(originFromId('http_localhost_3000'), 'http://localhost:3000');
});

test('解析 File System/Origins 的 LevelDB 记录', () => {
  // tag(1) + keylen + key + vallen + value，和 Chrome 写入的格式一致
  const key = Buffer.from('ORIGIN:https_app.clipchamp.com_0');
  const val = Buffer.from('120');
  const buf = Buffer.concat([Buffer.from([1, key.length]), key, Buffer.from([val.length]), val]);
  assert.deepEqual(parseOriginsDb(buf), { 120: 'https_app.clipchamp.com_0' });
});

test('docker 大小格式', () => {
  assert.equal(parseDockerSize('7.739GB (60%)'), 7.739e9);
  assert.equal(parseDockerSize('0B'), 0);
});

test('卸载残留：识别同一产品的新版本', () => {
  assert.equal(similarInstalled('com.dingtalk.mac', ['com.alibaba.DingTalkMac']), 'com.alibaba.DingTalkMac');
  assert.equal(similarInstalled('com.dragonest.autochess', ['com.alibaba.DingTalkMac']), null);
  assert.equal(similarInstalled('com.example.app', ['com.other.app']), null); // 通用词不算
});

test('解析 git worktree list --porcelain', () => {
  const out = 'worktree /r\nHEAD aaa\nbranch refs/heads/main\n\nworktree /r/.claude/worktrees/x\nHEAD bbb\nbranch refs/heads/claude/x\nlocked\n\nworktree /gone\nHEAD ccc\ndetached\nprunable gitdir file points to non-existent location\n';
  const l = parseWorktreeList(out);
  assert.equal(l.length, 3);
  assert.equal(l[1].branch, 'claude/x');
  assert.ok(l[1].locked);
  assert.ok(l[2].detached && l[2].prunable);
});

const F = (id, risk, type = 'trash', paths = [`/p${id}`]) => ({
  ...finding({ category: 'cache', title: `t${id}`, bytes: 1, risk, paths, action: type === 'manual' ? { type, hint: 'x' } : { type, paths } }),
  id,
});

test('选择编号：数字、范围、风险等级、错误输入', () => {
  setLang('zh');
  const fs = [F(1, 'safe'), F(2, 'review'), F(3, 'safe', 'manual'), F(4, 'careful')];
  assert.deepEqual(select(fs, ['1 2']).picked.map((f) => f.id), [1, 2]);
  assert.deepEqual(select(fs, ['2-4']).picked.map((f) => f.id), [2, 3, 4]);
  assert.deepEqual(select(fs, ['safe']).picked.map((f) => f.id), [1]); // 手动项不会被批量选中
  assert.deepEqual(select(fs, ['9', 'abc']).errors, ['没有编号 9', '看不懂「abc」']);
  setLang('en');
  assert.deepEqual(select(fs, ['9', 'abc']).errors, ['No item #9', 'Can\'t parse "abc"']);
});

test('语言检测：参数 > 环境变量 > 系统', () => {
  assert.equal(detectLang('zh'), 'zh');
  assert.equal(detectLang('en', { SWEEPWISE_LANG: 'zh' }), 'en');
  assert.equal(detectLang(undefined, { SWEEPWISE_LANG: 'zh_CN' }), 'zh');
  assert.equal(detectLang(undefined, { LANG: 'zh_CN.UTF-8' }), 'zh');
  assert.equal(detectLang(undefined, { LANG: 'en_US.UTF-8' }), 'en');
  assert.equal(detectLang(undefined, { LC_ALL: 'de_DE.UTF-8', LANG: 'zh_CN.UTF-8' }), 'en');
});

test('去重：被别的发现包含的路径不重复计算', () => {
  const outer = F(1, 'review', 'trash', ['/a/.tmp']);
  const inner = F(2, 'safe', 'trash', ['/a/.tmp/x/node_modules']);
  const other = F(3, 'safe', 'trash', ['/a/.tmpfoo']);
  assert.deepEqual(dedupe([outer, inner, other]).map((f) => f.id), [1, 3]);
});

test('大小和宽度', () => {
  assert.equal(parseSize('300M'), 300e6);
  assert.equal(parseSize('1.5g'), 1.5e9);
  assert.equal(formatBytes(58967178123), '59.0 GB');
  assert.equal(strWidth('中文ab'), 6);
});

test('折行：优先在 · 处断开，长 URL 完整保留，中文按字断开', () => {
  assert.deepEqual(wrap('aaa · bbb · ccc', 9, ''), ['aaa · bbb', 'ccc']);
  const url = 'chrome://settings/content/siteDetails?site=https%3A%2F%2Fdev.example.com';
  const lines = wrap(`Open ${url} in Chrome and click "Delete data"`, 30, '  ');
  assert.ok(lines.some((l) => l.trim() === url), '长 URL 单独一行且不截断');
  assert.ok(lines.every((l) => !l.includes('…')));
  assert.deepEqual(wrap('一二三四五六七八', 10, ''), ['一二三四五', '六七八']);
});
