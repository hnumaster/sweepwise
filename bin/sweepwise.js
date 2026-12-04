#!/usr/bin/env node
import { main } from '../src/cli.js';

// 只设置退出码、不调用 process.exit()：输出接到管道时（比如 sweepwise scan --json | jq），
// 立即退出会让还没写完的 stdout 被截断。
main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code ?? 0;
  },
  (err) => {
    console.error(err?.stack || String(err));
    process.exitCode = 1;
  },
);
