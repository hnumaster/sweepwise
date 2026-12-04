import fs from 'node:fs';
import readline from 'node:readline/promises';
import { c, setColor, parseSize } from './util.js';
import { tr, setLang, detectLang } from './i18n.js';
import { scan, loadLast, DETECTORS } from './scan.js';
import { printReport, printHowToClean } from './report.js';
import { clean } from './clean.js';

export const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const HELP_ZH = () => `sweepwise —— Mac 开发者磁盘体检

用法
  sweepwise                  扫描、出报告，然后问你要清理哪些
  sweepwise scan             只扫描出报告（不会删除任何东西）
  sweepwise clean <编号…>     清理上次扫描里的指定项，例如 sweepwise clean 1 3 5-8
  sweepwise clean safe       清理上次扫描里所有绿色（可放心清理）的项

选项
  --root <目录>        要扫描的项目目录，可重复；默认 ~/Documents ~/Desktop ~/Downloads ~/code 等
  --min-size <大小>    只列出大于这个大小的项，默认 300M
  --stale-days <天数>  多少天没动算「长期没动」，默认 90
  --only <类别,…>      只扫描某几类：${DETECTORS.map((d) => d.id).join(',')}
  --json               输出 JSON（适合给脚本或 AI 工具读）
  -y, --yes            清理时不再确认
  --delete             直接删除，不放进废纸篓
  --lang <zh|en>       界面语言；默认跟随系统
  --no-color           不用颜色
  -v, --version        显示版本
  -h, --help           显示帮助

安全原则
  · 扫描不修改任何文件，也不联网
  · 清理前逐项重新确认（worktree 有没有新改动、日志有没有进程在写）
  · 默认移到废纸篓；能用工具自带命令清理的（npm、docker、git worktree…）就用工具命令
  · 浏览器网站数据只给出操作步骤，不直接删浏览器的文件
`;

const HELP_EN = () => `sweepwise — disk checkup for developer Macs

Usage
  sweepwise                  scan, show the report, then ask what to clean
  sweepwise scan             scan and report only (never deletes anything)
  sweepwise clean <ids…>     clean items from the last scan, e.g. sweepwise clean 1 3 5-8
  sweepwise clean safe       clean every green ("safe to clean") item from the last scan

Options
  --root <dir>         project directory to scan, repeatable; default ~/Documents ~/Desktop ~/Downloads ~/code …
  --min-size <size>    only list items larger than this, default 300M
  --stale-days <days>  how long untouched counts as idle, default 90
  --only <kind,…>      only scan some kinds: ${DETECTORS.map((d) => d.id).join(',')}
  --json               print JSON (for scripts and AI agents)
  -y, --yes            don't ask for confirmation when cleaning
  --delete             delete outright instead of moving to the Trash
  --lang <en|zh>       interface language; follows the system by default
  --no-color           disable colors
  -v, --version        print the version
  -h, --help           show this help

Safety
  · Scanning never modifies files and makes no network requests
  · Every item is re-checked right before cleaning (new changes in a worktree? a process still writing a log?)
  · Moves to the Trash by default; uses the tool's own command where there is one (npm, docker, git worktree…)
  · Browser website data is never deleted directly — you get the exact settings page to use instead
`;

export function parseArgs(argv) {
  const opts = { roots: [], minSize: 300e6, staleDays: 90, only: [], json: false, yes: false, delete: false, rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      if (i + 1 >= argv.length) throw new Error(tr(`${a} 后面需要一个值`, `${a} needs a value`));
      return argv[++i];
    };
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '-v' || a === '--version') opts.version = true;
    else if (a === '--root') opts.roots.push(val());
    else if (a === '--min-size') opts.minSize = parseSize(val());
    else if (a === '--stale-days') {
      opts.staleDays = Number(val());
      if (!Number.isFinite(opts.staleDays) || opts.staleDays < 0) throw new Error(tr('--stale-days 需要一个非负数', '--stale-days needs a non-negative number'));
    } else if (a === '--only') opts.only.push(...val().split(','));
    else if (a === '--lang') opts.lang = val();
    else if (a === '--json') opts.json = true;
    else if (a === '-y' || a === '--yes') opts.yes = true;
    else if (a === '--delete') opts.delete = true;
    else if (a === '--no-color') opts.noColor = true;
    else if (a.startsWith('-')) throw new Error(tr(`不认识的选项 ${a}`, `Unknown option ${a}`));
    else opts.rest.push(a);
  }
  const unknown = opts.only.filter((o) => !DETECTORS.some((d) => d.id === o));
  if (unknown.length) throw new Error(tr(`--only 里不认识的类别：${unknown.join(',')}`, `Unknown kind in --only: ${unknown.join(',')}`));
  return opts;
}

export async function main(argv) {
  // 语言要最先确定，参数错误提示也要用对语言
  const li = argv.indexOf('--lang');
  setLang(detectLang(li >= 0 ? argv[li + 1] : undefined));

  if (process.platform !== 'darwin') {
    console.error(tr('sweepwise 目前只支持 macOS。', 'sweepwise currently supports macOS only.'));
    return 1;
  }
  const usage = tr('运行 sweepwise --help 查看用法。', 'Run sweepwise --help for usage.');
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    console.error(`${e.message}\n${usage}`);
    return 2;
  }
  if (opts.noColor || opts.json) setColor(false);
  if (opts.version) {
    console.log(VERSION);
    return 0;
  }
  if (opts.help) {
    console.log(tr(HELP_ZH(), HELP_EN()));
    return 0;
  }

  const [cmd = 'interactive', ...args] = opts.rest;

  if (cmd === 'clean') {
    const last = await loadLast();
    if (!last) {
      console.error(tr('还没有扫描结果，先运行 sweepwise scan。', 'No scan results yet — run sweepwise scan first.'));
      return 1;
    }
    const ageH = Math.floor((Date.now() - Date.parse(last.createdAt)) / 3.6e6);
    if (ageH >= 24) {
      console.error(tr(`上次扫描是 ${ageH} 小时前，请先重新运行 sweepwise scan。`, `The last scan is ${ageH} hours old — run sweepwise scan again first.`));
      return 1;
    }
    if (!args.length) {
      console.error(tr('请指定要清理的编号，例如 sweepwise clean 1 3 5-8，或 sweepwise clean safe', 'Say what to clean, e.g. sweepwise clean 1 3 5-8 or sweepwise clean safe'));
      return 2;
    }
    await clean(last, args, opts);
    return 0;
  }

  if (cmd !== 'scan' && cmd !== 'interactive') {
    console.error(`${tr(`不认识的命令 ${cmd}`, `Unknown command ${cmd}`)}\n${usage}`);
    return 2;
  }

  const result = await scan(opts);
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  printReport(result);

  const canAsk = cmd === 'interactive' && process.stdin.isTTY && process.stdout.isTTY && result.findings.length;
  if (!canAsk) {
    console.log('');
    printHowToClean();
    return 0;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const q = tr(
    `\n输入要清理的编号（如 1 3 5-8；${c.green('safe')} = 全部绿色项），直接回车退出：`,
    `\nEnter item numbers to clean (e.g. 1 3 5-8; ${c.green('safe')} = all green items), or press Enter to quit: `,
  );
  const ans = (await rl.question(q)).trim();
  rl.close();
  if (!ans) {
    console.log(c.gray(tr('没有清理任何东西。之后也可以用 sweepwise clean <编号> 清理。', 'Nothing cleaned. You can still run sweepwise clean <ids> later.')));
    return 0;
  }
  await clean(result, [ans], opts);
  return 0;
}
