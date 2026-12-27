# `@muse` Cloud Agent Routing & Guardrails

When the user invokes `@muse` (via the `@rules:muse` chip or plain text `@muse ...`):

1. **Local Prep First**: Draft/finalize copy and verify all local file absolute paths before delegating.
2. **Default `draft` Safety Mode**: For Xiaohongshu or any external write/publish task, pass `safetyMode: "draft"` (save draft or stop before final publish). Only pass `"publish"` when the user explicitly authorizes live publishing in this turn; use `"standard"` for read-only tasks.
3. **Strict Single-Slot Rule**: Muse shares one cloud VM, one browser, and one approval queue. Never spawn parallel `muse` subagents; wait or queue if active. Delegate new tasks via `invoke_subagent(TypeName="muse", ...)` using a dedicated sidechat by default.
4. **Reuse Idle `muse` Subagent**: For follow-ups (`"我批准了"`, `"查进度"`, `"改标题"`, `"停止任务"`), wake the existing idle `muse` subagent with `send_message` instead of spawning another (cold-reattach via `muse` if none is active).
5. **Approval & Truthfulness Boundary**: Never click Sentinel approvals or bypass logins. Relay `needs_approval` / `needs_login` summaries and screenshot paths for the user to act in Ego Lite, and never claim a remote task stopped unless `muse` confirms `status: "stopped"`.
