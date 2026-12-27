# agy-muse — 将 Meta Muse (`muse.ai`) 接入 Antigravity

[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-blue)](#安装指南)
[![Node](https://img.shields.io/badge/node-%3E%3D%2020-brightgreen)](#前置依赖)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-success)](#核心特性)

将你的 **Meta Muse（`muse.ai`）** 云主机智能体接入 **Google Antigravity**（原生支持 **macOS / Windows**；Linux 在提供对应 Ego Lite 构建时同样兼容）。

主智能体在本地完成文案撰写与素材路径核验后，通过后台 `muse` 自定义子智能体驱动本机已登录的 **Ego Lite (`ego-browser`)** 操作 Muse 专用**旁聊（Side Chat）**，安全完成小红书草稿/发帖、素材上传、云端调研与长任务进度追踪。

---

## 核心特性

- **双通道 `@muse` 触发**：在 Antigravity App 输入 `@muse` 可直接点选 `@rules:muse` 规则芯片；直接输入纯文本 `@muse ...`（App / CLI 均适用）同样生效。
- **跨平台零第三方依赖**：纯 Node.js 标准库实现，无 `npm install`，自动适配 macOS（`~/.local/bin/ego-browser`、`which`）、Linux 与 Windows（`where.exe`、`%USERPROFILE%\.local\share\ego\...`）。
- **专用「旁聊」隔离**：默认每次新任务都在 Muse 的独立旁聊（`/thread/new`）中执行，不污染你的日常主对话。
- **默认草稿护栏（`safetyMode: "draft"`）**：涉及小红书等对外发布任务时，默认只存草稿或停在最终发布按钮前；仅当你在本轮对话明确授权“直接公开发布”时才会放开。
- **单槽位串行防冲突**：云主机、云端浏览器与审批队列为单实例共享，插件自动串行调度并在发送前预检是否繁忙或有待审批项。
- **长任务优雅让出 + 冷重连**：单轮后台观察上限约 5 分钟；超时仍在进行中时自动关闭本地浏览器空间释放资源，云主机继续执行，随时 `@muse 查一下进度` 即可无损重连回看结果。

---

## 前置依赖

1. **Google Antigravity**（App / CLI / IDE 均可）
2. **Node.js ≥ 20**（零第三方 npm 依赖）
3. **Ego Lite (`ego-browser`)**，并在 Ego Lite 中提前登录你的 [`https://muse.ai/`](https://muse.ai/) 账号：
   - **macOS**：安装 Ego Lite 并完成首次引导后，确认 `command -v ego-browser` 可用（通常位于 `~/.local/bin/ego-browser`；如未在 `PATH` 中，插件也会自动扫描 `~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin`）。
   - **Windows**：从 <https://lite.ego.app/> 下载安装并完成首次引导，重新打开终端确认 `Get-Command ego-browser` 可用。
   - **Linux**：当前需先确认 <https://lite.ego.app/> 是否提供适合你系统的 Ego Lite 构建；驱动层已兼容 POSIX `which` 与路径扫描。

---

## 安装指南

### macOS / Linux 一键安装

```bash
git clone https://github.com/flashp0int-hub/agy-muse.git
cd agy-muse
bash install.sh
```

> 若你在 macOS 上找不到 `ego-browser`，可临时执行 `export PATH="$HOME/.local/bin:$PATH"` 后再运行自检，或在 shell 配置（如 `~/.zshrc`）中持久化加入。

### Windows (PowerShell) 一键安装

```powershell
git clone https://github.com/flashp0int-hub/agy-muse.git
cd agy-muse
.\install.ps1
```

### 安装脚本做了什么？

1. 将插件文件（`plugin.json`、`assets/`、`rules/`、`agents/`、`skills/`、`lib/`、`scripts/`、`README.md`、`LICENSE`）安装到 `~/.gemini/config/plugins/muse/`（Windows 为 `%USERPROFILE%\.gemini\config\plugins\muse\`）。
2. 将配套的手动补全规则 `companion-rules/muse.md` 安装到 `~/.gemini/config/rules/muse.md`，使输入框输入 `@muse` 时自动弹出 `@rules:muse` 芯片。
3. 不会修改你的 `config.json`，也不会覆盖已有的 `plugin_data/muse/` 任务状态与截图。

> **手动安装**：将 `plugin.json`、`README.md`、`LICENSE`、`assets/`、`rules/`、`agents/`、`skills/`、`lib/`、`scripts/` 复制到 `~/.gemini/config/plugins/muse/`（跳过 `test/`、`companion-rules/`、`install.*` 和 `.gitignore`），再把 `companion-rules/muse.md` 复制到 `~/.gemini/config/rules/muse.md`。

> **更新 / 卸载**：更新时 `git pull` 后重新运行 `bash install.sh` / `.\install.ps1`（会保留 `plugin_data/muse/` 状态）。卸载时删除 `~/.gemini/config/plugins/muse/` 与 `~/.gemini/config/rules/muse.md` 即可。

---

## 环境自检（`doctor`）

安装完成后，运行以下命令检查 `ego-browser`、`muse.ai` 登录态、智能体状态与页面选择器健康度：

```bash
# macOS / Linux
node ~/.gemini/config/plugins/muse/scripts/muse.mjs doctor

# Windows PowerShell
node "$env:USERPROFILE\.gemini\config\plugins\muse\scripts\muse.mjs" doctor
```

健康返回示例：

```json
{
  "ok": true,
  "egoPath": "/Users/you/.local/bin/ego-browser",
  "loggedIn": true,
  "agentName": "Muse",
  "statusText": "空闲中",
  "isGenerating": false,
  "pendingApprovals": [],
  "selectorsOk": true
}
```

> **隐私提醒**：`~/.gemini/antigravity/plugin_data/muse/screenshots/` 中保存的现场截图可能包含你的账号名、登录提示或私人对话内容，请勿直接上传到公开仓库或社交平台。

---

## 快速使用

### 1. 触发方式

在 Antigravity 对话框中任选一种：
- 输入 `@muse` 并选中补全菜单中的 `@rules:muse`，随后写明需求；
- 或直接发送纯文本 `@muse ...`。

### 2. 小红书图文草稿示例

```text
# macOS 示例
@muse 帮我准备一篇关于「周末效率工具分享」的小红书图文，封面和配图在 ~/Pictures/xhs/weekend/ 目录下（01-cover.png、02-flow.png、03-result.png），先存成草稿不要直接发布。

# Windows 示例
@muse 帮我准备一篇关于「周末效率工具分享」的小红书图文，封面和配图在 E:\xhs\weekend\ 目录下（01-cover.png、02-flow.png、03-result.png），先存成草稿不要直接发布。
```

协作流程：
1. **主智能体本地备料**：撰写 `<= 20` 字标题、正文、话题标签，并逐一校验本地素材文件真实存在；
2. **委派 `muse` 子智能体**：以 `safetyMode: "draft"` 在 Muse 新建专用旁聊、上传本地图片并下发结构化指令；
3. **如触发 Sentinel 审批**：按下方「批准交接流程」确认；
4. **回传结果**：返回 Muse 完整回复、提取出的链接、旁聊标识（以及按需截取的 `muse.ai` 页面截图）。

> 如果希望**直接公开发布**，请在指令中明确说明「直接公开发布到小红书」。

### 3. 常用后续指令（复用同一旁聊）

- 查进度（含关页后冷重连）：`@muse 查一下刚才任务的进度`
- 审批后继续：`@muse 我批准了，继续`
- 修改草稿：`@muse 把刚才那篇草稿的标题改成「……」，重新存草稿`
- 远程停止云端任务：`@muse 停止刚才正在执行的任务`

---

## Sentinel「批准」交接流程

在 `muse.ai` 中，**上传文件、使用预存凭证、下载文件**默认受 Sentinel 门禁保护，因此上传本地图片/视频时通常会暂停在 `needs_approval` 状态：

1. 插件会保留已打开的 **Ego Lite (`ego-browser`)** 窗口（不自动关闭），并在对话中给出**待审批摘要**与**现场截图路径**；
2. 切换到 Ego Lite 中的 `muse.ai` 页面，在右侧**「批准」**面板核对操作内容后，手动点击**「批准」**（或**「拒绝」**）；
3. 回到 Antigravity 回复 **`我批准了`**（或 **`继续`**）；
4. `muse` 子智能体会自动接管原浏览器空间（`resume`）并继续等待任务完成。

> **安全底线**：本插件绝不自动点击 Sentinel 的「批准 / 拒绝」按钮，也不会尝试绕过登录态、验证码或 2FA。

---

## CLI 子命令速查

| 子命令 | 说明 |
| :--- | :--- |
| `doctor [--keep]` | 检查 `ego-browser`、登录态、智能体状态、待审批列表与 DOM 选择器 |
| `sidechats [--limit N]` | 查看已记录与页面可见的近期旁聊 |
| `send --input <utf8.json> [--force] [--screenshot]` | 从 UTF-8 JSON 发送任务与附件并首轮等待 |
| `poll (--space-id <N> \| --sidechat <id>) [--wait-ms 90000] [--screenshot]` | 继续轮询或冷重连检查指定旁聊进度 |
| `resume --space-id <N> [--wait-ms 90000] [--screenshot]` | 用户批准/登录后接管原空间继续执行 |
| `stop (--space-id <N> \| --sidechat <id>)` | 远程停止指定旁聊中的运行任务并核验回到空闲态 |
| `close (--space-id <N> \| --all) [--keep-state]` | 关闭本地 `ego-browser` TaskSpace（`--keep-state` 保留冷重连状态） |

运行态数据统一保存在 `~/.gemini/antigravity/plugin_data/muse/`（含 `state.json`、`jobs/`、`screenshots/`，截图自动保留最近 20 张）。

---

## 常见排障（Troubleshooting）

| 现象 / 状态 | 原因与处理方式 |
| :--- | :--- |
| **`ego-browser` 未找到** | macOS 确认 `~/.local/bin/ego-browser` 存在且在 `PATH` 中；Windows 确认已安装 Ego Lite 并重开终端。任意平台均可设置环境变量 `EGO_BROWSER_PATH` 指定可执行文件路径。 |
| **`status: "needs_login"`** | Ego Lite 中的 `muse.ai` 登录态已失效。请在保留打开的 Ego Lite 窗口中手动重新登录 `muse.ai`，完成后回复继续或重新运行 `doctor` 确认 `loggedIn: true`。 |
| **`status: "busy"`** | Muse 云主机当前正在执行其他任务（例如在手机端或主聊发出的指令）。建议稍等空闲再发；如确需强行在旁聊追加，明确告知智能体允许 `--force`。 |
| **长任务 5 分钟后自动暂停汇报** | 正常保护机制：本地浏览器空间已通过 `close --keep-state` 安全关闭，Muse 云主机仍在后台继续执行。稍后输入 `@muse 查一下进度` 即可冷重连取回结果。 |
| **`selectorsOk: false`** | `muse.ai` 前端页面结构发生更新。请根据最新 DOM 更新 `~/.gemini/config/plugins/muse/lib/ego-actions.mjs` 顶部的 `SELECTORS` 映射表。 |
| **残留多余浏览器标签页** | 确认没有等待手动点击「批准」的任务后，执行 `node ~/.gemini/config/plugins/muse/scripts/muse.mjs close --all` 一键清理。 |
| **插件管理页暂未显示新插件** | Agent 下一轮对话即可自动发现并使用本插件；若桌面 UI 插件列表缓存未刷新，刷新插件页或重启 Antigravity 桌面端即可显示。 |

---

## 本地测试

```bash
node --test
```

---

## License

[MIT](./LICENSE)
