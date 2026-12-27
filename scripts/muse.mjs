#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_WAIT_MS,
  MAX_SCREENSHOTS,
  MUSE_URL,
  POLL_INTERVAL_MS,
  STABLE_SAMPLES,
  getDataPaths,
  resolveEgoBrowserPath,
} from '../lib/config.mjs';
import { runEgoAction as defaultRunEgoAction } from '../lib/ego-bridge.mjs';
import { STOP_INSTRUCTION, buildMusePrompt } from '../lib/prompt-builder.mjs';
import {
  STATUSES,
  buildResult,
  evaluatePreSendCheck,
  validateSendInput,
} from '../lib/protocol.mjs';
import {
  clearActiveTask,
  findSidechat,
  getActiveTask,
  getSidechat,
  listSidechats,
  loadState,
  pruneScreenshots,
  saveState,
  setActiveTask,
  upsertSidechat,
} from '../lib/state.mjs';

export const SUBCOMMANDS = Object.freeze([
  'doctor',
  'sidechats',
  'send',
  'poll',
  'resume',
  'stop',
  'close',
]);

const DEFAULT_STOP_WAIT_MS = 20_000;
const BRIDGE_TIMEOUT_BUFFER_MS = 150_000;
const MIN_BRIDGE_TIMEOUT_MS = 120_000;

const BOOLEAN_FLAGS = new Set([
  'keep',
  'force',
  'screenshot',
  'all',
  'keep-state',
  'help',
]);

const VALUE_FLAGS = new Set([
  'input',
  'limit',
  'space-id',
  'sidechat',
  'wait-ms',
  'data-dir',
]);

/**
 * Parse CLI argv into { command, flags, positionals, errors }.
 *
 * @param {string[]} argv
 * @returns {{ command: string | null, flags: Record<string, string | boolean>, positionals: string[], errors: string[] }}
 */
export function parseCliArgs(argv = []) {
  const errors = [];
  const flags = {};
  const positionals = [];

  if (!Array.isArray(argv) || argv.length === 0) {
    return {
      command: null,
      flags,
      positionals,
      errors: [`Missing subcommand. Expected one of: ${SUBCOMMANDS.join(', ')}`],
    };
  }

  let command = null;
  let i = 0;

  if (!String(argv[0]).startsWith('-')) {
    command = String(argv[0]).trim();
    i = 1;
  }

  for (; i < argv.length; i++) {
    const token = String(argv[i]);
    if (!token.startsWith('--')) {
      if (token === '-h') {
        flags.help = true;
        continue;
      }
      positionals.push(token);
      continue;
    }

    const eqIdx = token.indexOf('=');
    const name = eqIdx >= 0 ? token.slice(2, eqIdx) : token.slice(2);
    const inlineVal = eqIdx >= 0 ? token.slice(eqIdx + 1) : undefined;

    if (BOOLEAN_FLAGS.has(name)) {
      if (inlineVal !== undefined) {
        if (inlineVal === 'true' || inlineVal === '1') {
          flags[name] = true;
        } else if (inlineVal === 'false' || inlineVal === '0') {
          flags[name] = false;
        } else {
          errors.push(`Invalid boolean value for --${name}: ${inlineVal}`);
        }
      } else {
        flags[name] = true;
      }
      continue;
    }

    if (VALUE_FLAGS.has(name)) {
      let val = inlineVal;
      if (val === undefined) {
        if (i + 1 >= argv.length || String(argv[i + 1]).startsWith('--')) {
          errors.push(`Missing value for --${name}`);
          continue;
        }
        val = String(argv[++i]);
      }
      flags[name] = val;
      continue;
    }

    errors.push(`Unknown flag: --${name}`);
  }

  if (!command) {
    errors.push(`Missing subcommand. Expected one of: ${SUBCOMMANDS.join(', ')}`);
  } else if (!SUBCOMMANDS.includes(command)) {
    errors.push(`Unknown subcommand "${command}". Expected one of: ${SUBCOMMANDS.join(', ')}`);
  }

  return { command, flags, positionals, errors };
}

