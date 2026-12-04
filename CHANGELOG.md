# Changelog

## 0.1.0 — first public release

- Scan for AI agent / git worktrees, large git-ignored directories, runaway logs and dumps, browser website data, uninstalled-app leftovers, idle `node_modules`, Xcode data, Docker and developer caches
- Every item gets a risk level (safe / take a look / careful) and the reasons behind it
- `clean` re-checks each item before acting, moves files to the Trash by default and uses each tool's own clean command where one exists
- `--json` output for scripts and AI agents
- English and Chinese interface, following the system language
