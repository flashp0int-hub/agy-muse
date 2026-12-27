---
name: muse-commander
description: "Operate Meta Muse (muse.ai) cloud VM sidechats via the Muse plugin CLI: write UTF-8 job JSON, send prompts and local files, poll bounded windows with cold-reattach, handle Sentinel approval/login handoffs and resume, stop remote tasks safely, and cleanly close ego-browser TaskSpaces."
---

# Muse Commander Runbook

Drive the user's Meta Muse (`muse.ai`) cloud VM strictly through the plugin CLI (works on macOS, Linux, and Windows):

```text
# macOS / Linux
node ~/.gemini/config/plugins/muse/scripts/muse.mjs <doctor|sidechats|send|poll|resume|stop|close>

# Windows (PowerShell)
node "$env:USERPROFILE\.gemini\config\plugins\muse\scripts\muse.mjs" <doctor|sidechats|send|poll|resume|stop|close>
```

> Below, `<MUSE_CLI>` stands for the resolved absolute path to `scripts/muse.mjs` (`$HOME/.gemini/config/plugins/muse/scripts/muse.mjs` on macOS/Linux, or `%USERPROFILE%\.gemini\config\plugins\muse\scripts\muse.mjs` on Windows).

For Xiaohongshu drafting or publishing tasks, ALWAYS read [references/xiaohongshu.md](./references/xiaohongshu.md) first.

---

## 1. CLI Contract & Subcommands

All subcommands emit structured JSON to `stdout`.
- **Exit code `0`**: command executed normally; inspect `status` (`done` | `running` | `busy` | `needs_approval` | `needs_login` | `stopped`) — note `doctor` returns `ok` / `loggedIn` / `selectorsOk` / `isGenerating` / `pendingApprovals`, while `sidechats` and `close` return `{ ok: true, ... }`.
- **Non-zero exit code**: system or argument error (still prints JSON `{ ok: false, status: "error", ... }`).

| Subcommand | Command | Key Output Fields |
| :--- | :--- | :--- |
| `doctor` | `node <MUSE_CLI> doctor [--keep]` | `{ ok, egoPath, loggedIn, agentName, statusText, isGenerating, pendingApprovals, selectorsOk }` |
| `sidechats` | `node <MUSE_CLI> sidechats [--limit N]` | `{ ok, sidechats: [{ id, title, url, updatedAt, status }] }` |
| `send` | `node <MUSE_CLI> send --input <utf8.json> [--force] [--screenshot]` | `{ ok, status, spaceId, sidechat, reply, links, activity, approvals, screenshotPath, elapsedMs }` |
| `poll` | `node <MUSE_CLI> poll (--space-id <N> \| --sidechat <id>) [--wait-ms 90000] [--screenshot]` | Same as `send` |
| `resume` | `node <MUSE_CLI> resume [--space-id <N> \| --sidechat <id>] [--wait-ms 90000] [--screenshot]` | Same as `send` (if blocked in `pre_send`, prompts re-running `send` instead of polling main chat) |
| `stop` | `node <MUSE_CLI> stop (--space-id <N> \| --sidechat <id>)` | `{ ok, status, spaceId, sidechat, reply, approvals, screenshotPath }` |
| `close` | `node <MUSE_CLI> close (--space-id <N> \| --all) [--keep-state]` | `{ ok, closedSpaceIds }` |

---

## 2. Writing UTF-8 Job JSON Before `send`

**Cross-platform rule**: Always pass task payloads via UTF-8 JSON file (`--input <path>`). On Windows PowerShell 5.1, NEVER inline Chinese text or multi-line JSON in shell arguments, and NEVER use `Set-Content` or `Out-File`.

1. Generate a unique request ID (e.g., timestamp or short slug like `20261226-130500`) and write the JSON file with `write_file` to the user's real absolute path for:
   ```text
   ~/.gemini/antigravity/plugin_data/muse/jobs/req-<id>.json
   ```
   (macOS/Linux: `/Users/<user>/.gemini/antigravity/plugin_data/muse/jobs/req-<id>.json`; Windows: `C:\Users\<user>\.gemini\antigravity\plugin_data\muse\jobs\req-<id>.json`.)
2. Use the exact standard input schema:
   ```json
   {
     "message": "任务正文",
     "files": ["/abs/path/to/01-cover.png", "/abs/path/to/02-detail.png"],
     "safetyMode": "draft",
     "sidechatId": null,
     "sidechatTitleHint": "小红书-周末探店草稿",
     "useMainChat": false,
     "raw": false,
     "waitMs": 90000,
     "screenshotOnDone": false,
     "force": false
   }
   ```
   - `safetyMode`: `"draft"` (default for Xiaohongshu & any external write), `"publish"` (ONLY if user explicitly authorized direct live publish), or `"standard"` (read-only queries/research).
   - `files`: array of verified local **absolute paths** (use `/` or `\\` escaped in JSON). Verify every file exists before calling `send`.
   - `sidechatId`: `null` to start a new dedicated sidechat, or an existing sidechat ID to continue/cold-reattach a previous sidechat.
   - `useMainChat`: keep `false` unless the user explicitly asked to message the main chat.
   - `screenshotOnDone`: default `false` (auto-screenshots always trigger on `needs_approval`, `needs_login`, `error`); set `true` or pass `--screenshot` only when requested.
