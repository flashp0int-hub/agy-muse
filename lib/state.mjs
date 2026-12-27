import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { MAX_SCREENSHOTS, STALE_LEASE_MS } from './config.mjs';

export const STATE_VERSION = 1;

/**
 * Create a fresh, empty runtime state object.
 *
 * @returns {{ version: number, activeTask: null, sidechats: Record<string, object> }}
 */
export function createEmptyState() {
  return {
    version: STATE_VERSION,
    activeTask: null,
    sidechats: {},
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeIsoTimestamp(value, fallbackIso) {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return fallbackIso;
}

function normalizeActiveTask(raw) {
  if (!isPlainObject(raw)) {
    return null;
  }
  const updatedAt = normalizeIsoTimestamp(raw.updatedAt, null);
  const startedAt = normalizeIsoTimestamp(raw.startedAt, updatedAt);
  return {
    spaceId: raw.spaceId ?? null,
    sidechatId: typeof raw.sidechatId === 'string' && raw.sidechatId.trim() ? raw.sidechatId.trim() : null,
    status: typeof raw.status === 'string' && raw.status.trim() ? raw.status.trim() : 'running',
    title: typeof raw.title === 'string' ? raw.title : null,
    url: typeof raw.url === 'string' ? raw.url : null,
    startedAt,
    updatedAt,
  };
}

function normalizeSidechatRecord(fallbackId, raw) {
  if (!isPlainObject(raw)) {
    return null;
  }
  const rawId = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : String(fallbackId ?? '').trim();
  if (!rawId) {
    return null;
  }
  return {
    id: rawId,
    title: typeof raw.title === 'string' ? raw.title : null,
    url: typeof raw.url === 'string' ? raw.url : null,
    baselineCount:
      typeof raw.baselineCount === 'number' && Number.isInteger(raw.baselineCount) && raw.baselineCount >= 0
        ? raw.baselineCount
        : 0,
    baselineLastHash: typeof raw.baselineLastHash === 'string' ? raw.baselineLastHash : null,
    status: typeof raw.status === 'string' && raw.status.trim() ? raw.status.trim() : 'idle',
    spaceId: raw.spaceId ?? null,
    updatedAt: normalizeIsoTimestamp(raw.updatedAt, new Date(0).toISOString()),
  };
}

function normalizeState(raw) {
  if (!isPlainObject(raw)) {
    return createEmptyState();
  }
  const sidechats = {};
  if (isPlainObject(raw.sidechats)) {
    for (const [key, entry] of Object.entries(raw.sidechats)) {
      const normalized = normalizeSidechatRecord(key, entry);
      if (normalized) {
        sidechats[normalized.id] = normalized;
      }
    }
  } else if (Array.isArray(raw.sidechats)) {
    for (const entry of raw.sidechats) {
      const normalized = normalizeSidechatRecord('', entry);
      if (normalized) {
        sidechats[normalized.id] = normalized;
      }
    }
  }

  return {
    version: STATE_VERSION,
    activeTask: normalizeActiveTask(raw.activeTask),
    sidechats,
  };
}

/**
 * Load state.json safely; falls back to an empty state on missing, empty, or corrupt files.
 *
 * @param {string} statePath
 * @returns {{ version: number, activeTask: object | null, sidechats: Record<string, object> }}
 */
export function loadState(statePath) {
  if (typeof statePath !== 'string' || !statePath.trim()) {
    return createEmptyState();
  }
  try {
    const raw = fs.readFileSync(statePath, 'utf8');
    if (!raw || !raw.trim()) {
      return createEmptyState();
    }
    const parsed = JSON.parse(raw);
    return normalizeState(parsed);
  } catch {
    return createEmptyState();
  }
}

/**
 * Atomically write state.json via unique sibling temp file + rename, auto-creating parent dirs.
 *
 * @param {string} statePath
 * @param {object} state
 * @returns {{ version: number, activeTask: object | null, sidechats: Record<string, object> }}
 */
export function saveState(statePath, state) {
  if (typeof statePath !== 'string' || !statePath.trim()) {
    throw new TypeError('statePath must be a non-empty string');
  }
  const normalized = normalizeState(state);
  const dir = path.dirname(statePath);
  fs.mkdirSync(dir, { recursive: true });

  const tmpPath = `${statePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const serialized = `${JSON.stringify(normalized, null, 2)}\n`;

  try {
    fs.writeFileSync(tmpPath, serialized, 'utf8');
    try {
      fs.renameSync(tmpPath, statePath);
    } catch (err) {
      // Windows antivirus/indexer can transiently lock replacement target.
      if (err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES')) {
        fs.copyFileSync(tmpPath, statePath);
        fs.unlinkSync(tmpPath);
      } else {
        throw err;
      }
    }
    return normalized;
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Ignore best-effort temp cleanup failure.
    }
    throw err;
  }
}

/**
 * Determine whether an active task lease is missing, malformed, or past its staleness threshold.
 *
 * @param {object | null} activeTask
 * @param {number | { now?: number | Date, staleMs?: number }} [optionsOrStaleMs]
 * @returns {boolean}
 */
export function isLeaseStale(activeTask, optionsOrStaleMs = {}) {
  if (!isPlainObject(activeTask)) {
    return true;
  }

  let now = Date.now();
  let staleMs = STALE_LEASE_MS;
  if (typeof optionsOrStaleMs === 'number') {
    staleMs = optionsOrStaleMs;
  } else if (isPlainObject(optionsOrStaleMs)) {
    if (optionsOrStaleMs.now !== undefined) {
      now = optionsOrStaleMs.now instanceof Date ? optionsOrStaleMs.now.getTime() : Number(optionsOrStaleMs.now);
    }
    if (optionsOrStaleMs.staleMs !== undefined) {
      staleMs = Number(optionsOrStaleMs.staleMs);
    }
  }

  const updatedMs =
    typeof activeTask.updatedAt === 'number'
      ? activeTask.updatedAt
      : typeof activeTask.updatedAt === 'string'
        ? Date.parse(activeTask.updatedAt)
        : Number.NaN;

  if (!Number.isFinite(updatedMs) || !Number.isFinite(now) || !Number.isFinite(staleMs)) {
    return true;
  }

  return now - updatedMs >= staleMs;
}

/**
 * Return the active single-slot task lease if present (and non-stale by default).
 *
 * @param {object} state
 * @param {{ includeStale?: boolean, now?: number | Date, staleMs?: number }} [options]
 * @returns {object | null}
 */
export function getActiveTask(state, options = {}) {
  const { includeStale = false, now = Date.now(), staleMs = STALE_LEASE_MS } = options;
  if (!isPlainObject(state) || !isPlainObject(state.activeTask)) {
    return null;
  }
  if (!includeStale && isLeaseStale(state.activeTask, { now, staleMs })) {
    return null;
  }
  return state.activeTask;
}

/**
 * Set or refresh the single-slot active task lease on `state`.
 *
 * @param {object} state
 * @param {object} task
 * @param {{ now?: Date | number }} [options]
 * @returns {object}
 */
export function setActiveTask(state, task, options = {}) {
  if (!isPlainObject(state)) {
    throw new TypeError('state must be an object');
  }
  if (!isPlainObject(task)) {
    throw new TypeError('task must be an object');
  }
  const isoNow = normalizeIsoTimestamp(options.now ?? new Date(), new Date().toISOString());
  const lease = {
    spaceId: task.spaceId ?? null,
    sidechatId: typeof task.sidechatId === 'string' && task.sidechatId.trim() ? task.sidechatId.trim() : null,
    status: typeof task.status === 'string' && task.status.trim() ? task.status.trim() : 'running',
    title: typeof task.title === 'string' ? task.title : null,
    url: typeof task.url === 'string' ? task.url : null,
    startedAt: normalizeIsoTimestamp(task.startedAt, isoNow),
    updatedAt: normalizeIsoTimestamp(task.updatedAt, isoNow),
  };
  state.activeTask = lease;
  return lease;
}

/**
 * Clear the active task lease (optionally only when matching spaceId and/or sidechatId).
 *
 * @param {object} state
 * @param {{ spaceId?: string | number | null, sidechatId?: string | null }} [filter]
 * @returns {boolean}
 */
export function clearActiveTask(state, filter = {}) {
  if (!isPlainObject(state) || !isPlainObject(state.activeTask)) {
    return false;
  }
  const { spaceId, sidechatId } = isPlainObject(filter) ? filter : {};
  if (spaceId !== undefined && state.activeTask.spaceId !== spaceId) {
    return false;
  }
  if (sidechatId !== undefined && state.activeTask.sidechatId !== sidechatId) {
    return false;
  }
  state.activeTask = null;
  return true;
}

/**
 * Insert or update a sidechat record while preserving unspecified cold-reattach fields.
 *
 * @param {object} state
 * @param {{ id: string, title?: string | null, url?: string | null, baselineCount?: number, baselineLastHash?: string | null, status?: string, spaceId?: string | number | null, updatedAt?: string | number | Date }} patch
 * @param {{ now?: Date | number }} [options]
 * @returns {object}
 */
export function upsertSidechat(state, patch, options = {}) {
  if (!isPlainObject(state)) {
    throw new TypeError('state must be an object');
  }
  if (!isPlainObject(patch) || typeof patch.id !== 'string' || !patch.id.trim()) {
    throw new TypeError('patch.id must be a non-empty string');
  }

  if (!isPlainObject(state.sidechats)) {
    state.sidechats = {};
  }

  const id = patch.id.trim();
  const existing = isPlainObject(state.sidechats[id]) ? state.sidechats[id] : {};
  const isoNow = normalizeIsoTimestamp(options.now ?? new Date(), new Date().toISOString());

  const record = {
    id,
    title: patch.title !== undefined ? patch.title : (existing.title ?? null),
    url: patch.url !== undefined ? patch.url : (existing.url ?? null),
    baselineCount:
      patch.baselineCount !== undefined
        ? patch.baselineCount
        : (typeof existing.baselineCount === 'number' ? existing.baselineCount : 0),
    baselineLastHash:
      patch.baselineLastHash !== undefined
        ? patch.baselineLastHash
        : (existing.baselineLastHash ?? null),
    status: patch.status !== undefined ? patch.status : (existing.status ?? 'idle'),
    spaceId: patch.spaceId !== undefined ? patch.spaceId : (existing.spaceId ?? null),
    updatedAt: normalizeIsoTimestamp(patch.updatedAt, isoNow),
  };

  state.sidechats[id] = record;
  return record;
}

/**
 * Get a sidechat record by exact id.
 *
 * @param {object} state
 * @param {string} id
 * @returns {object | null}
 */
export function getSidechat(state, id) {
  if (!isPlainObject(state) || !isPlainObject(state.sidechats) || typeof id !== 'string') {
    return null;
  }
  const key = id.trim();
  if (!key) {
    return null;
  }
  return state.sidechats[key] ?? null;
}

/**
 * List sidechats sorted newest-first by updatedAt.
 *
 * @param {object} state
 * @param {{ limit?: number }} [options]
 * @returns {object[]}
 */
export function listSidechats(state, options = {}) {
  if (!isPlainObject(state) || !isPlainObject(state.sidechats)) {
    return [];
  }
  const items = Object.values(state.sidechats).filter(isPlainObject);
  items.sort((a, b) => {
    const timeDiff = (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
    if (timeDiff !== 0) {
      return timeDiff;
    }
    return String(a.id).localeCompare(String(b.id));
  });

  const { limit } = isPlainObject(options) ? options : {};
  if (typeof limit === 'number' && Number.isInteger(limit) && limit >= 0) {
    return items.slice(0, limit);
  }
  return items;
}

function normalizeUrlForMatch(url) {
  return String(url ?? '').trim().replace(/\/+$/, '').toLowerCase();
}

/**
 * Find a sidechat by id, url, or title (exact then case-insensitive substring, preferring newest).
 *
 * @param {object} state
 * @param {string | { id?: string, url?: string, title?: string }} query
 * @returns {object | null}
 */
export function findSidechat(state, query) {
  if (!isPlainObject(state) || !isPlainObject(state.sidechats) || query == null) {
    return null;
  }

  const ordered = listSidechats(state);
  if (ordered.length === 0) {
    return null;
  }

  if (typeof query === 'string') {
    const needle = query.trim();
    if (!needle) {
      return null;
    }
    const direct = getSidechat(state, needle);
    if (direct) {
      return direct;
    }
    const normalizedNeedleUrl = normalizeUrlForMatch(needle);
    const byUrl = ordered.find((item) => item.url && normalizeUrlForMatch(item.url) === normalizedNeedleUrl);
    if (byUrl) {
      return byUrl;
    }
    const lowerNeedle = needle.toLowerCase();
    const byExactTitle = ordered.find(
      (item) => typeof item.title === 'string' && item.title.trim().toLowerCase() === lowerNeedle,
    );
    if (byExactTitle) {
      return byExactTitle;
    }
    return (
      ordered.find((item) => typeof item.title === 'string' && item.title.toLowerCase().includes(lowerNeedle)) ?? null
    );
  }

  if (isPlainObject(query)) {
    if (typeof query.id === 'string' && query.id.trim()) {
      const direct = getSidechat(state, query.id);
      if (direct) {
        return direct;
      }
    }
    if (typeof query.url === 'string' && query.url.trim()) {
      const normalizedUrl = normalizeUrlForMatch(query.url);
      const byUrl = ordered.find((item) => item.url && normalizeUrlForMatch(item.url) === normalizedUrl);
      if (byUrl) {
        return byUrl;
      }
    }
    if (typeof query.title === 'string' && query.title.trim()) {
      const lowerTitle = query.title.trim().toLowerCase();
      const byExactTitle = ordered.find(
        (item) => typeof item.title === 'string' && item.title.trim().toLowerCase() === lowerTitle,
      );
      if (byExactTitle) {
        return byExactTitle;
      }
      return (
        ordered.find((item) => typeof item.title === 'string' && item.title.toLowerCase().includes(lowerTitle)) ?? null
      );
    }
  }

  return null;
}

/**
 * Keep the newest `maxKeep` regular files in `screenshotsDir` and delete older files.
 *
 * @param {string} screenshotsDir
 * @param {number} [maxKeep=20]
 * @returns {{ kept: string[], deleted: string[] }}
 */
export function pruneScreenshots(screenshotsDir, maxKeep = MAX_SCREENSHOTS) {
  if (typeof screenshotsDir !== 'string' || !screenshotsDir.trim() || !fs.existsSync(screenshotsDir)) {
    return { kept: [], deleted: [] };
  }

  const keepCount = Number.isFinite(maxKeep) ? Math.max(0, Math.floor(maxKeep)) : MAX_SCREENSHOTS;
  const entries = fs.readdirSync(screenshotsDir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    const fullPath = path.join(screenshotsDir, entry.name);
    try {
      const stat = fs.statSync(fullPath);
      files.push({ name: entry.name, fullPath, mtimeMs: stat.mtimeMs });
    } catch {
      // File may have been removed concurrently; skip.
    }
  }

  files.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));

  const kept = files.slice(0, keepCount).map((f) => f.fullPath);
  const toDelete = files.slice(keepCount);
  const deleted = [];

  for (const item of toDelete) {
    try {
      fs.unlinkSync(item.fullPath);
      deleted.push(item.fullPath);
    } catch {
      // Ignore unlink errors on files already gone.
    }
  }

  return { kept, deleted };
}
