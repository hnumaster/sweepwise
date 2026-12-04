# sweepwise

**A disk checkup for developer Macs.** It finds the big chunks of space that generic cleaners can't see or won't judge — and for every item it tells you **whether it's safe to delete, and why**.

[中文说明](README.zh-CN.md)

```bash
npx sweepwise
```

Generic cleaners are good at system caches. On a developer machine, though, the biggest wins usually need context before anyone dares to touch them:

| A generic cleaner… | sweepwise… |
|---|---|
| sees a 50 GB `.log` file | checks **how long since it was written**, **whether a process still has it open**, and shows **its last line** |
| sees a directory an AI coding agent left behind | asks git: **uncommitted changes? merged? pushed? still in use?** |
| clears Chrome's cache | maps IndexedDB and legacy FileSystem storage **back to each website**, including the part Chrome's settings page doesn't show |
| guesses leftovers by app name | confirms via bundle id and Spotlight that **the app is really gone**, and recognizes **"same app, new bundle id"** |
| deletes every `node_modules` | only picks projects **idle for months that have a lockfile** |

## What a report looks like

```
AI coding agents / git worktrees  7 items · 68.3 GB
  [1] ●  26.4 GB  myapp · claude/cinematic-engine  Claude Code
                  17 uncommitted changes — would be lost · Not merged; 45 unpushed commits (the branch is kept)
                  Active just now — may still be in use
  [4] ●   6.9 GB  myapp · claude/stickman-skill  Claude Code
                  No uncommitted changes · Merged into dev · Last active 19 days ago

Runaway logs, crash dumps, installers  2 items · 59.3 GB
  [8] ●  59.0 GB  ~/work/myapp/.tmp/worker.log  log
                  Not written for 56 days · Not open by any process
                  Last line: [worker] queue error BullMQ could not load the optional 'ioredis' package…

Website data stored in browsers  12 items · 31.6 GB
 [26] ●   7.8 GB  http://localhost:3000  Chrome
                  IndexedDB 7.8 GB · Last visited 18 days ago · Local dev site
                  Manual: Open chrome://settings/content/siteDetails?site=http%3A%2F%2Flocalhost%3A3000 in Chrome…

Total  ● Safe to clean 83.0 GB    ● Take a look first 133 GB    ● Careful 65.0 GB
```

- 🟢 **Safe to clean** — caches, rebuildable output, merged worktrees with no changes, logs nobody writes to anymore
- 🟡 **Take a look first** — needs a re-download or reinstall, or might still be useful
- 🔴 **Careful** — uncommitted work or personal data would be lost

## Usage

```bash
sweepwise                  # scan → report → ask which item numbers to clean
sweepwise scan             # report only, never deletes anything
sweepwise clean 4 5 6      # clean items from the last scan
sweepwise clean 3-8
sweepwise clean safe       # every green item
sweepwise scan --json      # for scripts and AI agents
```

Options: `--root <dir>` (repeatable), `--min-size 300M`, `--stale-days 90`, `--only worktree,bigfile`, `--delete` (skip the Trash), `-y`, `--lang en|zh`, `--no-color`.

The language follows your system (`--lang`, `SWEEPWISE_LANG`, `LANG`, then the macOS language list).

## What it finds

| Kind | How it decides | How it cleans |
|---|---|---|
| AI agent / git worktrees (Claude Code, Cursor, Codex, …) | uncommitted changes, merge and push state, reflog and changed-file times | `git worktree remove` (the branch is kept) |
| Large git-ignored directories (`.tmp`, `build`, `.next`, `.venv`, …) | `git ls-files --ignored`, with the largest sub-directories listed | Trash |
| Runaway logs, heap/crash dumps, old installers | open by a process (`lsof`)? how long since the last write? | Trash; logs still being written only get instructions |
| Website data in Chrome / Edge / Brave / Arc | reads Chrome's Origins and QuotaManager databases for site and last visit | exact settings page link — browser files are never touched |
| Leftovers from uninstalled apps | bundle id not found among installed apps or in Spotlight; spots old versions | Trash |
| `node_modules` in idle projects | grouped per repo, judged by git activity and lockfiles | Trash |
| Xcode: DerivedData, DeviceSupport, unavailable or long-unused simulators, unused runtimes | `simctl` JSON | Trash / `xcrun simctl` |
| Docker build cache and unused images | `docker system df` | `docker builder/image prune` |
| Dev caches: npm, pnpm, Yarn, pip, uv, conda, Homebrew, Gradle, Hugging Face, … | known locations | the tool's own clean command, or Trash |

## Safety

1. **Scanning is read-only and offline.** git runs with `--no-optional-locks`, so it doesn't even refresh the index. Nothing is sent anywhere.
2. **Every item is re-checked right before cleaning.** A worktree with new changes, a log a process just opened, an app that's back — all skipped.
3. **The Trash by default** (macOS 15+ uses the built-in `trash`, so "Put Back" works). Where a tool has its own clean command, that's used instead of deleting files.
4. **Red items are never picked in bulk.** `clean safe` only takes green ones.
5. **Your content is off-limits.** Videos, assets and other large personal files are never listed.

## Real-world numbers

On one 1 TB developer Mac that had already been cleaned up once by hand: a ~50-second scan, 70 items — 🟢 83 GB, 🟡 133 GB, 🔴 65 GB. The biggest wins from the manual round were exactly the kind generic cleaners miss:

- a log full of the same Redis error, untouched for two months: **55 GB**
- one website's legacy FileSystem storage in Chrome (Chrome's settings page showed 3 GB): **53 GB**
- data left behind by an uninstalled chat app: **44 GB**
- worktrees, chat databases and caches left by AI coding tools: **~100 GB**

## Requirements

macOS and Node.js 18+. No dependencies: it only uses commands that ship with macOS (`du`, `find`, `git`, `lsof`, `mdfind`, `plutil`, `sqlite3`).

## Development

```bash
npm test                    # unit + end-to-end tests (node:test, runs against a throwaway fake $HOME)
node bin/sweepwise.js       # run locally
```

## Roadmap

- [ ] HTML report
- [ ] Menu bar app: warn when space runs low, one-click checkup
- [ ] Safari / Firefox website data
- [ ] Claude Code / Cursor skill or MCP server on top of `--json`
- [ ] Split Service Worker caches per site

## License

MIT
