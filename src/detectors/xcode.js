// Xcode 构建缓存、设备支持文件、模拟器和模拟器运行时。
import { run, home, which, children, duMany, isRunning, ago, daysSince } from '../util.js';
import { tr, list } from '../i18n.js';
import { finding } from '../model.js';

export const id = 'xcode';
export const label = () => 'Xcode';

const X = (...p) => home('Library', 'Developer', ...p);
const s = (n) => (n === 1 ? '' : 's');

export async function detect(ctx) {
  if (!(await which('xcrun'))) return [];
  const out = [];
  const xcodeRunning = await isRunning('Xcode.app/Contents/MacOS/Xcode');

  const dd = await children(X('Xcode', 'DerivedData'));
  const ddBytes = await duMany(dd);
  if (ddBytes >= ctx.cacheMin) {
    out.push(
      finding({
        category: id,
        title: 'Xcode DerivedData',
        bytes: ddBytes,
        risk: xcodeRunning ? 'review' : 'safe',
        details: [
          tr('构建缓存，Xcode 会重新生成', 'Build cache — Xcode regenerates it'),
          xcodeRunning ? tr('Xcode 正在运行，建议先退出', 'Xcode is running — quit it first') : null,
        ],
        paths: dd,
        action: { type: 'trash', paths: dd },
      }),
    );
  }

  const ds = [];
  for (const os of ['iOS', 'macOS', 'watchOS', 'tvOS', 'visionOS']) ds.push(...(await children(X('Xcode', `${os} DeviceSupport`))));
  const dsBytes = await duMany(ds);
  if (dsBytes >= ctx.cacheMin) {
    out.push(
      finding({
        category: id,
        title: tr('真机调试支持文件（DeviceSupport）', 'Device support files (DeviceSupport)'),
        bytes: dsBytes,
        risk: 'safe',
        details: [
          tr(`${ds.length} 个系统版本`, `${ds.length} OS version${s(ds.length)}`),
          tr('下次连接真机时会重新生成', 'Regenerated the next time a device is connected'),
        ],
        paths: ds,
        action: { type: 'trash', paths: ds },
      }),
    );
  }

  ctx.tick(id, 0, 0, tr('模拟器', 'simulators'));
  const r = await run('xcrun', ['simctl', 'list', 'devices', '-j'], { timeout: 60_000 });
  const usedRuntimes = new Set();
  if (r.ok) {
    const devices = JSON.parse(r.stdout).devices || {};
    const unavailable = [];
    const stale = [];
    for (const [runtime, devs] of Object.entries(devices)) {
      for (const d of devs) {
        const size = (d.dataPathSize || 0) + (d.logPathSize || 0);
        if (d.isAvailable === false) {
          unavailable.push({ ...d, size });
          continue;
        }
        usedRuntimes.add(runtime);
        const last = d.lastBootedAt ? Date.parse(d.lastBootedAt) : null;
        if ((last === null || daysSince(last) >= ctx.staleDays) && size >= 200e6) stale.push({ ...d, size, last });
      }
    }
    const ub = unavailable.reduce((a, d) => a + d.size, 0);
    if (unavailable.length && ub >= ctx.cacheMin) {
      const n = unavailable.length;
      out.push(
        finding({
          category: id,
          title: tr(`失效的模拟器 ${n} 个`, `${n} unavailable simulator${s(n)}`),
          bytes: ub,
          risk: 'safe',
          details: [tr('对应的 iOS 运行时已经没有了，这些模拟器已经开不起来', "Their runtime is gone — these simulators can't boot anymore")],
          paths: unavailable.map((d) => d.dataPath).filter(Boolean),
          action: { type: 'command', argv: ['xcrun', 'simctl', 'delete', 'unavailable'] },
        }),
      );
    }
    const sb = stale.reduce((a, d) => a + d.size, 0);
    if (stale.length && sb >= ctx.cacheMin) {
      const n = stale.length;
      const names = list(stale.slice(0, 4).map((d) => d.name)) + (n > 4 ? ' …' : '');
      out.push(
        finding({
          category: id,
          title: tr(`长期没启动的模拟器 ${n} 个`, `${n} simulator${s(n)} not booted in a long time`),
          bytes: sb,
          risk: 'review',
          details: [
            tr(`${ctx.staleDays} 天以上没启动：${names}`, `Not booted for ${ctx.staleDays}+ days: ${names}`),
            tr('里面装的测试 App 和数据会一起删', 'Installed test apps and their data go with them'),
          ],
          paths: stale.map((d) => d.dataPath).filter(Boolean),
          action: { type: 'command', argv: ['xcrun', 'simctl', 'delete', ...stale.map((d) => d.udid)] },
        }),
      );
    }
  }

  // 没有任何模拟器在用的 iOS 运行时（单个 7~9 GB）
  const rr = await run('xcrun', ['simctl', 'runtime', 'list', '-j'], { timeout: 60_000 });
  if (rr.ok) {
    for (const rt of Object.values(JSON.parse(rr.stdout || '{}'))) {
      if (!rt.deletable || usedRuntimes.has(rt.runtimeIdentifier)) continue;
      if ((rt.sizeBytes || 0) < ctx.cacheMin) continue;
      const name = rt.runtimeIdentifier.split('.').pop();
      out.push(
        finding({
          category: id,
          title: tr(`模拟器运行时 ${name}（${rt.build}）`, `Simulator runtime ${name} (${rt.build})`),
          bytes: rt.sizeBytes,
          risk: 'review',
          details: [
            tr('没有模拟器在用它', 'No simulator uses it'),
            rt.lastUsedAt ? tr(`最后使用 ${ago(Date.parse(rt.lastUsedAt))}`, `Last used ${ago(Date.parse(rt.lastUsedAt))}`) : null,
            tr('需要时可在 Xcode 设置里重新下载', 'Re-download it from Xcode settings when needed'),
          ],
          paths: [rt.path].filter(Boolean),
          action: { type: 'command', argv: ['xcrun', 'simctl', 'runtime', 'delete', rt.identifier] },
        }),
      );
    }
  }
  return out;
}
