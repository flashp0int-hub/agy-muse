import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ACTIONS_MODULE_PATH = path.resolve(THIS_DIR, 'ego-actions.mjs');
export const DEFAULT_BRIDGE_TIMEOUT_MS = 150_000;

/**
 * Create a structured Error for bridge/process transport failures.
 */
export function createBridgeError(message, details = {}) {
  const err = new Error(message);
  err.name = 'EgoBridgeError';
  if (details.code) err.code = details.code;
  if (details.exitCode !== undefined) err.exitCode = details.exitCode;
  if (details.signal !== undefined) err.signal = details.signal;
  if (details.stdout !== undefined) err.stdout = details.stdout;
  if (details.stderr !== undefined) err.stderr = details.stderr;
  if (details.cause !== undefined) err.cause = details.cause;
  return err;
}

/**
 * Build the UTF-8 ESM bootstrap runner executed inside `ego-browser nodejs`.
 */
export function buildRunnerSource(actionsModulePath, jobPath, resultPath) {
  const actionsUrl = pathToFileURL(path.resolve(actionsModulePath)).href;
  return [
    `import { executeEgoJob } from ${JSON.stringify(actionsUrl)};`,
    `await executeEgoJob(${JSON.stringify(path.resolve(jobPath))}, ${JSON.stringify(path.resolve(resultPath))});`,
    '',
  ].join('\n');
}

function safeUnlink(filePath) {
  try {
    rmSync(filePath, { force: true });
  } catch {
    // Best-effort cleanup; never mask primary outcome.
  }
}

function trimOutput(text, maxLen = 1200) {
  if (!text) return '';
  const str = String(text).trim();
  if (str.length <= maxLen) return str;
  return `${str.slice(0, maxLen)}...[truncated]`;
}

/**
 * Execute an action inside `ego-browser nodejs` via UTF-8 job JSON + ESM runner.
 *
 * @param {string} actionName
 * @param {Record<string, unknown>} payload
 * @param {{
 *   egoPath?: string,
 *   jobsDir: string,
 *   timeoutMs?: number,
 *   actionsModulePath?: string,
 *   keepJobs?: boolean,
 *   runner?: (cmd: string, args: string[], spawnOpts: object, meta: object) => {
 *     status?: number | null,
 *     signal?: string | null,
 *     stdout?: string,
 *     stderr?: string,
 *     error?: Error
 *   }
 * }} options
 * @returns {Promise<Record<string, unknown>>}
 */
