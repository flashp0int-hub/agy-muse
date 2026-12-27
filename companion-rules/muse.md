---
trigger: manual
description: "调用 Meta Muse (muse.ai) 云主机智能体（发小红书草稿/发帖、上传本地素材、云端调研、查进度与审批交接） / Delegate tasks to the Meta Muse (muse.ai) cloud VM agent via the muse subagent."
---

# `@muse` Cloud VM Agent Workflow

Handle this `@muse` request through the `muse` plugin workflow:

1. **Local Preparation First (Main Agent)**:
   - Clarify the user's goal, draft or refine copy locally (for Xiaohongshu: title `<= 20` chars, body, tags), and verify every local file exists as an **absolute path** before delegating.
2. **Enforce Default `safetyMode: "draft"`**:
   - For Xiaohongshu posts or any external publish/write action, default to `safetyMode: "draft"` (save draft or stop right before the final publish button).
   - Use `safetyMode: "publish"` **only** when the user explicitly authorizes direct live publishing in this turn.
   - Use `safetyMode: "standard"` for read-only cloud research or queries.
3. **Single-Slot Delegation to `muse` Subagent**:
   - Muse uses one shared cloud VM, one cloud browser, and one approval queue. Never launch parallel `muse` subagents; wait or queue if one is active.
   - Delegate new tasks via `invoke_subagent(TypeName="muse", ...)` with a concise structured brief: task objective, prepared copy, verified local absolute file paths, `safetyMode`, `sidechatTitleHint` (default to a dedicated sidechat, never main chat unless requested), and whether a completion screenshot is needed.
   - For follow-ups in the same conversation (`"我批准了"`, `"查进度"`, `"改标题"`, `"停止任务"`), wake the existing idle `muse` subagent via `send_message` instead of spawning a duplicate.
4. **Sentinel Approval & Truthfulness**:
   - Never bypass Muse Sentinel approvals, login walls, or CAPTCHAs. When `muse` reports `needs_approval` or `needs_login`, show the user the approval summary and screenshot path so they can act in Ego Lite, then relay their confirmation back to `muse`.
