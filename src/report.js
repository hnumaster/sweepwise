import { c, formatBytes, padStart, strWidth, truncateWidth } from './util.js';
import { tr } from './i18n.js';
import { CATEGORIES, RISKS } from './model.js';

const dot = (risk) => c[RISKS[risk].color]('●');

/**
 * 折行：优先在「 · 」处断开；单条太长时按词（英文）或按字（中文）断开。
 * 比宽度还长的单词（比如设置页 URL）单独占一行、完整保留，方便复制。
 */
export function wrap(text, width, indent) {
  const lines = [];
  let line = '';
  const flush = () => {
    if (line.trim()) lines.push(line.trimEnd());
    line = '';
  };
  for (const part of text.split(' · ')) {
    const sep = line ? ' · ' : '';
    if (strWidth(line + sep + part) <= width) {
      line += sep + part;
      continue;
    }
    flush();
    if (strWidth(part) <= width) {
      line = part;
      continue;
    }
    for (const tok of part.match(/[⺀-￿]|[^\s⺀-￿]+|\s+/g) ?? []) {
      if (!line && !tok.trim()) continue;
      if (line && strWidth(line + tok) > width) {
        flush();
        if (!tok.trim()) continue;
      }
      line += tok;
    }
  }
  flush();
  return lines.map((l) => indent + l);
}

export function totals(findings) {
  const t = { safe: 0, review: 0, careful: 0 };
  for (const f of findings) if (!f.done) t[f.risk] += f.bytes;
  return t;
}

export function printReport(result, out = console.log) {
  const cols = Math.max(60, Math.min(process.stdout.columns || 100, 120));
  const { disk, findings } = result;
  const secs = Math.round(result.elapsedMs / 1000);
  out('');
  out(c.bold(tr('sweepwise · Mac 开发者磁盘体检', 'sweepwise · disk checkup for developer Macs')));
  out(
    c.gray(
      tr(
        `磁盘已用 ${formatBytes(disk.used)} / 共 ${formatBytes(disk.total)}，可用 ${formatBytes(disk.free)}  ·  扫描用时 ${secs} 秒`,
        `Disk: ${formatBytes(disk.used)} used of ${formatBytes(disk.total)}, ${formatBytes(disk.free)} free  ·  scanned in ${secs}s`,
      ),
    ),
  );

  if (!findings.length) {
    out('\n' + tr('没有发现值得清理的大项目。', 'Nothing big enough to be worth cleaning.'));
    return;
  }

  const indent = ' '.repeat(18);
  for (const cat of CATEGORIES) {
    const items = findings.filter((f) => f.category === cat.key);
    if (!items.length) continue;
    const sum = formatBytes(items.reduce((a, f) => a + f.bytes, 0));
    out('');
    out(c.bold(cat.title) + c.gray(tr(`  ${items.length} 项 · ${sum}`, `  ${items.length} item${items.length === 1 ? '' : 's'} · ${sum}`)));
    for (const f of items) {
      const idStr = padStart(`[${f.id}]`, 5);
      const size = padStart(formatBytes(f.bytes), 8);
      const tag = f.tag ? c.gray(`  ${f.tag}`) : '';
      const done = f.done ? c.gray(tr('  （已处理）', '  (done)')) : '';
      const title = truncateWidth(f.title, cols - 20 - strWidth(f.tag ?? '') - 2);
      out(`${c.gray(idStr)} ${dot(f.risk)} ${c.bold(size)}  ${title}${tag}${done}`);
      const detail = f.details.join(' · ');
      if (detail) for (const l of wrap(detail, cols - indent.length, indent)) out(c.gray(l));
      if (f.action?.type === 'manual') {
        for (const l of wrap(tr('需手动：', 'Manual: ') + f.action.hint, cols - indent.length, indent)) out(c.yellow(l));
      }
    }
  }

  const t = totals(findings);
  out('');
  out(
    `${tr('合计', 'Total')}  ${dot('safe')} ${RISKS.safe.label} ${c.bold(formatBytes(t.safe))}    ` +
      `${dot('review')} ${RISKS.review.label} ${c.bold(formatBytes(t.review))}    ` +
      `${dot('careful')} ${RISKS.careful.label} ${c.bold(formatBytes(t.careful))}`,
  );
  if (result.errors?.length) out(c.gray(tr('部分检查没完成：', 'Some checks did not finish: ') + result.errors.join(tr('；', '; '))));
}

export function printHowToClean(out = console.log) {
  out(
    c.gray(
      tr(
        '清理：sweepwise clean 1 3 5-8   ·   所有绿色项：sweepwise clean safe   ·   默认移到废纸篓，加 --delete 直接删除',
        'Clean: sweepwise clean 1 3 5-8   ·   all green items: sweepwise clean safe   ·   moves to Trash by default; --delete skips the Trash',
      ),
    ),
  );
}