export async function runEgoAction(actionName, payload = {}, options = {}) {
  if (!actionName || typeof actionName !== 'string') {
    throw createBridgeError('runEgoAction requires a non-empty actionName', {
      code: 'EGO_INVALID_ACTION',
    });
  }

  const {
    egoPath,
    jobsDir,
    timeoutMs = DEFAULT_BRIDGE_TIMEOUT_MS,
    actionsModulePath = DEFAULT_ACTIONS_MODULE_PATH,
    keepJobs = process.env.MUSE_DEBUG_KEEP_JOBS === '1',
    runner,
  } = options;

  if (!jobsDir || typeof jobsDir !== 'string') {
    throw createBridgeError('runEgoAction requires a valid jobsDir path', {
      code: 'EGO_INVALID_OPTIONS',
    });
  }

  if (!runner && (!egoPath || typeof egoPath !== 'string')) {
    throw createBridgeError('ego-browser executable path is not configured or not found', {
      code: 'EGO_NOT_FOUND',
    });
  }

  if (!runner && process.platform === 'win32' && /\.(cmd|bat)$/i.test(egoPath.trim())) {
    throw createBridgeError(
      `Unsupported Windows batch wrapper "${egoPath}". Node.js >= 20.12.2 requires a direct executable with shell: false; set EGO_BROWSER_PATH to ego-browser.exe.`,
      { code: 'EGO_UNSUPPORTED_WRAPPER' },
    );
  }

  const resolvedJobsDir = path.resolve(jobsDir);
  mkdirSync(resolvedJobsDir, { recursive: true });

  const jobId = randomUUID();
  const jobPath = path.join(resolvedJobsDir, `job-${jobId}.json`);
  const resultPath = path.join(resolvedJobsDir, `result-${jobId}.json`);
  const runnerPath = path.join(resolvedJobsDir, `run-${jobId}.mjs`);

  const jobEnvelope = {
    jobId,
    action: actionName,
    payload: payload ?? {},
    createdAt: new Date().toISOString(),
  };

  try {
    writeFileSync(jobPath, JSON.stringify(jobEnvelope, null, 2), 'utf8');
    writeFileSync(runnerPath, buildRunnerSource(actionsModulePath, jobPath, resultPath), 'utf8');

    const runnerUrl = pathToFileURL(runnerPath).href;
    // Single-quoted URL avoids double quotes in Windows argv entirely (shell: false).
    const evalExpr = `await import('${runnerUrl.replaceAll("'", "\\'")}')`;
    const args = ['nodejs', '-e', evalExpr];
    const spawnOpts = {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 10 * 1024 * 1024,
    };

    const meta = {
      jobId,
      jobPath,
      resultPath,
      runnerPath,
      actionName,
      payload: jobEnvelope.payload,
    };

    const execResult = runner
      ? await runner(egoPath ?? 'ego-browser', args, spawnOpts, meta)
      : spawnSync(egoPath, args, spawnOpts);

    const stdout = execResult?.stdout ?? '';
    const stderr = execResult?.stderr ?? '';

    if (existsSync(resultPath)) {
      let rawText;
      try {
        rawText = readFileSync(resultPath, 'utf8');
      } catch (readErr) {
        throw createBridgeError(`Failed to read ego action result file: ${readErr.message}`, {
          code: 'EGO_RESULT_READ_FAILED',
          stdout: trimOutput(stdout),
          stderr: trimOutput(stderr),
          cause: readErr,
        });
      }

      try {
        return JSON.parse(rawText);
      } catch (parseErr) {
        throw createBridgeError(`Invalid JSON in ego action result file: ${parseErr.message}`, {
          code: 'EGO_RESULT_PARSE_FAILED',
          stdout: trimOutput(stdout),
          stderr: trimOutput(stderr),
          cause: parseErr,
        });
      }
    }

    if (execResult?.error) {
      const errCode = execResult.error.code;
      if (errCode === 'ETIMEDOUT') {
        throw createBridgeError(
          `ego-browser action "${actionName}" timed out after ${timeoutMs}ms`,
          {
            code: 'EGO_TIMEOUT',
            exitCode: execResult.status ?? null,
            signal: execResult.signal ?? null,
            stdout: trimOutput(stdout),
            stderr: trimOutput(stderr),
            cause: execResult.error,
          },
        );
      }
      if (errCode === 'ENOENT') {
        throw createBridgeError(`ego-browser executable not found at "${egoPath}"`, {
          code: 'EGO_NOT_FOUND',
          cause: execResult.error,
        });
      }
      throw createBridgeError(
        `Failed to launch ego-browser for "${actionName}": ${execResult.error.message}`,
        {
          code: 'EGO_SPAWN_FAILED',
          stdout: trimOutput(stdout),
          stderr: trimOutput(stderr),
          cause: execResult.error,
        },
      );
    }

    if (execResult?.status !== 0) {
      const detail = trimOutput(stderr) || trimOutput(stdout) || 'no output';
      throw createBridgeError(
        `ego-browser action "${actionName}" failed with exit code ${execResult?.status}: ${detail}`,
        {
          code: 'EGO_EXEC_FAILED',
          exitCode: execResult?.status ?? null,
          signal: execResult?.signal ?? null,
          stdout: trimOutput(stdout),
          stderr: trimOutput(stderr),
        },
      );
    }

    const detail = trimOutput(stderr) || trimOutput(stdout) || 'no output';
    throw createBridgeError(
      `ego-browser action "${actionName}" exited 0 without writing result JSON (${detail})`,
      {
        code: 'EGO_NO_RESULT',
        exitCode: 0,
        stdout: trimOutput(stdout),
        stderr: trimOutput(stderr),
      },
    );
  } finally {
    if (!keepJobs) {
      safeUnlink(jobPath);
      safeUnlink(runnerPath);
      safeUnlink(resultPath);
    }
  }
}
