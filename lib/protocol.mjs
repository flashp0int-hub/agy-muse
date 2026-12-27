import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { DEFAULT_WAIT_MS, STABLE_SAMPLES } from './config.mjs';

export const STATUSES = Object.freeze({
  DONE: 'done',
  RUNNING: 'running',
  BUSY: 'busy',
  NEEDS_APPROVAL: 'needs_approval',
  NEEDS_LOGIN: 'needs_login',
  STOPPED: 'stopped',
  ERROR: 'error',
});

export const SAFETY_MODES = Object.freeze(['draft', 'publish', 'standard']);

const VALID_STATUS_SET = new Set(Object.values(STATUSES));

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Compute a deterministic SHA-256 hex prefix for baseline message fingerprinting.
 *
 * @param {string} text
 * @param {number} [length=16]
 * @returns {string}
 */
export function hashText(text, length = 16) {
  const normalized = typeof text === 'string' ? text : String(text ?? '');
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, length);
}

function countChar(str, ch) {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    if (str[i] === ch) {
      count += 1;
    }
  }
  return count;
}

function stripTrailingPunctuation(rawUrl) {
  let url = rawUrl;
  const trailingJunk = /[.,;:!?'"`~*>、。，；：！？）】》」』’”〕〉〗…—]+$/;

  while (url.length > 0) {
    const before = url;
    url = url.replace(trailingJunk, '');

    if (url.endsWith(')') && countChar(url, ')') > countChar(url, '(')) {
      url = url.slice(0, -1);
    }
    if (url.endsWith(']') && countChar(url, ']') > countChar(url, '[')) {
      url = url.slice(0, -1);
    }
    if (url.endsWith('}') && countChar(url, '}') > countChar(url, '{')) {
      url = url.slice(0, -1);
    }

    if (url === before) {
      break;
    }
  }

  return url;
}

/**
 * Unwrap Meta link redirectors (`https://l.meta.ai/?u=<encoded_url>&h=...`) to their target URL.
 *
 * @param {string} rawUrl
 * @returns {string}
 */
export function unwrapRedirectUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return '';
  }
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname.toLowerCase() === 'l.meta.ai') {
      const target = parsed.searchParams.get('u');
      if (target) {
        const targetParsed = new URL(target);
        if ((targetParsed.protocol === 'http:' || targetParsed.protocol === 'https:') && targetParsed.hostname) {
          return target;
        }
      }
    }
  } catch {
    return trimmed;
  }
  return trimmed;
}

/**
 * Extract deduplicated http/https URLs from text, stripping trailing Chinese/ASCII punctuation,
 * unwrapping `l.meta.ai` redirectors, and separating immediately adjacent CJK text.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function extractUrls(text) {
  if (typeof text !== 'string' || !text) {
    return [];
  }

  const pattern =
    /https?:\/\/[^\s<>"'`\u2018-\u2026\u3000-\u303F\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]+/g;
  const matches = text.match(pattern);
  if (!matches) {
    return [];
  }

  const seen = new Set();
  const result = [];

  for (const raw of matches) {
    const cleaned = unwrapRedirectUrl(stripTrailingPunctuation(raw));
    if (!cleaned) {
      continue;
    }
    try {
      const parsed = new URL(cleaned);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname) {
        if (!seen.has(cleaned)) {
          seen.add(cleaned);
          result.push(cleaned);
        }
      }
    } catch {
      // Ignore malformed URL fragments.
    }
  }

  return result;
}

/**
 * Determine if a muse.ai status string indicates the agent is settled & idle/ready.
 * Recognizes both "空闲中" and live settled "已连接" / "Connected", while guarding
 * against negative/disconnected/working states.
 *
 * @param {string | null | undefined} statusText
 * @returns {boolean}
 */
export function isIdleStatusText(statusText) {
  if (typeof statusText !== 'string') {
    return false;
  }
  const trimmed = statusText.trim();
  if (!trimmed) {
    return false;
  }
  if (
    /(非空闲|未连接|断开|正在连接|重新连接|重连|连接中|连接失败|正在|工作中|执行中|思考中|处理中|运行中|预热|生成中|加载中|批准|审核|登录|验证|等待|暂停|需要|busy|working|running|thinking|warming|loading|generating|disconnected|not\s+connected|connecting|reconnecting|approval|approve|login|sign\s*in|waiting|paused|attention|verify)/iu.test(
      trimmed,
    )
  ) {
    return false;
  }
  return (
    trimmed.includes('空闲') ||
    trimmed.includes('已连接') ||
    /^(待命|就绪)$/u.test(trimmed) ||
    /\b(idle|ready|connected)\b/i.test(trimmed)
  );
}

