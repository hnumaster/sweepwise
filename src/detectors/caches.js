// 开发工具缓存。能用工具自带命令清理的就用命令（比如 npm cache clean），否则移到废纸篓。
import path from 'node:path';
import { run, home, which, exists, children, duMany, isRunning } from '../util.js';
import { tr } from '../i18n.js';
import { finding } from '../model.js';

export const id = 'cache';
export const label = () => tr('开发缓存', 'dev caches');

/** 结尾是 /* 的路径表示「这个目录下的所有内容」（保留目录本身）。 */
async function expand(paths) {
  const out = [];
  for (const p of paths) {
    if (p.endsWith('/*')) out.push(...(await children(p.slice(0, -2))));
    else if (await exists(p)) out.push(p);
  }
  return out;
}

const L = (...p) => home('Library', ...p);

async function definitions() {
  const redownload = tr('下次构建会重新下载依赖', 'Dependencies re-download on the next build');
  const models = tr('模型文件，重新下载可能很慢', 'Model files — re-downloading can be slow');
  const appCaches = (app) => ['Cache', 'CachedData', 'CachedExtensionVSIXs', 'GPUCache', 'Code Cache'].map((n) => L('Application Support', app, n));

  const defs = [
    { title: tr('npm 缓存', 'npm cache'), paths: [home('.npm', '_cacache')], risk: 'safe', cmd: ['npm', 'cache', 'clean', '--force'] },
    { title: tr('Yarn 缓存', 'Yarn cache'), paths: [L('Caches', 'Yarn'), home('.yarn', 'berry', 'cache')], risk: 'safe' },
    { title: tr('Bun 缓存', 'Bun cache'), paths: [home('.bun', 'install', 'cache')], risk: 'safe' },
    { title: tr('pip 缓存', 'pip cache'), paths: [L('Caches', 'pip')], risk: 'safe' },
    { title: tr('uv 缓存', 'uv cache'), paths: [home('.cache', 'uv')], risk: 'safe', cmd: ['uv', 'cache', 'clean'] },
    { title: tr('CocoaPods 缓存', 'CocoaPods cache'), paths: [L('Caches', 'CocoaPods')], risk: 'safe' },
    {
      title: tr('JetBrains IDE 缓存', 'JetBrains IDE caches'),
      paths: [L('Caches', 'JetBrains') + '/*'],
      risk: 'safe',
      proc: 'JetBrains|WebStorm|IntelliJ|PyCharm|PhpStorm|GoLand|CLion|RustRover|Android Studio',
    },
    {
      title: tr('Electron / node-gyp / TypeScript 缓存', 'Electron / node-gyp / TypeScript caches'),
      paths: [L('Caches', 'electron'), L('Caches', 'electron-builder'), L('Caches', 'node-gyp'), L('Caches', 'typescript')],
      risk: 'safe',
    },
    { title: tr('Cursor 缓存', 'Cursor caches'), paths: appCaches('Cursor'), risk: 'safe', proc: 'Cursor.app' },
    { title: tr('VS Code 缓存', 'VS Code caches'), paths: appCaches('Code'), risk: 'safe', proc: 'Visual Studio Code.app' },
    {
      title: tr('Playwright / Puppeteer 浏览器内核', 'Playwright / Puppeteer browsers'),
      paths: [L('Caches', 'ms-playwright'), L('Caches', 'ms-playwright-go'), home('.cache', 'puppeteer')],
      risk: 'review',
      note: tr('跑测试时会重新下载', 'Re-downloaded the next time tests run'),
    },
    { title: tr('Gradle 缓存', 'Gradle cache'), paths: [home('.gradle', 'caches')], risk: 'review', note: redownload },
    { title: tr('Maven 本地仓库', 'Maven local repository'), paths: [home('.m2', 'repository')], risk: 'review', note: redownload },
    { title: tr('Cargo 下载缓存', 'Cargo registry cache'), paths: [home('.cargo', 'registry')], risk: 'review', note: redownload },
    { title: tr('Hugging Face 模型', 'Hugging Face models'), paths: [home('.cache', 'huggingface')], risk: 'review', note: models },
    { title: tr('PyTorch Hub 模型', 'PyTorch Hub models'), paths: [home('.cache', 'torch')], risk: 'review', note: models },
  ];

  // pnpm：用 pnpm 自己的 prune，只删没有项目在用的包
  const pnpmNote = tr('只删没有项目在用的包，实际释放会比这里少', 'Only removes packages no project uses — actual savings will be smaller');
  if (await which('pnpm')) {
    const r = await run('pnpm', ['store', 'path'], { timeout: 15_000 });
    const store = r.ok ? r.stdout.trim() : null;
    // store path 指向 v3/v10 子目录，取它的上级以便覆盖旧版本 store
    if (store) defs.push({ title: 'pnpm store', paths: [path.dirname(store)], risk: 'safe', cmd: ['pnpm', 'store', 'prune'], note: pnpmNote });
  } else {
    defs.push({ title: 'pnpm store', paths: [home('.pnpm-store'), L('pnpm', 'store')], risk: 'safe' });
  }

  // conda：删除没有环境在用的包和安装包
  for (const base of ['opt/miniconda3', 'miniconda3', 'anaconda3', 'opt/anaconda3', 'miniforge3', 'mambaforge'].map((b) => home(b))) {
    const condaBin = path.join(base, 'bin', 'conda');
    if ((await exists(path.join(base, 'pkgs'))) && (await exists(condaBin))) {
      defs.push({
        title: tr(`conda 包缓存（${path.basename(base)}）`, `conda package cache (${path.basename(base)})`),
        paths: [path.join(base, 'pkgs')],
        risk: 'safe',
        cmd: [condaBin, 'clean', '-a', '-y'],
        note: tr('只删没有环境在用的包，实际释放会比这里少', 'Only removes packages no environment uses — actual savings will be smaller'),
      });
    }
  }

  if (await which('brew')) {
    const r = await run('brew', ['--cache'], { timeout: 15_000 });
    if (r.ok) defs.push({ title: tr('Homebrew 下载缓存', 'Homebrew download cache'), paths: [r.stdout.trim()], risk: 'safe', cmd: ['brew', 'cleanup', '--prune=all'] });
  }

  if (await which('go')) {
    const r = await run('go', ['env', 'GOMODCACHE'], { timeout: 15_000 });
    if (r.ok && r.stdout.trim()) {
      defs.push({ title: tr('Go 模块缓存', 'Go module cache'), paths: [r.stdout.trim()], risk: 'review', cmd: ['go', 'clean', '-modcache'], note: redownload });
    }
  }
  return defs;
}

