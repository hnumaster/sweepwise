// 应用已经卸载，但数据还留在 ~/Library 里（比如卸载微信后留下的 44G 聊天数据）。
// 判断依据：常见安装位置的应用 + Spotlight 都找不到这个 bundle id。
import path from 'node:path';
import { run, home, readdirSafe, duBytes, pMap, statSafe, ago } from '../util.js';
import { tr } from '../i18n.js';
import { finding } from '../model.js';

export const id = 'leftover';
export const label = () => tr('卸载残留', 'leftovers');

const BUNDLE_RE = /^[A-Za-z0-9-]+(\.[A-Za-z0-9_-]+){2,}$/;
const isApple = (b) => /^com\.apple\./i.test(b);
const stripPrefix = (s) => s.replace(/^[A-Z0-9]{10}\./, '').replace(/^group\./, '');
const vendorOf = (b) => b.split('.').slice(0, 2).join('.').toLowerCase();

const GENERIC = new Set(['com', 'net', 'org', 'cn', 'io', 'co', 'app', 'mac', 'macos', 'osx', 'desktop', 'client', 'helper', 'agent', 'group']);

/** 已安装应用里有没有「像是同一个产品」的（比如旧版钉钉 com.dingtalk.mac vs 新版 com.alibaba.DingTalkMac）。 */
export function similarInstalled(bid, installedIds) {
  const tokens = bid
    .toLowerCase()
    .split('.')
    .slice(1)
    .filter((t) => t.length >= 4 && !GENERIC.has(t));
  return installedIds.find((a) => tokens.some((t) => a.toLowerCase().includes(t))) ?? null;
}

export async function detect(ctx) {
  const installedRaw = await installedBundleIds();
  const installed = installedRaw.map((s) => s.toLowerCase());
  const installedExact = (bid) => {
    const b = bid.toLowerCase();
    return installed.some((a) => a === b || b.startsWith(a + '.') || a.startsWith(b + '.'));
  };
  const vendorInstalled = (bid) => installed.some((a) => vendorOf(a) === vendorOf(bid));

  const cands = [];
  // 1) 每个应用自己的沙盒容器
  const cdir = home('Library', 'Containers');
  await pMap(
    await readdirSafe(cdir),
    async (n) => {
      const p = path.join(cdir, n);
      let bid = n;
      if (!BUNDLE_RE.test(bid)) {
        const r = await run('plutil', ['-extract', 'MCMMetadataIdentifier', 'raw', '-o', '-', path.join(p, '.com.apple.containermanagerd.metadata.plist')]);
        if (r.ok) bid = r.stdout.trim();
      }
      bid = stripPrefix(bid);
      if (!BUNDLE_RE.test(bid) || isApple(bid) || installedExact(bid)) return;
      cands.push({ p, bid, where: 'Containers', risk: vendorInstalled(bid) ? 'careful' : 'review' });
    },
    8,
  );
  // 2) 应用组共享容器（同一厂商还有应用在，就不动）
  const gdir = home('Library', 'Group Containers');
  for (const n of await readdirSafe(gdir)) {
    const bid = stripPrefix(n);
    if (!BUNDLE_RE.test(bid) || isApple(bid) || vendorInstalled(bid)) continue;
    cands.push({ p: path.join(gdir, n), bid, where: 'Group Containers', risk: 'careful', vendorOnly: true });
  }
  // 3) 以 bundle id 命名的 Application Support / Caches 目录
  for (const [sub, risk] of [['Application Support', 'review'], ['Caches', 'safe']]) {
    const d = home('Library', sub);
    for (const n of await readdirSafe(d)) {
      if (!BUNDLE_RE.test(n) || isApple(n) || installedExact(n)) continue;
      cands.push({ p: path.join(d, n), bid: n, where: sub, risk: vendorInstalled(n) ? 'careful' : risk });
    }
  }

  let done = 0;
  const sized = await pMap(
    cands,
    async (c) => {
      ctx.tick(id, ++done, cands.length);
      return { ...c, bytes: await duBytes(c.p) };
    },
    6,
  );

  const out = [];
  for (const c of sized) {
    if (c.bytes < ctx.minSize) continue;
    if (await spotlightHasApp(c.bid, c.vendorOnly)) continue;
    const st = await statSafe(c.p);
    let risk = c.risk;
    const details = [
      tr(`找不到 ${c.bid} 对应的应用，可能已卸载`, `No app found for ${c.bid} — probably uninstalled`),
      c.where === 'Caches'
        ? tr('只是缓存', 'Cache only')
        : tr('可能有聊天记录、文档等数据', 'May contain chat history, documents or other data'),
    ];
    const similar = similarInstalled(c.bid, installedRaw);
    if (similar && c.where !== 'Caches') {
      risk = 'careful';
      details.push(
        tr(
          `已安装的 ${similar} 可能是它的新版本，这里多半是旧版本留下的`,
          `The installed ${similar} looks like a newer version — this is probably left over from an old one`,
        ),
      );
    } else if (c.risk === 'careful') {
      details.push(
        c.where === 'Group Containers'
          ? tr('多个应用共享的数据', 'Data shared by several apps')
          : tr('同一厂商的其他应用还在，可能是它的组件', 'Another app from the same vendor is installed — this may belong to it'),
      );
    }
    if (st) details.push(tr(`${ago(st.mtimeMs)}有变动`, `Changed ${ago(st.mtimeMs)}`));
    out.push(
      finding({
        category: id,
        title: c.bid,
        tag: c.where,
        bytes: c.bytes,
        risk,
        details,
        paths: [c.p],
        action: { type: 'trash', paths: [c.p] },
        check: { kind: 'leftover', bid: c.bid, vendorOnly: !!c.vendorOnly },
      }),
    );
  }
  return out;
}

export async function spotlightHasApp(bid, vendorOnly = false) {
  const queries = vendorOnly
    ? [`kMDItemCFBundleIdentifier == "${vendorOf(bid)}.*"c`]
    : [bid, bid.split('.').length > 3 ? bid.split('.').slice(0, -1).join('.') : null]
        .filter(Boolean)
        .map((b) => `kMDItemCFBundleIdentifier == "${b}"c`);
  for (const q of queries) {
    const r = await run('mdfind', [q], { timeout: 20_000 });
    if (r.ok && r.stdout.trim()) return true;
  }
  return false;
}

async function installedBundleIds() {
  const top = ['/Applications', home('Applications')];
  const dirs = [...top, '/System/Applications', '/System/Applications/Utilities', '/System/Library/CoreServices'];
  const apps = [];
  for (const d of dirs) {
    for (const n of await readdirSafe(d)) {
      const p = path.join(d, n);
      if (n.endsWith('.app')) apps.push(p);
      else if (top.includes(d)) for (const m of await readdirSafe(p)) if (m.endsWith('.app')) apps.push(path.join(p, m));
    }
  }
  const ids = await pMap(
    apps,
    async (a) => {
      for (const plist of [path.join(a, 'Contents', 'Info.plist'), path.join(a, 'WrappedBundle', 'Info.plist')]) {
        const r = await run('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist]);
        if (r.ok) return r.stdout.trim();
      }
      return null;
    },
    16,
  );
  return ids.filter(Boolean);
}