function parseIntegerFlag(rawValue, flagName, { min = 0 } = {}) {
  if (rawValue === undefined) {
    return { ok: true, value: undefined };
  }
  const str = String(rawValue).trim();
  if (!/^-?\d+$/.test(str)) {
    return { ok: false, error: `--${flagName} must be an integer, got "${rawValue}"` };
  }
  const num = Number.parseInt(str, 10);
  if (!Number.isSafeInteger(num) || num < min) {
    return { ok: false, error: `--${flagName} must be an integer >= ${min}, got "${rawValue}"` };
  }
  return { ok: true, value: num };
}

function computeBridgeTimeout(waitMs) {
  const safeWait = Number.isFinite(waitMs) && waitMs > 0 ? waitMs : 0;
  return Math.max(safeWait + BRIDGE_TIMEOUT_BUFFER_MS, MIN_BRIDGE_TIMEOUT_MS);
}

function formatErrorOutput(message, extra = {}) {
  return buildResult({
    ok: false,
    status: STATUSES.ERROR,
    error: message,
    ...extra,
  });
}

function resolveTargetSidechat(state, { sidechatQuery, spaceId }) {
  if (sidechatQuery) {
    const found = findSidechat(state, sidechatQuery);
    if (found) return found;
    return {
      id: sidechatQuery,
      title: sidechatQuery,
      url: null,
      baselineCount: 0,
      baselineLastHash: null,
      status: 'unknown',
      spaceId: spaceId ?? null,
    };
  }

  const active = getActiveTask(state, { includeStale: true });
  if (spaceId !== undefined && spaceId !== null) {
    if (active && active.spaceId === spaceId && active.sidechatId) {
      const fromActive = getSidechat(state, active.sidechatId);
      if (fromActive) return fromActive;
    }
    const all = listSidechats(state);
    const bySpace = all.find((item) => item.spaceId === spaceId);
    if (bySpace) return bySpace;
  }

  if (active?.sidechatId) {
    return getSidechat(state, active.sidechatId);
  }

  return null;
}

function collectKnownSpaceIds(state) {
  const ids = new Set();
  if (state?.activeTask && Number.isInteger(state.activeTask.spaceId)) {
    ids.add(state.activeTask.spaceId);
  }
  for (const item of listSidechats(state)) {
    if (Number.isInteger(item.spaceId)) {
      ids.add(item.spaceId);
    }
  }
  return [...ids];
}

function persistActionOutcome(state, statePath, actionResult, { fallbackSidechatId = null } = {}) {
  const status = actionResult?.status;
  const sidechat = actionResult?.sidechat ?? null;
  const sidechatId = sidechat?.id || fallbackSidechatId || null;

  if (sidechatId) {
    const patch = {
      id: sidechatId,
      status: status || undefined,
      spaceId: actionResult.spaceId ?? null,
    };
    if (sidechat?.title !== undefined) patch.title = sidechat.title;
    if (sidechat?.url !== undefined) patch.url = sidechat.url;
    if (Number.isInteger(actionResult.baselineCount)) {
      patch.baselineCount = actionResult.baselineCount;
    } else if (Number.isInteger(sidechat?.baselineCount)) {
      patch.baselineCount = sidechat.baselineCount;
    }
    if (actionResult.baselineLastHash !== undefined) {
      patch.baselineLastHash = actionResult.baselineLastHash;
    } else if (sidechat?.baselineLastHash !== undefined) {
      patch.baselineLastHash = sidechat.baselineLastHash;
    }
    upsertSidechat(state, patch);
  }

  // Promote draft-<ts> placeholder keys once Muse assigns a persistent thread ID.
  if (sidechatId && !/^draft-/i.test(sidechatId) && state?.sidechats) {
    for (const [key, rec] of Object.entries(state.sidechats)) {
      if (
        /^draft-/i.test(key) &&
        ((sidechat?.url && rec?.url && rec.url === sidechat.url) ||
          (sidechat?.title && rec?.title && rec.title === sidechat.title && rec.spaceId === actionResult.spaceId && actionResult.spaceId !== null))
      ) {
        delete state.sidechats[key];
      }
    }
  }

  if (
    status === STATUSES.RUNNING ||
    status === STATUSES.NEEDS_APPROVAL ||
    status === STATUSES.NEEDS_LOGIN
  ) {
    if (actionResult.spaceId !== null && actionResult.spaceId !== undefined) {
      const phase =
        sidechatId === null && !Number.isInteger(actionResult.baselineCount)
          ? 'pre_send'
          : 'post_send';
      setActiveTask(state, {
        spaceId: actionResult.spaceId,
        sidechatId,
        status,
        phase,
        title: sidechat?.title ?? null,
        url: sidechat?.url ?? null,
      });
    }
  } else if (status === STATUSES.DONE || status === STATUSES.STOPPED) {
    if (actionResult.spaceId === null || actionResult.spaceId === undefined) {
      if (sidechatId) {
        clearActiveTask(state, { sidechatId });
      } else if (!state.activeTask?.sidechatId) {
        clearActiveTask(state);
      }
    }
  } else if (status === STATUSES.ERROR && (actionResult.spaceId === null || actionResult.spaceId === undefined)) {
    // Clear dead lease if the failing operation targeted the activeTask and closed/lost its space.
    if (sidechatId && state.activeTask?.sidechatId === sidechatId) {
      clearActiveTask(state, { sidechatId });
    }
  }

  saveState(statePath, state);
}