/**
 * Check whether pendingApprovals represents one or more unapproved Sentinel items.
 *
 * @param {unknown} pendingApprovals
 * @returns {boolean}
 */
export function hasPendingApprovals(pendingApprovals) {
  if (Array.isArray(pendingApprovals)) {
    return pendingApprovals.length > 0;
  }
  if (typeof pendingApprovals === 'number') {
    return pendingApprovals > 0;
  }
  return Boolean(pendingApprovals);
}

/**
 * Validate and normalize `send --input <json>` payload.
 *
 * @param {unknown} rawInput
 * @param {{ checkFilesExist?: boolean }} [options]
 * @returns {{ ok: boolean, value: object | null, errors: string[] }}
 */
export function validateSendInput(rawInput, { checkFilesExist = false } = {}) {
  const errors = [];

  if (!isPlainObject(rawInput)) {
    return { ok: false, value: null, errors: ['Input payload must be a JSON object'] };
  }

  // message
  let message = '';
  if (typeof rawInput.message !== 'string' || !rawInput.message.trim()) {
    errors.push('message must be a non-empty string');
  } else {
    message = rawInput.raw === true ? rawInput.message : rawInput.message.trim();
  }

  // safetyMode
  let safetyMode = 'draft';
  if (rawInput.safetyMode !== undefined && rawInput.safetyMode !== null) {
    if (typeof rawInput.safetyMode !== 'string' || !SAFETY_MODES.includes(rawInput.safetyMode)) {
      errors.push(`safetyMode must be one of: ${SAFETY_MODES.join(', ')}`);
    } else {
      safetyMode = rawInput.safetyMode;
    }
  }

  // files
  const files = [];
  if (rawInput.files !== undefined && rawInput.files !== null) {
    if (!Array.isArray(rawInput.files)) {
      errors.push('files must be an array of file path strings');
    } else {
      for (let i = 0; i < rawInput.files.length; i++) {
        const entry = rawInput.files[i];
        if (typeof entry !== 'string' || !entry.trim()) {
          errors.push(`files[${i}] must be a non-empty string`);
          continue;
        }
        const trimmed = entry.trim();
        if (checkFilesExist) {
          if (!path.isAbsolute(trimmed)) {
            errors.push(`files[${i}] must be an absolute path: ${trimmed}`);
            continue;
          }
          if (!fs.existsSync(trimmed)) {
            errors.push(`files[${i}] does not exist: ${trimmed}`);
            continue;
          }
          let stat;
          try {
            stat = fs.statSync(trimmed);
          } catch {
            errors.push(`files[${i}] cannot be accessed: ${trimmed}`);
            continue;
          }
          if (!stat.isFile()) {
            errors.push(`files[${i}] is not a regular file: ${trimmed}`);
            continue;
          }
        }
        files.push(trimmed);
      }
    }
  }

  // waitMs
  let waitMs = DEFAULT_WAIT_MS;
  if (rawInput.waitMs !== undefined && rawInput.waitMs !== null) {
    if (typeof rawInput.waitMs !== 'number' || !Number.isFinite(rawInput.waitMs) || rawInput.waitMs < 0) {
      errors.push('waitMs must be a non-negative finite number');
    } else {
      waitMs = rawInput.waitMs;
    }
  }

  // sidechatId
  let sidechatId = null;
  if (rawInput.sidechatId !== undefined && rawInput.sidechatId !== null) {
    if (typeof rawInput.sidechatId !== 'string' || !rawInput.sidechatId.trim()) {
      errors.push('sidechatId must be null or a non-empty string');
    } else {
      sidechatId = rawInput.sidechatId.trim();
    }
  }

  // sidechatTitleHint
  let sidechatTitleHint = null;
  if (rawInput.sidechatTitleHint !== undefined && rawInput.sidechatTitleHint !== null) {
    if (typeof rawInput.sidechatTitleHint !== 'string') {
      errors.push('sidechatTitleHint must be null or a string');
    } else {
      const trimmed = rawInput.sidechatTitleHint.trim();
      sidechatTitleHint = trimmed || null;
    }
  }

  // boolean flags
  const boolFields = [
    ['useMainChat', false],
    ['raw', false],
    ['screenshotOnDone', false],
    ['force', false],
  ];
  const resolvedBools = {};
  for (const [key, defaultVal] of boolFields) {
    if (rawInput[key] === undefined) {
      resolvedBools[key] = defaultVal;
    } else if (typeof rawInput[key] !== 'boolean') {
      errors.push(`${key} must be a boolean`);
    } else {
      resolvedBools[key] = rawInput[key];
    }
  }

  if (errors.length > 0) {
    return { ok: false, value: null, errors };
  }

  return {
    ok: true,
    value: {
      message,
      files,
      safetyMode,
      sidechatId,
      sidechatTitleHint,
      useMainChat: resolvedBools.useMainChat,
      raw: resolvedBools.raw,
      waitMs,
      screenshotOnDone: resolvedBools.screenshotOnDone,
      force: resolvedBools.force,
    },
    errors: [],
  };
}