3. Run `send`:
   ```bash
   node <MUSE_CLI> send --input <JOB_JSON_PATH>
   ```

---

## 3. State-Machine Handling (All 7 Statuses)

Always branch strictly on the returned `status`:

### 1) `done`
- Verify the TaskSpace is released: if `spaceId` is still open/non-null, run `close --space-id <N>` so no browser space leaks.
- Report back to the main agent with:
  - `reply` (actual Muse response text, never paraphrased as facts it didn't say)
  - `links` (extracted URLs)
  - `sidechat` (`id`, `title`, `url`)
  - `screenshotPath` (if present) and `elapsedMs`
  - If `safetyMode` was `"draft"`, remind the user the post is still in draft / paused before final publish.

### 2) `running` (~5-Minute Polling Cap & Cold-Reattach Yield)
- `send` waits ~90s (`waitMs: 90000`). If `status` is `"running"`, continue with bounded `poll` rounds:
  ```bash
  node <MUSE_CLI> poll --space-id <N> --wait-ms 90000
  ```
- Cap active waiting at **~3 `poll` rounds (~5 minutes total observation window)**.
- If STILL `running` after the ~5-minute cap:
  1. Muse's cloud VM continues executing even after the local browser tab closes.
  2. Close the local TaskSpace while preserving state for cold-reattach:
     ```bash
     node <MUSE_CLI> close --space-id <N> --keep-state
     ```
  3. Yield cleanly to the main agent with: current `activity` progress, `sidechat.id`, `sidechat.title`, and instructions that the user can ask `@muse 查一下进度` anytime.
- **Cold-Reattach ("查进度")**: When asked later to check progress on a yielded or closed task, inspect `sidechats` if needed and call:
  ```bash
  node <MUSE_CLI> poll --sidechat <id> --wait-ms 90000
  ```
  `poll --sidechat <id>` automatically opens a fresh TaskSpace, navigates back to the saved sidechat URL/title, and diffs against the persisted baseline in `state.json`.

### 3) `busy`
- Muse's single cloud VM / browser is already executing another task (e.g., from main chat or mobile).
- **Do NOT automatically retry with `--force`.**
- Report `activity` / status details clearly to the main agent and ask the user whether to wait until idle or explicitly authorize `--force` to append in a sidechat.

### 4) `needs_approval` (Sentinel Approval Handoff & `resume`)
- Muse's right-hand「批准」panel requires human approval (e.g., uploading local files, using stored credentials, downloading files).
- The driver has ALREADY called `handOff()` and saved a local screenshot (`screenshotPath`).
- **CRITICAL**:
  - **NEVER call `close`** while awaiting approval (that would destroy the handed-off Ego Lite tab).
  - **NEVER click「批准」or「拒绝」** programmatically.
- Report `approvals` summary, `spaceId`, `sidechat`, and `screenshotPath` to the main agent, instructing the user to click「批准」(or「拒绝」) in Ego Lite's Muse「批准」panel and then reply `"我批准了"` (or `"继续"`).
- When woken with user confirmation, reclaim the exact TaskSpace and resume polling:
  ```bash
  node <MUSE_CLI> resume --space-id <N> --wait-ms 90000
  ```
  Then re-enter this state machine on the returned `status`.

### 5) `needs_login`
- `muse.ai` session in Ego Lite is not signed in or has expired. The driver has called `handOff()` and saved `screenshotPath`.
- **Do NOT call `close`** and NEVER attempt to enter credentials or bypass 2FA/CAPTCHAs.
- Report `spaceId` and `screenshotPath`, ask the user to sign in manually in the handed-off Ego Lite window, and once confirmed run `resume --space-id <N>` (or re-verify with `doctor` before retrying `send`).

### 6) `stopped` (Remote Stop Procedure)
- When the user asks to cancel/stop a running cloud task, NEVER just close the local browser tab! Run:
  ```bash
  node <MUSE_CLI> stop --space-id <N>
  ```
  (or `--sidechat <id>` if the TaskSpace was previously closed).
- Only report the remote task as stopped when `stop` returns `status: "stopped"` (confirming Muse returned to `空闲中` / `已连接` and the TaskSpace was closed).
- If `stop` returns `running` or `needs_approval`, report truthfully that remote execution is NOT confirmed idle yet (and if `needs_approval`, tell the user to click「拒绝」manually in Ego Lite's「批准」panel).

### 7) `error`
- Inspect error message and `screenshotPath` (if captured).
- If a `spaceId` was opened and NOT handed off for user interaction, clean it up with `close --space-id <N>`.
- If `ego-browser` availability, login, or DOM selector failure is suspected, run `doctor` once to gather diagnostics:
  ```bash
  node <MUSE_CLI> doctor
  ```
- Report the exact error and `doctor` diagnostics truthfully to the main agent; do not loop blindly.

---

## 4. Follow-Up Patterns

- **Continue same sidechat (e.g., "改标题", "补两张图")**: Write a new `req-<id>.json` with `"sidechatId": "<existing-id>"` and call `send --input ...`.
- **Inspect recent sidechats**: Run `sidechats --limit 10` to locate the right `id` and `title`.
- **Emergency cleanup of leaked local TaskSpaces** (only when no active `needs_approval` / `needs_login` handoff is pending): Run `close --all`.
