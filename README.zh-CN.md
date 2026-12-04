# sweepwise

**Mac 开发者磁盘体检。** 找出那些普通清理软件看不见、或者不敢判断的大块空间，并告诉你每一项**能不能删、为什么**。

[English](README.md)

普通清理软件擅长清系统缓存和日志。可开发机上真正的大头，往往要结合上下文判断才敢动：

| 普通清理软件 | sweepwise |
|---|---|
| 看到一个 50 GB 的 `.log` 文件 | 看它**几天没写入**、**有没有进程还开着它**，并显示**最后一行写了什么** |
| 看到 AI 编程工具留下的 worktree 目录 | 读 git：**有没有未提交改动、是否已合并、是否已推送、最近还在不在用** |
| 只能看到 Chrome 的缓存 | 把 IndexedDB、旧版文件系统存储逐个**对应回网站**，还能找出设置页里看不到的那部分 |
| 按应用名猜残留 | 用 bundle id 和 Spotlight 确认**应用确实已卸载**，还能认出"新版换了 ID 的同一个应用" |
| 删掉所有 node_modules | 只挑**几个月没动、而且有 lock 文件**的项目 |

## 用法

```bash
npx sweepwise            # 扫描 → 报告 → 问你要清理哪些编号
npx sweepwise scan       # 只出报告，不删除任何东西
npx sweepwise clean 4 5 6
npx sweepwise clean safe # 所有绿色项
npx sweepwise scan --json  # 给脚本或 AI agent 用
```

报告里每一项都有编号、大小、风险颜色和判断理由：

```
AI 编程工具 / Git worktree  7 项 · 68.3 GB
  [4] ●   6.9 GB  myapp · claude/stickman-skill  Claude Code
                  没有未提交改动 · 已合并到 dev · 最后活动 19 天前
  [1] ●  26.4 GB  myapp · claude/cinematic-engine  Claude Code
                  17 处未提交改动，删除后会丢失 · 未合并，45 个提交没推送（分支会保留） · 刚刚还在用

失控日志、崩溃转储、安装包
  [8] ●  59.0 GB  ~/work/myapp/.tmp/worker.log  日志
                  56 天没写入 · 没有进程开着它
                  最后一行：[worker] queue error BullMQ could not load the optional 'ioredis' package…
```

- 🟢 **可放心清理**：缓存、可重新生成的构建产物、已合并且没有改动的 worktree、停止写入的日志
- 🟡 **看一眼再删**：需要重新下载或安装、可能还有用的数据
- 🔴 **谨慎**：会丢失未提交的改动或个人数据

常用选项：`--root <目录>`（可重复）、`--min-size 300M`、`--stale-days 90`、`--only worktree,bigfile`、`--delete`（不进废纸篓）、`-y`、`--lang zh|en`。

界面语言跟随系统（依次看 `--lang`、`SWEEPWISE_LANG`、`LANG`、macOS 语言设置）。

## 能找出的东西

| 类别 | 判断依据 | 清理方式 |
|---|---|---|
| AI 编程工具 / git worktree（Claude Code、Cursor、Codex…） | 未提交改动、合并状态、推送状态、reflog 和改动文件的时间 | `git worktree remove`（分支保留） |
| 仓库里被 git 忽略的大目录（`.tmp`、`build`、`.next`、`.venv`…） | `git ls-files --ignored`，并列出最大的子目录 | 废纸篓 |
| 失控日志、内存转储、旧安装包 | 是否被进程打开（`lsof`）、多久没写入 | 废纸篓；正在写的日志只给出提示 |
| 浏览器网站数据（Chrome / Edge / Brave / Arc） | 解析 Chrome 的 Origins 和 QuotaManager，得到网站和最后访问时间 | 只给出设置页链接，不直接动浏览器文件 |
| 已卸载应用的残留 | 已安装应用 + Spotlight 都找不到这个 bundle id；识别旧版本 | 废纸篓 |
| 长期没动的 node_modules | 按仓库分组，看 git 活动和 lock 文件 | 废纸篓 |
| Xcode：DerivedData、DeviceSupport、失效或很久没用的模拟器、没人用的运行时 | `simctl` 的 JSON 输出 | 废纸篓 / `xcrun simctl` |
| Docker：构建缓存、没在用的镜像 | `docker system df` | `docker builder/image prune` |
| 开发缓存：npm、pnpm、yarn、pip、uv、conda、Homebrew、Gradle、Hugging Face… | 已知路径 | 工具自带的清理命令 / 废纸篓 |

## 安全设计

1. **扫描是只读的，也不联网**：git 命令都带 `--no-optional-locks`，连 index 都不会刷新；不会向任何地方发送数据。
2. **清理前逐项重新确认**：worktree 是否又有了新改动、日志是否被进程打开、应用是否又装回来了，有变化就跳过。
3. **默认移到废纸篓**（macOS 15+ 用系统自带的 `trash`，可以"放回原处"）。能用工具自带命令清理的，就不直接删文件。
4. **红色项不会被批量选中**：`clean safe` 只清理绿色项。
5. **不碰用户内容**：视频、素材之类的大文件不会列出来。

## 一台真实开发机上的结果

在一台 1 TB 的开发机上（已经用常规方法清理过一轮）：扫描用时约 50 秒，找到 70 项，其中 🟢 83 GB、🟡 133 GB、🔴 65 GB。第一轮手动清理时最大的几项，正好都是普通清理软件处理不了的：

- 一个停写了 2 个月、内容全是同一条 Redis 报错的日志：**55 GB**
- 某个网站在 Chrome 旧版文件系统里的存储（Chrome 设置页只显示 3 GB）：**53 GB**
- 卸载微信后留下的数据：**44 GB**
- AI 编程工具留下的 worktree、对话数据库和缓存：约 **100 GB**

## 开发

```bash
npm test                  # 单元测试 + 端到端测试（在临时造的假 $HOME 里跑）
node bin/sweepwise.js     # 本地运行
```

只依赖 Node 18+ 和 macOS 自带的命令（`du`、`find`、`git`、`lsof`、`mdfind`、`plutil`、`sqlite3`）。

## 路线图

- [ ] 输出 HTML 报告
- [ ] 菜单栏版：空间不足时提醒，一键体检
- [ ] Safari / Firefox 网站数据
- [ ] 作为 Claude Code / Cursor 的 skill 或 MCP 工具，让 agent 直接调用 `--json`
- [ ] Service Worker 缓存按网站拆分

## 许可证

MIT