function normalizeAssistantMessages(assistantMessages) {
  if (!Array.isArray(assistantMessages)) {
    return [];
  }
  return assistantMessages.map((entry) => {
    if (typeof entry === 'string') {
      return { text: entry.trim(), links: [] };
    }
    if (isPlainObject(entry)) {
      return {
        text: typeof entry.text === 'string' ? entry.text.trim() : '',
        links: Array.isArray(entry.links)
          ? entry.links
              .filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u.trim()))
              .map((u) => unwrapRedirectUrl(u.trim()))
          : [],
      };
    }
    return { text: '', links: [] };
  });
}

function extractPostBaseline(normalizedMessages, baselineCount, baselineLastHash) {
  const safeBaseline =
    typeof baselineCount === 'number' && Number.isInteger(baselineCount) && baselineCount >= 0 ? baselineCount : 0;

  let newEntries = [];

  if (normalizedMessages.length > safeBaseline) {
    newEntries = normalizedMessages.slice(safeBaseline).filter((entry) => entry.text.length > 0);
  } else if (
    normalizedMessages.length > 0 &&
    safeBaseline > 0 &&
    typeof baselineLastHash === 'string' &&
    baselineLastHash.length > 0
  ) {
    // Handles both in-place tail replacement (=== safeBaseline) and head-virtualization
    // where older DOM messages unmount (< safeBaseline) while the newest reply shifts up.
    const lastEntry = normalizedMessages[normalizedMessages.length - 1];
    if (lastEntry && lastEntry.text.length > 0 && hashText(lastEntry.text) !== baselineLastHash) {
      newEntries = [lastEntry];
    }
  }

  const candidateText = newEntries.map((e) => e.text).join('\n\n').trim();
  const mergedLinks = [];
  const seen = new Set();

  for (const url of extractUrls(candidateText)) {
    if (!seen.has(url)) {
      seen.add(url);
      mergedLinks.push(url);
    }
  }
  for (const entry of newEntries) {
    for (const url of entry.links) {
      if (!seen.has(url)) {
        seen.add(url);
        mergedLinks.push(url);
      }
    }
  }

  return { candidateText, links: mergedLinks };
}

/**
 * Evaluate a single poll observation against baseline and priority interrupts:
 * Priority: needs_login -> needs_approval -> done (post-baseline + stable + idle) -> running.
 *
 * @param {object} params
 * @returns {{ status: string, reply: string, links: string[], candidateText: string, stableHits: number, isComplete: boolean }}
 */
export function evaluatePollSnapshot({
  baselineCount = 0,
  baselineLastHash = null,
  assistantMessages = [],
  statusText = '',
  isGenerating = false,
  pendingApprovals = [],
  isLoggedIn = true,
  prevCandidateText = '',
  stableHits = 0,
  requiredStableHits = STABLE_SAMPLES,
} = {}) {
  const prevText = typeof prevCandidateText === 'string' ? prevCandidateText.trim() : '';

  // Priority 1: login expired
  if (isLoggedIn === false) {
    return {
      status: STATUSES.NEEDS_LOGIN,
      reply: '',
      links: [],
      candidateText: prevText,
      stableHits: 0,
      isComplete: false,
    };
  }

  const normalizedMessages = normalizeAssistantMessages(assistantMessages);
  const { candidateText, links } = extractPostBaseline(normalizedMessages, baselineCount, baselineLastHash);

  // Priority 2: Sentinel approval pending (preempts even while generating)
  if (hasPendingApprovals(pendingApprovals)) {
    return {
      status: STATUSES.NEEDS_APPROVAL,
      reply: candidateText,
      links,
      candidateText,
      stableHits: 0,
      isComplete: false,
    };
  }

  // No new post-baseline content yet
  if (!candidateText) {
    return {
      status: STATUSES.RUNNING,
      reply: '',
      links: [],
      candidateText: '',
      stableHits: 0,
      isComplete: false,
    };
  }

  const priorHits = typeof stableHits === 'number' && Number.isInteger(stableHits) && stableHits >= 0 ? stableHits : 0;
  const nextStableHits = candidateText === prevText ? priorHits + 1 : 1;
  const required =
    typeof requiredStableHits === 'number' && Number.isInteger(requiredStableHits) && requiredStableHits >= 1
      ? requiredStableHits
      : STABLE_SAMPLES;

  const trimmedStatus = typeof statusText === 'string' ? statusText.trim() : '';
  const isIdle = !isGenerating && (!trimmedStatus || isIdleStatusText(trimmedStatus));
  const isComplete = nextStableHits >= required && isIdle;

  return {
    status: isComplete ? STATUSES.DONE : STATUSES.RUNNING,
    reply: candidateText,
    links,
    candidateText,
    stableHits: nextStableHits,
    isComplete,
  };
}

