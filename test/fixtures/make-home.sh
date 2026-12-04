#!/bin/bash
# 造一个假的 HOME，用来测试 sweepwise 的扫描和清理（不碰真实文件）
set -e
FX="$1"
rm -rf "$FX"; mkdir -p "$FX/home" "$FX/trash"
H="$FX/home"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
OLD="2025-01-01T00:00:00"
blob() { mkdir -p "$(dirname "$1")"; head -c "$2" /dev/urandom > "$1"; }

# 仓库 + 三个 worktree
R="$H/Documents/proj"; mkdir -p "$R"; cd "$R"
git init -q -b main
printf ".tmp/\ndist/\n.claude/\nnode_modules/\n" > .gitignore
echo hi > a.txt; git add -A
GIT_AUTHOR_DATE=$OLD GIT_COMMITTER_DATE=$OLD git commit -qm init
git worktree add -q .claude/worktrees/merged -b claude/merged      # 已合并、干净 -> 绿
git worktree add -q .claude/worktrees/dirty -b claude/dirty        # 有改动 -> 红
echo change >> .claude/worktrees/dirty/a.txt
git worktree add -q .claude/worktrees/unmerged -b claude/unmerged  # 未合并、干净 -> 黄
(cd .claude/worktrees/unmerged && echo x > b.txt && git add b.txt && GIT_AUTHOR_DATE=$OLD GIT_COMMITTER_DATE=$OLD git commit -qm wip)
for w in merged dirty unmerged; do blob .claude/worktrees/$w/node_modules/big.bin 300000; done
touch -d $OLD .git/worktrees/*/HEAD .git/worktrees/*/logs/HEAD .claude/worktrees/dirty/a.txt

# 被忽略的大目录
blob "$R/dist/bundle.js" 200000
blob "$R/.tmp/run1/out.bin" 200000

# 长期没动的项目 node_modules（有 lock 文件）
P="$H/Documents/oldproj"; mkdir -p "$P"; echo '{}' > "$P/package.json"; echo '' > "$P/package-lock.json"
blob "$P/node_modules/pkg/index.bin" 300000
touch -d $OLD "$P/package.json" "$P/package-lock.json" "$P"

# 停写的日志 + 内存转储
blob "$H/Documents/logs/worker.log" 300000; printf "\n[worker] queue error: redis not available\n" >> "$H/Documents/logs/worker.log"
touch -d $OLD "$H/Documents/logs/worker.log"
blob "$H/java_error_in_idea.hprof" 300000

# 已卸载应用的残留 + 开发缓存
blob "$H/Library/Containers/com.example.goneapp/Data/db.bin" 300000
blob "$H/Library/Caches/pip/http/x.bin" 300000
echo "fixture ready: $FX"