function stripInternalSidechatFields(sidechat) {
  if (!sidechat || typeof sidechat !== 'object') {
    return null;
  }
  return {
    id: sidechat.id ?? null,
    title: sidechat.title ?? null,
    url: sidechat.url ?? null,
  };
}

function normalizeTaskResponse(actionResult, elapsedMs) {
  const result = buildResult({
    ok: actionResult.ok !== false && actionResult.status !== STATUSES.ERROR,
    status: actionResult.status ?? STATUSES.ERROR,
    spaceId: actionResult.spaceId ?? null,
    sidechat: stripInternalSidechatFields(actionResult.sidechat),
    reply: actionResult.reply ?? '',
    links: actionResult.links,
    activity: actionResult.activity ?? [],
    approvals: actionResult.approvals ?? [],
    screenshotPath: actionResult.screenshotPath ?? null,
    elapsedMs: actionResult.elapsedMs ?? elapsedMs,
    reason: actionResult.reason,
    error: actionResult.error,
  });
  return result;
}

function mergeSidechatLists(state, liveSidechats, limit) {
  const merged = new Map();

  for (const saved of listSidechats(state)) {
    merged.set(saved.id, {
      id: saved.id,
      title: saved.title ?? null,
      url: saved.url ?? null,
      updatedAt: saved.updatedAt ?? null,
      status: saved.status ?? 'idle',
    });
  }

  if (Array.isArray(liveSidechats)) {
    for (const live of liveSidechats) {
      if (!live || typeof live !== 'object') continue;
      const liveId = typeof live.id === 'string' && live.id.trim() ? live.id.trim() : null;
      const existing =
        (liveId && findSidechat(state, { id: liveId })) ||
        (live.url && findSidechat(state, { url: live.url })) ||
        (live.title && findSidechat(state, { title: live.title })) ||
        null;

      const resolvedId = existing?.id || liveId || live.url || live.title;
      if (!resolvedId) continue;

      const updatedRecord = upsertSidechat(state, {
        id: resolvedId,
        title: live.title ?? existing?.title ?? null,
        url: live.url ?? existing?.url ?? null,
        status: existing?.status ?? live.status ?? 'idle',
        updatedAt: existing?.updatedAt ?? live.updatedAt ?? null,
      });

      merged.set(updatedRecord.id, {
        id: updatedRecord.id,
        title: updatedRecord.title ?? null,
        url: updatedRecord.url ?? null,
        updatedAt: updatedRecord.updatedAt ?? null,
        status: updatedRecord.status ?? 'idle',
      });
    }
  }

  const list = [...merged.values()].sort((a, b) => {
    const diff = (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
    if (diff !== 0) return diff;
    return String(a.id).localeCompare(String(b.id));
  });

  if (typeof limit === 'number' && Number.isInteger(limit) && limit >= 0) {
    return list.slice(0, limit);
  }
  return list;
}

/**
 * Execute a Muse CLI command and return { exitCode, output }.
 *
 * @param {string[]} argv
 * @param {{
 *   dataDir?: string,
 *   egoPath?: string,
 *   runEgoAction?: typeof defaultRunEgoAction,
 *   resolveEgoBrowserPath?: typeof resolveEgoBrowserPath,
 *   existsSync?: typeof fs.existsSync,
 *   readFileSync?: typeof fs.readFileSync,
 *   checkFilesExist?: boolean,
 *   now?: () => number,
 * }} [deps]
 * @returns {Promise<{ exitCode: number, output: Record<string, unknown> }>}
 */
export async function runCli(argv, deps = {}) {
  const startedAt = (deps.now ?? Date.now)();
  const parsed = parseCliArgs(argv);

  if (parsed.flags?.help) {
    return {
      exitCode: 0,
      output: {
        ok: true,
        usage: 'node scripts/muse.mjs <doctor|sidechats|send|poll|resume|stop|close> [options]',
        subcommands: SUBCOMMANDS,
      },
    };
  }

  if (parsed.errors.length > 0) {
    return {
      exitCode: 1,
      output: formatErrorOutput(parsed.errors.join('; ')),
    };
  }

  if (parsed.positionals.length > 0) {
    return {
      exitCode: 1,
      output: formatErrorOutput(`Unexpected positional argument(s): ${parsed.positionals.join(', ')}`),
    };
  }

  const { command, flags } = parsed;
  const paths = getDataPaths(flags['data-dir'] || deps.dataDir);
  const existsFn = deps.existsSync ?? fs.existsSync;
  const readFileFn = deps.readFileSync ?? fs.readFileSync;
  const resolveEgo = deps.resolveEgoBrowserPath ?? resolveEgoBrowserPath;
  const runAction = deps.runEgoAction ?? defaultRunEgoAction;
  const egoPath = deps.egoPath ?? resolveEgo();

  const ensureEgoAvailable = () => {
    if (!deps.runEgoAction && (!egoPath || !existsFn(egoPath))) {
      return {
        exitCode: 1,
        output: formatErrorOutput(
          `ego-browser executable not found at "${egoPath || '(empty)'}". Set EGO_BROWSER_PATH or install Ego Lite.`,
          { egoPath: egoPath || null },
        ),
      };
    }
    return null;
  };

  try {
    // 1. doctor
    if (command === 'doctor') {
      const missing = ensureEgoAvailable();
      if (missing) {
        return {
          exitCode: 1,
          output: {
            ok: false,
            status: STATUSES.ERROR,
            egoPath: egoPath || null,
            loggedIn: false,
            agentName: null,
            statusText: null,
            pendingApprovals: [],
            selectorsOk: false,
            error: missing.output.error,
          },
        };
      }

      const res = await runAction(
        'doctor',
        {
          keep: Boolean(flags.keep),
          museUrl: MUSE_URL,
          screenshotsDir: paths.screenshotsDir,
        },
        {
          egoPath,
          jobsDir: paths.jobsDir,
          timeoutMs: MIN_BRIDGE_TIMEOUT_MS,
        },
      );

      const output = {
        ok: Boolean(res.ok),
        egoPath,
        loggedIn: Boolean(res.loggedIn),
        agentName: res.agentName ?? null,
        statusText: res.statusText ?? null,
        isGenerating: Boolean(res.isGenerating),
        pendingApprovals: Array.isArray(res.pendingApprovals) ? res.pendingApprovals : [],
        selectorsOk: Boolean(res.selectorsOk),
      };
      if (res.spaceId !== undefined && res.spaceId !== null) {
        output.spaceId = res.spaceId;
      }
      if (res.selectors !== undefined) {
        output.selectors = res.selectors;
      }
      if (res.screenshotPath) {
        output.screenshotPath = res.screenshotPath;
        pruneScreenshots(paths.screenshotsDir, MAX_SCREENSHOTS);
      }
      if (res.error) {
        output.error = String(res.error);
      }

      return { exitCode: 0, output };
    }

    // 2. sidechats
    if (command === 'sidechats') {
      const limitCheck = parseIntegerFlag(flags.limit, 'limit', { min: 0 });
      if (!limitCheck.ok) {
        return { exitCode: 1, output: formatErrorOutput(limitCheck.error) };
      }

      const missing = ensureEgoAvailable();
      if (missing) return missing;

      const state = loadState(paths.statePath);
      const res = await runAction(
        'sidechats',
        {
          limit: limitCheck.value ?? null,
          museUrl: MUSE_URL,
        },
        {
          egoPath,
          jobsDir: paths.jobsDir,
          timeoutMs: MIN_BRIDGE_TIMEOUT_MS,
        },
      );

      if (res.ok === false && res.status === STATUSES.ERROR) {
        return { exitCode: 1, output: formatErrorOutput(res.error || 'Failed to list sidechats') };
      }

      const sidechats = mergeSidechatLists(state, res.sidechats, limitCheck.value);
      saveState(paths.statePath, state);

      return {
        exitCode: 0,
        output: {
          ok: true,
          sidechats,
        },
      };
    }

    // 3. send
    if (command === 'send') {
      if (!flags.input || typeof flags.input !== 'string') {
        return {
          exitCode: 1,
          output: formatErrorOutput('send requires --input <utf8.json>'),
        };
      }

      const inputPath = path.resolve(flags.input);
      let rawJson;
      try {
        const text = readFileFn(inputPath, 'utf8');
        rawJson = JSON.parse(text);
      } catch (err) {
        return {
          exitCode: 1,
          output: formatErrorOutput(`Failed to read/parse --input "${inputPath}": ${err.message}`),
        };
      }

      if (rawJson && typeof rawJson === 'object' && !Array.isArray(rawJson)) {
        if (flags.force === true) rawJson.force = true;
        if (flags.screenshot === true) rawJson.screenshotOnDone = true;
      }

      const validation = validateSendInput(rawJson, {
        checkFilesExist: deps.checkFilesExist ?? true,
      });
      if (!validation.ok) {
        return {
          exitCode: 1,
          output: formatErrorOutput(validation.errors.join('; ')),
        };
      }

      const input = validation.value;
      const missing = ensureEgoAvailable();
      if (missing) return missing;

      const state = loadState(paths.statePath);
      const activeTask = getActiveTask(state);

      // Local single-slot pre-check before spawning browser
      const localCheck = evaluatePreSendCheck({
        isLoggedIn: true,
        statusText: '',
        isGenerating: false,
        pendingApprovals: [],
        force: input.force,
        activeTask,
      });
      if (!localCheck.allowed) {
        const activeSidechat = activeTask?.sidechatId
          ? getSidechat(state, activeTask.sidechatId)
          : null;
        return {
          exitCode: 0,
          output: buildResult({
            ok: true,
            status: localCheck.status,
            spaceId: activeTask?.spaceId ?? null,
            sidechat: stripInternalSidechatFields(
              activeSidechat ??
                (activeTask?.sidechatId
                  ? {
                      id: activeTask.sidechatId,
                      title: activeTask.title ?? null,
                      url: activeTask.url ?? null,
                    }
                  : null),
            ),
            reply: '',
            links: [],
            activity: [],
            approvals: [],
            screenshotPath: null,
            elapsedMs: (deps.now ?? Date.now)() - startedAt,
            reason: localCheck.reason,
          }),
        };
      }

      const targetSidechat = input.sidechatId ? findSidechat(state, input.sidechatId) : null;
      const prompt = buildMusePrompt({
        message: input.message,
        safetyMode: input.safetyMode,
        raw: input.raw,
        files: input.files,
      });

      const res = await runAction(
        'send',
        {
          prompt,
          rawMessage: input.message,
          files: input.files,
          safetyMode: input.safetyMode,
          sidechatId: input.sidechatId,
          sidechatTitleHint: input.sidechatTitleHint,
          targetSidechat,
          useMainChat: input.useMainChat,
          waitMs: input.waitMs,
          screenshotOnDone: input.screenshotOnDone,
          force: input.force,
          pollIntervalMs: POLL_INTERVAL_MS,
          stableSamples: STABLE_SAMPLES,
          screenshotsDir: paths.screenshotsDir,
          museUrl: MUSE_URL,
        },
        {
          egoPath,
          jobsDir: paths.jobsDir,
          timeoutMs: computeBridgeTimeout(input.waitMs),
        },
      );

      persistActionOutcome(state, paths.statePath, res, {
        fallbackSidechatId: input.sidechatId,
      });
      pruneScreenshots(paths.screenshotsDir, MAX_SCREENSHOTS);

      const elapsedMs = (deps.now ?? Date.now)() - startedAt;
      const output = normalizeTaskResponse(res, elapsedMs);
      return {
        exitCode: output.status === STATUSES.ERROR ? 1 : 0,
        output,
      };
    }

    // 4. poll
    if (command === 'poll') {
      const spaceCheck = parseIntegerFlag(flags['space-id'], 'space-id', { min: 1 });
      if (!spaceCheck.ok) {
        return { exitCode: 1, output: formatErrorOutput(spaceCheck.error) };
      }
      const waitCheck = parseIntegerFlag(flags['wait-ms'], 'wait-ms', { min: 0 });
      if (!waitCheck.ok) {
        return { exitCode: 1, output: formatErrorOutput(waitCheck.error) };
      }

      const state = loadState(paths.statePath);
      const activeTask = getActiveTask(state, { includeStale: true });
      const spaceId =
        spaceCheck.value ??
        (!flags.sidechat ? (activeTask?.spaceId ?? null) : null);
      const sidechatQuery =
        typeof flags.sidechat === 'string' && flags.sidechat.trim()
          ? flags.sidechat.trim()
          : null;

      if (spaceId === null && !sidechatQuery) {
        return {
          exitCode: 1,
          output: formatErrorOutput('poll requires --space-id <N> or --sidechat <id>'),
        };
      }

      const missing = ensureEgoAvailable();
      if (missing) return missing;

      const targetSidechat = resolveTargetSidechat(state, { sidechatQuery, spaceId });

      // Never run a post-send poll loop against main chat with baselineCount=0 if send was blocked in preCheck!
      const isPreSendBlocked =
        activeTask &&
        (activeTask.spaceId === spaceId || spaceId === null) &&
        (activeTask.phase === 'pre_send' ||
          (!activeTask.sidechatId && !targetSidechat && !sidechatQuery));
      if (isPreSendBlocked) {
        clearActiveTask(state, { spaceId: activeTask.spaceId });
        saveState(paths.statePath, state);
        return {
          exitCode: 0,
          output: buildResult({
            ok: true,
            status: STATUSES.STOPPED,
            spaceId,
            sidechat: null,
            reply: '',
            links: [],
            activity: [],
            approvals: [],
            screenshotPath: null,
            elapsedMs: (deps.now ?? Date.now)() - startedAt,
            reason:
              '上一次发送在 preCheck 阶段被拦截，任务尚未提交到旁聊。请先关闭旧空间（close --space-id ' +
              `${spaceId ?? activeTask.spaceId}) 或确认审批已解除后，重新执行 send 提交任务。`,
          }),
        };
      }

      const waitMs = waitCheck.value ?? DEFAULT_WAIT_MS;

      const res = await runAction(
        'poll',
        {
          spaceId: spaceId ?? targetSidechat?.spaceId ?? null,
          targetSidechat,
          baselineCount: targetSidechat?.baselineCount ?? 0,
          baselineLastHash: targetSidechat?.baselineLastHash ?? null,
          waitMs,
          screenshotOnDone: Boolean(flags.screenshot),
          pollIntervalMs: POLL_INTERVAL_MS,
          stableSamples: STABLE_SAMPLES,
          screenshotsDir: paths.screenshotsDir,
          museUrl: MUSE_URL,
        },
        {
          egoPath,
          jobsDir: paths.jobsDir,
          timeoutMs: computeBridgeTimeout(waitMs),
        },
      );

      persistActionOutcome(state, paths.statePath, res, {
        fallbackSidechatId: targetSidechat?.id ?? sidechatQuery,
      });
      pruneScreenshots(paths.screenshotsDir, MAX_SCREENSHOTS);

      const elapsedMs = (deps.now ?? Date.now)() - startedAt;
      const output = normalizeTaskResponse(res, elapsedMs);
      return {
        exitCode: output.status === STATUSES.ERROR ? 1 : 0,
        output,
      };
    }

    // 5. resume
    if (command === 'resume') {
      const spaceCheck = parseIntegerFlag(flags['space-id'], 'space-id', { min: 1 });
      if (!spaceCheck.ok) {
        return { exitCode: 1, output: formatErrorOutput(spaceCheck.error) };
      }
      const waitCheck = parseIntegerFlag(flags['wait-ms'], 'wait-ms', { min: 0 });
      if (!waitCheck.ok) {
        return { exitCode: 1, output: formatErrorOutput(waitCheck.error) };
      }

      const state = loadState(paths.statePath);
      const activeTask = getActiveTask(state, { includeStale: true });
      const spaceId = spaceCheck.value ?? activeTask?.spaceId ?? null;
      const sidechatQuery =
        typeof flags.sidechat === 'string' && flags.sidechat.trim()
          ? flags.sidechat.trim()
          : null;

      if (spaceId === null && !sidechatQuery) {
        return {
          exitCode: 1,
          output: formatErrorOutput('resume requires --space-id <N>'),
        };
      }

      const missing = ensureEgoAvailable();
      if (missing) return missing;

      const targetSidechat = resolveTargetSidechat(state, { sidechatQuery, spaceId });

      // Never run a post-send poll loop against main chat with baselineCount=0 if send was blocked in preCheck!
      const isPreSendBlocked =
        activeTask &&
        (activeTask.spaceId === spaceId || spaceId === null) &&
        (activeTask.phase === 'pre_send' ||
          (!activeTask.sidechatId && !targetSidechat && !sidechatQuery));
      if (isPreSendBlocked) {
        clearActiveTask(state, { spaceId: activeTask.spaceId });
        saveState(paths.statePath, state);
        return {
          exitCode: 0,
          output: buildResult({
            ok: true,
            status: STATUSES.STOPPED,
            spaceId,
            sidechat: null,
            reply: '',
            links: [],
            activity: [],
            approvals: [],
            screenshotPath: null,
            elapsedMs: (deps.now ?? Date.now)() - startedAt,
            reason:
              '上一次发送在 preCheck 阶段被拦截，任务尚未提交到旁聊。请先关闭旧空间（close --space-id ' +
              `${spaceId ?? activeTask.spaceId}) 或确认审批已解除后，重新执行 send 提交任务。`,
          }),
        };
      }

      const waitMs = waitCheck.value ?? DEFAULT_WAIT_MS;

      const res = await runAction(
        'resume',
        {
          spaceId,
          targetSidechat,
          baselineCount: targetSidechat?.baselineCount ?? 0,
          baselineLastHash: targetSidechat?.baselineLastHash ?? null,
          waitMs,
          screenshotOnDone: Boolean(flags.screenshot),
          pollIntervalMs: POLL_INTERVAL_MS,
          stableSamples: STABLE_SAMPLES,
          screenshotsDir: paths.screenshotsDir,
          museUrl: MUSE_URL,
        },
        {
          egoPath,
          jobsDir: paths.jobsDir,
          timeoutMs: computeBridgeTimeout(waitMs),
        },
      );

      persistActionOutcome(state, paths.statePath, res, {
        fallbackSidechatId: targetSidechat?.id ?? sidechatQuery,
      });
      pruneScreenshots(paths.screenshotsDir, MAX_SCREENSHOTS);

      const elapsedMs = (deps.now ?? Date.now)() - startedAt;
      const output = normalizeTaskResponse(res, elapsedMs);
      return {
        exitCode: output.status === STATUSES.ERROR ? 1 : 0,
        output,
      };
    }

    // 6. stop
    if (command === 'stop') {
      const spaceCheck = parseIntegerFlag(flags['space-id'], 'space-id', { min: 1 });
      if (!spaceCheck.ok) {
        return { exitCode: 1, output: formatErrorOutput(spaceCheck.error) };
      }
      const waitCheck = parseIntegerFlag(flags['wait-ms'], 'wait-ms', { min: 0 });
      if (!waitCheck.ok) {
        return { exitCode: 1, output: formatErrorOutput(waitCheck.error) };
      }

      const state = loadState(paths.statePath);
      const activeTask = getActiveTask(state, { includeStale: true });
      const spaceId =
        spaceCheck.value ??
        (!flags.sidechat ? (activeTask?.spaceId ?? null) : null);
      const sidechatQuery =
        typeof flags.sidechat === 'string' && flags.sidechat.trim()
          ? flags.sidechat.trim()
          : null;

      if (spaceId === null && !sidechatQuery) {
        return {
          exitCode: 1,
          output: formatErrorOutput('stop requires --space-id <N> or --sidechat <id>'),
        };
      }

      const missing = ensureEgoAvailable();
      if (missing) return missing;

      const targetSidechat = resolveTargetSidechat(state, { sidechatQuery, spaceId });
      const waitMs = waitCheck.value ?? DEFAULT_STOP_WAIT_MS;

      const res = await runAction(
        'stop',
        {
          spaceId: spaceId ?? targetSidechat?.spaceId ?? null,
          targetSidechat,
          stopInstruction: STOP_INSTRUCTION,
          waitMs,
          pollIntervalMs: POLL_INTERVAL_MS,
          screenshotsDir: paths.screenshotsDir,
          museUrl: MUSE_URL,
        },
        {
          egoPath,
          jobsDir: paths.jobsDir,
          timeoutMs: computeBridgeTimeout(waitMs),
        },
      );

      persistActionOutcome(state, paths.statePath, res, {
        fallbackSidechatId: targetSidechat?.id ?? sidechatQuery,
      });
      pruneScreenshots(paths.screenshotsDir, MAX_SCREENSHOTS);

      const elapsedMs = (deps.now ?? Date.now)() - startedAt;
      const output = normalizeTaskResponse(res, elapsedMs);
      return {
        exitCode: output.status === STATUSES.ERROR ? 1 : 0,
        output,
      };
    }

    // 7. close
    if (command === 'close') {
      const spaceCheck = parseIntegerFlag(flags['space-id'], 'space-id', { min: 1 });
      if (!spaceCheck.ok) {
        return { exitCode: 1, output: formatErrorOutput(spaceCheck.error) };
      }

      const closeAll = Boolean(flags.all);
      const keepState = Boolean(flags['keep-state']);

      if (!closeAll && spaceCheck.value === undefined) {
        return {
          exitCode: 1,
          output: formatErrorOutput('close requires --space-id <N> or --all'),
        };
      }

      const missing = ensureEgoAvailable();
      if (missing) return missing;

      const state = loadState(paths.statePath);
      const knownSpaceIds = collectKnownSpaceIds(state);

      const res = await runAction(
        'close',
        {
          spaceId: spaceCheck.value ?? null,
          all: closeAll,
          knownSpaceIds,
        },
        {
          egoPath,
          jobsDir: paths.jobsDir,
          timeoutMs: MIN_BRIDGE_TIMEOUT_MS,
        },
      );

      if (res.ok === false && res.status === STATUSES.ERROR) {
        return {
          exitCode: 1,
          output: formatErrorOutput(res.error || 'Failed to close TaskSpace'),
        };
      }

      const closedSpaceIds = Array.isArray(res.closedSpaceIds) ? res.closedSpaceIds : [];
      const closedSet = new Set(closedSpaceIds);

      if (closeAll) {
        clearActiveTask(state);
        for (const item of listSidechats(state)) {
          if (item.spaceId !== null) {
            const isTransient =
              item.status === STATUSES.RUNNING ||
              item.status === STATUSES.NEEDS_APPROVAL ||
              item.status === STATUSES.NEEDS_LOGIN;
            upsertSidechat(state, {
              id: item.id,
              spaceId: null,
              status: keepState ? item.status : isTransient ? 'closed' : item.status,
            });
          }
        }
      } else if (spaceCheck.value !== undefined) {
        clearActiveTask(state, { spaceId: spaceCheck.value });
        for (const item of listSidechats(state)) {
          if (item.spaceId === spaceCheck.value || closedSet.has(item.spaceId)) {
            const isTransient =
              item.status === STATUSES.RUNNING ||
              item.status === STATUSES.NEEDS_APPROVAL ||
              item.status === STATUSES.NEEDS_LOGIN;
            upsertSidechat(state, {
              id: item.id,
              spaceId: null,
              status: keepState ? item.status : isTransient ? 'closed' : item.status,
            });
          }
        }
      }

      saveState(paths.statePath, state);

      return {
        exitCode: 0,
        output: {
          ok: true,
          closedSpaceIds,
        },
      };
    }

    return {
      exitCode: 1,
      output: formatErrorOutput(`Unhandled subcommand: ${command}`),
    };
  } catch (err) {
    return {
      exitCode: 1,
      output: formatErrorOutput(err?.message || String(err)),
    };
  }
}

async function main() {
  const { exitCode, output } = await runCli(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
  process.exitCode = exitCode;
}

const isEntrypoint = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
})();

if (isEntrypoint) {
  await main();
}
