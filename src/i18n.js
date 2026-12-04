// 中英双语。每处文字都写成 tr('中文', 'English')，启动时按用户语言选一种。
import { execFileSync } from 'node:child_process';

let lang = 'en';

export const tr = (zh, en) => (lang === 'zh' ? zh : en);
export const getLang = () => lang;
export function setLang(l) {
  lang = l === 'zh' ? 'zh' : 'en';
}

const pick = (s) => (/^zh/i.test(s) ? 'zh' : 'en');

/** 优先级：--lang > SWEEPWISE_LANG > LC_ALL / LC_MESSAGES / LANG > macOS 系统语言 > 英文 */
export function detectLang(flag, env = process.env) {
  if (flag) return pick(flag);
  if (env.SWEEPWISE_LANG) return pick(env.SWEEPWISE_LANG);
  const loc = env.LC_ALL || env.LC_MESSAGES || env.LANG;
  if (loc && loc !== 'C' && loc !== 'POSIX') return pick(loc);
  try {
    const out = execFileSync('defaults', ['read', '-g', 'AppleLanguages'], { encoding: 'utf8', timeout: 2000 });
    const m = out.match(/\(\s*"?([\w-]+)"?/);
    if (m) return pick(m[1]);
  } catch {}
  return 'en';
}

/** 1 day / 2 days */
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** 中文用顿号，英文用逗号 */
export const list = (items) => items.join(tr('、', ', '));
