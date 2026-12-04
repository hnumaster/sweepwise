// 扫描结果的数据模型。每个发现（finding）都说明：是什么、多大、风险多高、为什么、怎么清理。
import { tr } from './i18n.js';

export const RISKS = {
  safe: { color: 'green', rank: 0, get label() { return tr('可放心清理', 'Safe to clean'); } },
  review: { color: 'yellow', rank: 1, get label() { return tr('看一眼再删', 'Take a look first'); } },
  careful: { color: 'red', rank: 2, get label() { return tr('谨慎', 'Careful'); } },
};

export const CATEGORIES = [
  { key: 'worktree', get title() { return tr('AI 编程工具 / Git worktree', 'AI coding agents / git worktrees'); } },
  { key: 'ignored', get title() { return tr('仓库里被 git 忽略的大目录', 'Large git-ignored directories in repos'); } },
  { key: 'bigfile', get title() { return tr('失控日志、崩溃转储、安装包', 'Runaway logs, crash dumps, installers'); } },
  { key: 'browser', get title() { return tr('浏览器里的网站数据', 'Website data stored in browsers'); } },
  { key: 'leftover', get title() { return tr('已卸载应用的残留数据', 'Leftovers from uninstalled apps'); } },
  { key: 'node_modules', get title() { return tr('长期没动的项目里的 node_modules', 'node_modules in long-idle projects'); } },
  { key: 'xcode', get title() { return tr('Xcode 和模拟器', 'Xcode & simulators'); } },
  { key: 'docker', get title() { return 'Docker'; } },
  { key: 'cache', get title() { return tr('开发工具缓存', 'Developer tool caches'); } },
];

/**
 * @typedef {{type:'trash', paths:string[]} | {type:'command', argv:string[]} | {type:'manual', hint:string}} Action
 * @typedef {{
 *   id?: number, key: string, category: string, title: string, tag?: string,
 *   bytes: number, risk: 'safe'|'review'|'careful', details: string[],
 *   paths: string[], action: Action, check?: object
 * }} Finding
 */

export function finding(f) {
  if (!RISKS[f.risk]) throw new Error(`unknown risk ${f.risk}`);
  return {
    key: f.key ?? `${f.category}:${(f.paths ?? [])[0] ?? f.title}`,
    category: f.category,
    title: f.title,
    tag: f.tag,
    bytes: Math.max(0, Math.round(f.bytes || 0)),
    risk: f.risk,
    details: (f.details ?? []).filter(Boolean),
    paths: f.paths ?? [],
    action: f.action,
    check: f.check,
  };
}

export function maxRisk(a, b) {
  return RISKS[a].rank >= RISKS[b].rank ? a : b;
}
