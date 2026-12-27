import cp from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const DEFAULT_DATA_DIR = path.join(
  os.homedir(),
  '.gemini',
  'antigravity',
  'plugin_data',
  'muse',
);

/**
 * Return ordered fallback binary paths for ego-browser on the given platform.
 *
 * @param {{ platform?: NodeJS.Platform, homedir?: string }} [options]
 * @returns {string[]}
 */
export function getFallbackEgoBrowserPaths({
  platform = process.platform,
  homedir = os.homedir(),
} = {}) {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;

  if (platform === 'win32') {
    return [
      pathMod.join(homedir, '.local', 'share', 'ego', 'active_version_dir', 'ego-browser.exe'),
    ];
  }

  return [
    pathMod.join(homedir, '.local', 'bin', 'ego-browser'),
    '/opt/homebrew/bin/ego-browser',
    '/usr/local/bin/ego-browser',
    pathMod.join(homedir, '.local', 'share', 'ego', 'active_version_dir', 'ego-browser'),
  ];
}

export const FALLBACK_EGO_BROWSER_PATH = getFallbackEgoBrowserPaths()[0];

export const DEFAULT_WAIT_MS = 90000;
export const POLL_INTERVAL_MS = 2500;
export const STABLE_SAMPLES = 2;
export const MAX_SCREENSHOTS = 20;
export const MUSE_URL = 'https://muse.ai/';
export const STALE_LEASE_MS = 1800000;

/**
 * Resolve runtime data paths for state, temporary job files, and screenshots.
 *
 * @param {string} [overrideDataDir]
 * @returns {{ dataDir: string, statePath: string, jobsDir: string, screenshotsDir: string }}
 */
export function getDataPaths(overrideDataDir) {
  const rawDir =
    typeof overrideDataDir === 'string' && overrideDataDir.trim()
      ? overrideDataDir.trim()
      : typeof process.env.MUSE_DATA_DIR === 'string' && process.env.MUSE_DATA_DIR.trim()
        ? process.env.MUSE_DATA_DIR.trim()
        : DEFAULT_DATA_DIR;
  const dataDir = path.resolve(rawDir);
  return {
    dataDir,
    statePath: path.join(dataDir, 'state.json'),
    jobsDir: path.join(dataDir, 'jobs'),
    screenshotsDir: path.join(dataDir, 'screenshots'),
  };
}

function isExecutableCandidate(filePath, existsSync, isWin, usingDefaultExists) {
  if (!filePath || !existsSync(filePath)) {
    return false;
  }
  if (!usingDefaultExists) {
    return true;
  }
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    if (!isWin) {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function pickPreferredCandidate(candidates, existsSync, platform, usingDefaultExists) {
  const isWin = platform === 'win32';
  const cleaned = candidates
    .map((line) => line.trim())
    .filter((line) => isExecutableCandidate(line, existsSync, isWin, usingDefaultExists));

  if (cleaned.length === 0) {
    return null;
  }

  if (isWin) {
    // Prefer real .exe binaries because Node >= 20.12.2 rejects .cmd/.bat with shell: false (EINVAL).
    const exe = cleaned.find((candidate) => /\.exe$/i.test(candidate));
    return exe ?? cleaned[0];
  }

  return cleaned[0];
}

/**
 * Resolve the ego-browser executable path across Windows, macOS, and Linux:
 * 1. EGO_BROWSER_PATH env variable
 * 2. `where.exe ego-browser` (win32) / `which ego-browser` (macOS/Linux)
 * 3. PATH scan
 * 4. Platform fallback locations (`~/.local/share/ego/active_version_dir/ego-browser.exe`
 *    on Windows, `~/.local/bin/ego-browser` etc. on macOS/Linux)
 *
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   existsSync?: (p: string) => boolean,
 *   spawnSync?: typeof cp.spawnSync,
 *   fallbackPath?: string,
 *   platform?: NodeJS.Platform,
 *   homedir?: string,
 * }} [options]
 * @returns {string}
 */
export function resolveEgoBrowserPath(options = {}) {
  const {
    env = process.env,
    existsSync = fs.existsSync,
    spawnSync = cp.spawnSync,
    platform = process.platform,
    homedir = os.homedir(),
    fallbackPath,
  } = options;

  const isWin = platform === 'win32';
  const pathMod = isWin ? path.win32 : path.posix;
  const delimiter = isWin ? ';' : ':';
  const usingDefaultExists = options.existsSync === undefined;
  const binNames = isWin
    ? ['ego-browser.exe', 'ego-browser']
    : ['ego-browser'];

  const envPath = typeof env?.EGO_BROWSER_PATH === 'string' ? env.EGO_BROWSER_PATH.trim() : '';
  if (envPath) {
    return envPath;
  }

  const lookupCmd = isWin ? 'where.exe' : 'which';
  try {
    const lookupResult = spawnSync(lookupCmd, ['ego-browser'], {
      env,
      encoding: 'utf8',
      windowsHide: true,
    });
    if (lookupResult && lookupResult.status === 0 && typeof lookupResult.stdout === 'string') {
      const found = pickPreferredCandidate(
        lookupResult.stdout.split(/\r?\n/),
        existsSync,
        platform,
        usingDefaultExists,
      );
      if (found) {
        return found;
      }
    }
  } catch {
    // Ignore spawn errors and fall through to PATH scan / fallback.
  }

  const rawPath = env?.PATH || env?.Path || '';
  if (typeof rawPath === 'string' && rawPath.trim()) {
    const dirs = rawPath
      .split(delimiter)
      .map((entry) => entry.trim().replace(/^"|"$/g, ''))
      .filter(Boolean);
    for (const dir of dirs) {
      for (const binName of binNames) {
        const candidate = pathMod.join(dir, binName);
        if (isExecutableCandidate(candidate, existsSync, isWin, usingDefaultExists)) {
          return candidate;
        }
      }
    }
  }

  if (fallbackPath) {
    return fallbackPath;
  }

  const fallbacks = getFallbackEgoBrowserPaths({ platform, homedir });
  const existingFallback = fallbacks.find((candidate) =>
    isExecutableCandidate(candidate, existsSync, isWin, usingDefaultExists),
  );
  return existingFallback ?? fallbacks[0];
}
