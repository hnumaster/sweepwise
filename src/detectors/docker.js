// Docker 构建缓存和没有容器在用的镜像。只有 Docker 在运行时才能判断。
import { run, which, home, exists, duBytes } from '../util.js';
import { tr } from '../i18n.js';
import { finding } from '../model.js';

export const id = 'docker';
export const label = () => 'Docker';

/** docker 的大小格式："7.739GB (60%)" -> 字节 */
export function parseDockerSize(s) {
  const m = String(s).match(/([\d.]+)\s*([kKMGT]?B)/);
  if (!m) return 0;
  const mult = { B: 1, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }[m[2]] ?? 1;
  return parseFloat(m[1]) * mult;
}

export async function detect(ctx) {
  if (!(await which('docker'))) return [];
  // 扫描时磁盘很忙，docker 响应会变慢，超时给宽一点
  const r = await run('docker', ['system', 'df', '--format', '{{json .}}'], { timeout: 60_000 });
  if (!r.ok) {
    const raw = home('Library', 'Containers', 'com.docker.docker', 'Data', 'vms', '0', 'data', 'Docker.raw');
    if (await exists(raw)) {
      return [
        finding({
          category: id,
          title: tr('Docker 磁盘镜像', 'Docker disk image'),
          bytes: await duBytes(raw),
          risk: 'review',
          details: [tr('Docker 没有运行（或没响应），无法判断里面有多少能清理', "Docker isn't running (or didn't respond), so reclaimable space is unknown")],
          paths: [raw],
          action: { type: 'manual', hint: tr('启动 Docker Desktop 后重新运行 sweepwise', 'Start Docker Desktop and run sweepwise again') },
        }),
      ];
    }
    return [];
  }
  const rows = r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const out = [];
  for (const row of rows) {
    const bytes = parseDockerSize(row.Reclaimable);
    if (bytes < ctx.cacheMin) continue;
    if (row.Type === 'Build Cache') {
      out.push(
        finding({
          category: id,
          title: tr('Docker 构建缓存', 'Docker build cache'),
          bytes,
          risk: 'safe',
          details: [tr(`共 ${row.TotalCount} 条，没有在用的`, `${row.TotalCount} entries, none in use`), tr('下次构建会慢一些', 'The next build will be slower')],
          action: { type: 'command', argv: ['docker', 'builder', 'prune', '-af'] },
        }),
      );
    } else if (row.Type === 'Images') {
      out.push(
        finding({
          category: id,
          title: tr('没有容器在用的 Docker 镜像', 'Docker images not used by any container'),
          bytes,
          risk: 'review',
          details: [
            tr(`共 ${row.TotalCount} 个镜像，${row.Active} 个在用`, `${row.TotalCount} images, ${row.Active} in use`),
            tr('需要时重新 pull 或 build', 'Pull or build again when needed'),
          ],
          action: { type: 'command', argv: ['docker', 'image', 'prune', '-af'] },
        }),
      );
    }
  }
  return out;
}