export async function detect(ctx) {
  const out = [];
  const defs = await definitions();
  let i = 0;
  for (const d of defs) {
    ctx.tick(id, ++i, defs.length, d.title);
    const paths = await expand(d.paths);
    if (!paths.length) continue;
    const bytes = await duMany(paths);
    if (bytes < ctx.cacheMin) continue;

    let risk = d.risk;
    const details = [];
    if (d.note) details.push(d.note);
    if (d.proc && (await isRunning(d.proc))) {
      risk = 'review';
      details.push(tr('相关应用正在运行，建议先退出', 'The app is running — quit it first'));
    }
    let action = { type: 'trash', paths };
    if (d.cmd && ((await which(d.cmd[0])) || d.cmd[0].startsWith('/'))) {
      action = { type: 'command', argv: d.cmd };
      const shown = [path.basename(d.cmd[0]), ...d.cmd.slice(1, 3)].join(' ');
      details.push(tr(`用 ${shown} 清理`, `Cleaned with ${shown}`));
    } else if (!d.note) {
      details.push(tr('删掉后会自动重建', 'Rebuilt automatically when needed'));
    }
    out.push(finding({ category: id, title: d.title, bytes, risk, details, paths, action }));
  }

  // Cursor 的对话数据库很大时提醒一下（不能直接删）
  const vscdb = L('Application Support', 'Cursor', 'User', 'globalStorage', 'state.vscdb');
  const vbytes = (await exists(vscdb)) ? await duMany([vscdb]) : 0;
  if (vbytes >= 2e9) {
    out.push(
      finding({
        category: id,
        title: tr('Cursor 对话记录数据库', 'Cursor chat history database'),
        bytes: vbytes,
        risk: 'careful',
        details: [
          tr('存着 Cursor 的聊天和设置，不能直接删', "Holds Cursor's chats and settings — don't delete it directly"),
          tr('在 Cursor 里删掉不要的旧对话才会变小', 'It only shrinks when you delete old chats inside Cursor'),
        ],
        paths: [vscdb],
        action: {
          type: 'manual',
          hint: tr('在 Cursor 里删除旧的 Agent / Chat 对话；不要直接删除 state.vscdb', 'Delete old Agent / Chat conversations in Cursor; never delete state.vscdb directly'),
        },
      }),
    );
  }
  return out;
}