/**
 * Evaluate whether `send` is permitted before posting into muse.ai.
 *
 * @param {{ isLoggedIn?: boolean, statusText?: string, isGenerating?: boolean, pendingApprovals?: unknown, force?: boolean, activeTask?: object | null }} [params]
 * @returns {{ allowed: boolean, status: string | null, reason: string | null }}
 */
export function evaluatePreSendCheck({
  isLoggedIn = true,
  statusText = '',
  isGenerating = false,
  pendingApprovals = [],
  force = false,
  activeTask = null,
} = {}) {
  if (isLoggedIn === false) {
    return {
      allowed: false,
      status: STATUSES.NEEDS_LOGIN,
      reason: 'muse.ai 未登录或登录态已失效，请在浏览器中完成登录后重试。',
    };
  }

  if (hasPendingApprovals(pendingApprovals)) {
    return {
      allowed: false,
      status: STATUSES.NEEDS_APPROVAL,
      reason: 'Muse 右侧「批准」面板存在未处理审批项，请先人工处理后再发送新任务。',
    };
  }

  const trimmedStatus = typeof statusText === 'string' ? statusText.trim() : '';
  const statusBusy = trimmedStatus.length > 0 && !isIdleStatusText(trimmedStatus);
  const remoteBusy = Boolean(isGenerating) || statusBusy;

  if (activeTask && activeTask.status === STATUSES.NEEDS_APPROVAL) {
    return {
      allowed: false,
      status: STATUSES.NEEDS_APPROVAL,
      reason: '当前存在待批准的 Muse 活跃任务，请先批准/拒绝后再发送新任务。',
    };
  }

  const localBusy = Boolean(activeTask);

  if (remoteBusy || localBusy) {
    if (force) {
      return {
        allowed: true,
        status: null,
        reason: null,
      };
    }
    const detail = trimmedStatus
      ? `Muse 当前状态为「${trimmedStatus}」`
      : isGenerating
        ? 'Muse 正在生成回复'
        : '本地已有进行中的 Muse 单槽位任务';
    return {
      allowed: false,
      status: STATUSES.BUSY,
      reason: `${detail}，请等待空闲后再发送，或显式传入 --force 强制追加。`,
    };
  }

  return {
    allowed: true,
    status: null,
    reason: null,
  };
}

/**
 * Normalize CLI JSON output per Section 5.6 of the design doc.
 *
 * @param {object} [fields]
 * @returns {object}
 */
export function buildResult(fields = {}) {
  const input = isPlainObject(fields) ? fields : {};
  const status =
    typeof input.status === 'string' && VALID_STATUS_SET.has(input.status)
      ? input.status
      : input.ok === false
        ? STATUSES.ERROR
        : STATUSES.DONE;

  const ok = typeof input.ok === 'boolean' ? input.ok : status !== STATUSES.ERROR;
  const reply = typeof input.reply === 'string' ? input.reply : '';

  let links;
  if (Array.isArray(input.links)) {
    const seen = new Set();
    links = [];
    for (const item of input.links) {
      if (typeof item === 'string' && item.trim()) {
        const unwrapped = unwrapRedirectUrl(item.trim());
        if (unwrapped && !seen.has(unwrapped)) {
          seen.add(unwrapped);
          links.push(unwrapped);
        }
      }
    }
  } else {
    links = extractUrls(reply);
  }

  const result = {
    ok,
    status,
    spaceId: input.spaceId ?? null,
    sidechat: input.sidechat ?? null,
    reply,
    links,
    activity: input.activity ?? [],
    approvals: Array.isArray(input.approvals) ? input.approvals : [],
    screenshotPath: typeof input.screenshotPath === 'string' ? input.screenshotPath : null,
    elapsedMs:
      typeof input.elapsedMs === 'number' && Number.isFinite(input.elapsedMs)
        ? Math.max(0, Math.round(input.elapsedMs))
        : 0,
  };

  if (input.reason !== undefined && input.reason !== null) {
    result.reason = String(input.reason);
  }

  if (status === STATUSES.ERROR || (input.error !== undefined && input.error !== null)) {
    result.error = input.error != null ? String(input.error) : 'Unknown error';
  }

  return result;
}
