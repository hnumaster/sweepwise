// 失控的日志、崩溃/内存转储、下载后忘了删的安装包。
// 关键判断：日志是否还有进程在写、多久没写了、最后一行写的是什么。
import fs from 'node:fs/promises';
import path from 'node:path';
import { run, HOME, home, openBy, ago, daysSince, truncateWidth, pMap, tildify } from '../util.js';
import { tr } from '../i18n.js';
import { finding } from '../model.js';

export const id = 'bigfile';
export const label = () => tr('大文件', 'large files');

const LOG_RE = /\.(log|out|err)(\.\d+)?$|\.log\.(old|bak|\d+)$/i;
const DUMP_RE = /\.(hprof|heapsnapshot|dmp|mdmp|core)$|^core(\.\d+)?$/i;
const INSTALLER_RE = /\.(dmg|pkg|iso|xip)$/i;
const PRUNE = ['(', '-name', 'node_modules', '-o', '-name', '.git', '-o', '-name', '.Trash', '-o', '-name', 'Library', ')', '-prune', '-o'];

export async function detect(ctx) {
  const kb = Math.max(1, Math.floor(ctx.minSize / 1024));
  const files = new Set();
  for (const root of ctx.roots) {
    ctx.tick(id, 0, 0, root);
    const r = await run('find', [root, '-xdev', ...PRUNE, '-type', 'f', '-size', `+${kb}k`, '-print'], { timeout: 900_000 });
    for (const l of r.stdout.split('\n')) if (l) files.add(l);
  }
  const r = await run('find', [HOME, '-maxdepth', '1', '-type', 'f', '-size', `+${kb}k`]);
  for (const l of r.stdout.split('\n')) if (l) files.add(l);

  const results = await pMap([...files], classify, 6);
  return results.filter(Boolean);
}

async function classify(file) {
  const base = path.basename(file);
  const st = await fs.stat(file).catch(() => null);
  if (!st) return null;
  const bytes = st.blocks * 512; // 实际占用（稀疏文件不会被高估）
  const days = daysSince(st.mtimeMs);

  if (LOG_RE.test(base)) {
    const pids = await openBy(file);
    const tail = await lastLine(file);
    const details = [];
    let risk;
    let action = { type: 'trash', paths: [file] };
    const ps = pids.join(', ');
    if (pids.length) {
      risk = 'careful';
      details.push(
        tr(`进程 ${ps} 还开着这个文件`, `Still open by process ${ps}`),
        tr('先停掉它再删，否则空间不会释放', "Stop it first — the space isn't freed while it's open"),
      );
      action = {
        type: 'manual',
        hint: tr(`先停止进程 ${ps}（ps -p ${pids[0]} 查看是谁），再删除 ${file}`, `Stop process ${ps} (see which with ps -p ${pids[0]}), then delete ${file}`),
      };
    } else if (days < 1) {
      risk = 'review';
      details.push(tr('今天还有写入', 'Written to today'), tr('没有进程开着它', 'Not open by any process'));
    } else {
      risk = 'safe';
      details.push(tr(`${days} 天没写入`, `Not written for ${days} day${days === 1 ? '' : 's'}`), tr('没有进程开着它', 'Not open by any process'));
    }
    if (tail) details.push(tr('最后一行：', 'Last line: ') + truncateWidth(tail, 70));
    return finding({ category: id, title: tildify(file), tag: tr('日志', 'log'), bytes, risk, details, paths: [file], action, check: { kind: 'log', path: file } });
  }

  if (DUMP_RE.test(base)) {
    return finding({
      category: id,
      title: tildify(file),
      tag: tr('转储', 'dump'),
      bytes,
      risk: 'safe',
      details: [tr('崩溃或内存转储，问题查完就没用了', 'Crash or heap dump — useless once the issue is investigated'), tr(`生成于 ${ago(st.mtimeMs)}`, `Created ${ago(st.mtimeMs)}`)],
      paths: [file],
      action: { type: 'trash', paths: [file] },
    });
  }

  const inDownloads = [home('Downloads'), home('Desktop'), HOME].includes(path.dirname(file));
  if (INSTALLER_RE.test(base) && inDownloads && days >= 7) {
    return finding({
      category: id,
      title: tildify(file),
      tag: tr('安装包', 'installer'),
      bytes,
      risk: 'review',
      details: [tr('安装包，装完一般可以删', 'Installer — usually not needed after installing'), tr(`下载于 ${ago(st.mtimeMs)}`, `Downloaded ${ago(st.mtimeMs)}`)],
      paths: [file],
      action: { type: 'trash', paths: [file] },
    });
  }
  return null; // 其他大文件（视频、素材…）是用户自己的内容，不碰
}

async function lastLine(file) {
  let fh;
  try {
    fh = await fs.open(file, 'r');
    const { size } = await fh.stat();
    const len = Math.min(size, 2048);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    const lines = buf
      .toString('utf8')
      .replace(/\x1b\[[\d;]*m/g, '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    // 日志里可能混着二进制内容：只保留最后一段连续的可读文本
    const last = (lines.pop() ?? '').split(/[\u0000-\u0008\u000e-\u001f\u007f�]+/).pop().trim();
    return last.length >= 8 ? last : '';
  } catch {
    return '';
  } finally {
    await fh?.close();
  }
}
