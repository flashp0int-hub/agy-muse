import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildRunnerSource, runEgoAction } from '../lib/ego-bridge.mjs';
import { STOP_INSTRUCTION } from '../lib/prompt-builder.mjs';
import { STATUSES } from '../lib/protocol.mjs';
import { loadState, saveState, setActiveTask, upsertSidechat } from '../lib/state.mjs';
import { parseCliArgs, runCli } from '../scripts/muse.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_SCRIPT_PATH = path.resolve(THIS_DIR, '..', 'scripts', 'muse.mjs');

const tempDirs = [];

function makeTempDir(prefix = 'muse-cli-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('parseCliArgs', () => {
  it('parses all valid subcommands and flags (space & equals forms)', () => {
    const r1 = parseCliArgs(['doctor', '--keep']);
    assert.equal(r1.errors.length, 0);
    assert.equal(r1.command, 'doctor');
    assert.equal(r1.flags.keep, true);

    const r2 = parseCliArgs(['send', '--input=C:/tmp/req.json', '--force', '--screenshot']);
    assert.equal(r2.errors.length, 0);
    assert.equal(r2.command, 'send');
    assert.equal(r2.flags.input, 'C:/tmp/req.json');
    assert.equal(r2.flags.force, true);
    assert.equal(r2.flags.screenshot, true);

    const r3 = parseCliArgs(['poll', '--space-id', '12', '--wait-ms', '45000']);
    assert.equal(r3.errors.length, 0);
    assert.equal(r3.command, 'poll');
    assert.equal(r3.flags['space-id'], '12');
    assert.equal(r3.flags['wait-ms'], '45000');

    const r4 = parseCliArgs(['close', '--all', '--keep-state']);
    assert.equal(r4.errors.length, 0);
    assert.equal(r4.command, 'close');
    assert.equal(r4.flags.all, true);
    assert.equal(r4.flags['keep-state'], true);
  });

  it('reports missing/unknown subcommands and malformed flags', () => {
    const empty = parseCliArgs([]);
    assert.ok(empty.errors.length > 0);

    const unknownCmd = parseCliArgs(['launch']);
    assert.ok(unknownCmd.errors.some((e) => e.includes('Unknown subcommand')));

    const unknownFlag = parseCliArgs(['doctor', '--bogus']);
    assert.ok(unknownFlag.errors.some((e) => e.includes('Unknown flag')));

    const missingVal = parseCliArgs(['send', '--input']);
    assert.ok(missingVal.errors.some((e) => e.includes('Missing value for --input')));
  });
});

describe('ego-bridge runEgoAction & temp job cleanup', () => {
  it('writes UTF-8 job JSON + ESM file:/// runner, parses result, and cleans up temp files', async () => {
    const tmpDir = makeTempDir('muse-bridge-');
    const jobsDir = path.join(tmpDir, 'jobs');
    let observed = null;

    const result = await runEgoAction(
      'send',
      { prompt: '中文测试：小红书草稿', files: ['E:/images/封面.png'] },
      {
        egoPath: 'C:/fake/ego-browser.exe',
        jobsDir,
        timeoutMs: 30_000,
        runner: (cmd, args, spawnOpts, meta) => {
          observed = {
            cmd,
            args,
            spawnOpts,
            jobContent: JSON.parse(fs.readFileSync(meta.jobPath, 'utf8')),
            runnerContent: fs.readFileSync(meta.runnerPath, 'utf8'),
            jobPath: meta.jobPath,
            runnerPath: meta.runnerPath,
            resultPath: meta.resultPath,
          };
          fs.writeFileSync(
            meta.resultPath,
            JSON.stringify({ ok: true, status: 'done', reply: '收到，Muse 旁聊连通正常。' }),
            'utf8',
          );
          return { status: 0, stdout: '', stderr: '' };
        },
      },
    );

    assert.equal(result.ok, true);
    assert.equal(result.status, 'done');
    assert.equal(result.reply, '收到，Muse 旁聊连通正常。');

    // Verify no double quotes in -e arg and valid file:/// import
    assert.equal(observed.cmd, 'C:/fake/ego-browser.exe');
    assert.equal(observed.args[0], 'nodejs');
    assert.equal(observed.args[1], '-e');
    assert.match(observed.args[2], /^await import\('file:\/\/\/.+\.mjs'\)$/);
    assert.equal(observed.args[2].includes('"'), false);
    assert.equal(observed.jobContent.action, 'send');
    assert.equal(observed.jobContent.payload.prompt, '中文测试：小红书草稿');
    assert.match(observed.runnerContent, /import \{ executeEgoJob \} from "file:\/\/\//);

    // Verify all temp files cleaned up in finally
    assert.equal(fs.existsSync(observed.jobPath), false);
    assert.equal(fs.existsSync(observed.runnerPath), false);
    assert.equal(fs.existsSync(observed.resultPath), false);
    assert.deepEqual(fs.readdirSync(jobsDir), []);
  });

  it('cleans up temp files even on runner failure or timeout', async () => {
    const tmpDir = makeTempDir('muse-bridge-err-');
    const jobsDir = path.join(tmpDir, 'jobs');

    await assert.rejects(
      () =>
        runEgoAction(
          'doctor',
          {},
          {
            egoPath: 'C:/fake/ego-browser.exe',
            jobsDir,
            timeoutMs: 1000,
            runner: () => ({
              status: null,
              signal: 'SIGTERM',
              stdout: '',
              stderr: '',
              error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }),
            }),
          },
        ),
      (err) => err.code === 'EGO_TIMEOUT',
    );
    assert.deepEqual(fs.readdirSync(jobsDir), []);

    await assert.rejects(
      () =>
        runEgoAction(
          'doctor',
          {},
          {
            egoPath: 'C:/missing/ego-browser.exe',
            jobsDir,
            runner: () => ({
              status: null,
              error: Object.assign(new Error('ENOENT'), { code: 'ENOENT' }),
            }),
          },
        ),
      (err) => err.code === 'EGO_NOT_FOUND',
    );
    assert.deepEqual(fs.readdirSync(jobsDir), []);
  });

  it('retains temp files when keepJobs: true', async () => {
    const tmpDir = makeTempDir('muse-bridge-keep-');
    const jobsDir = path.join(tmpDir, 'jobs');

    await runEgoAction(
      'doctor',
      {},
      {
        egoPath: 'C:/fake/ego-browser.exe',
        jobsDir,
        keepJobs: true,
        runner: (_cmd, _args, _opts, meta) => {
          fs.writeFileSync(meta.resultPath, JSON.stringify({ ok: true }), 'utf8');
          return { status: 0, stdout: '', stderr: '' };
        },
      },
    );

    const remaining = fs.readdirSync(jobsDir);
    assert.equal(remaining.length, 3);
  });

  it('buildRunnerSource produces valid file:/// ESM import', () => {
    const src = buildRunnerSource(
      'C:\\Users\\demo\\actions.mjs',
      'C:\\Users\\demo\\job.json',
      'C:\\Users\\demo\\result.json',
    );
    assert.match(src, /import \{ executeEgoJob \} from "file:\/\/\//);
    assert.match(src, /await executeEgoJob\(/);
  });

  it('rejects Windows .cmd/.bat wrappers clearly when shell is false', async () => {
    if (process.platform !== 'win32') return;
    const tmpDir = makeTempDir('muse-bridge-cmd-');
    await assert.rejects(
      () =>
        runEgoAction('doctor', {}, { egoPath: 'C:/tools/ego-browser.cmd', jobsDir: path.join(tmpDir, 'jobs') }),
      /EGO_UNSUPPORTED_WRAPPER|Unsupported Windows batch wrapper/,
    );
  });

  it('runCli handles --help without invoking ego-browser and refuses unsafe pre_send resume', async () => {
    const dataDir = makeTempDir('muse-data-presend-');
    const helpRes = await runCli(['doctor', '--help'], {
      dataDir,
      runEgoAction: async () => {
        throw new Error('should not invoke ego-browser on --help');
      },
    });
    assert.equal(helpRes.exitCode, 0);
    assert.equal(helpRes.output.ok, true);
    assert.ok(Array.isArray(helpRes.output.subcommands));

    const badPos = await runCli(['doctor', 'extra-arg'], { dataDir });
    assert.equal(badPos.exitCode, 1);

    const statePath = path.join(dataDir, 'state.json');
    const state = loadState(statePath);
    setActiveTask(state, {
      spaceId: 7,
      sidechatId: null,
      status: STATUSES.NEEDS_APPROVAL,
      phase: 'pre_send',
      title: null,
      url: null,
    });
    saveState(statePath, state);

    const resumeRes = await runCli(['resume', '--space-id', '7'], {
      dataDir,
      egoPath: 'C:/mock/ego-browser.exe',
      runEgoAction: async () => {
        throw new Error('must not poll main chat on pre_send resume');
      },
    });
    assert.equal(resumeRes.exitCode, 0);
    assert.equal(resumeRes.output.status, STATUSES.STOPPED);
    assert.match(resumeRes.output.reason, /preCheck/);
    assert.equal(loadState(statePath).activeTask, null);
  });

  it('does not wipe unrelated activeTask when an older sidechat completes or clears dead lease on error', async () => {
    const dataDir = makeTempDir('muse-data-lease-');
    const statePath = path.join(dataDir, 'state.json');
    const state = loadState(statePath);
    setActiveTask(state, {
      spaceId: 22,
      sidechatId: 'active-thread',
      status: STATUSES.RUNNING,
      phase: 'post_send',
      title: '活跃任务',
      url: 'https://muse.ai/thread/active-thread',
    });
    upsertSidechat(state, {
      id: 'older-thread',
      title: '旧任务',
      url: 'https://muse.ai/thread/older-thread',
      status: STATUSES.RUNNING,
      baselineCount: 0,
      baselineLastHash: null,
      spaceId: null,
    });
    saveState(statePath, state);

    const pollOlder = await runCli(['poll', '--sidechat', 'older-thread'], {
      dataDir,
      egoPath: 'C:/mock/ego-browser.exe',
      runEgoAction: async () => ({
        ok: true,
        status: STATUSES.DONE,
        spaceId: null,
        sidechat: { id: 'older-thread', title: '旧任务', url: 'https://muse.ai/thread/older-thread' },
        reply: '完成',
        links: [],
      }),
    });
    assert.equal(pollOlder.exitCode, 0);
    assert.equal(loadState(statePath).activeTask?.sidechatId, 'active-thread');

    const failActive = await runCli(['poll', '--sidechat', 'active-thread'], {
      dataDir,
      egoPath: 'C:/mock/ego-browser.exe',
      runEgoAction: async () => ({
        ok: false,
        status: STATUSES.ERROR,
        spaceId: null,
        sidechat: { id: 'active-thread', title: '活跃任务', url: 'https://muse.ai/thread/active-thread' },
        error: 'browser crashed',
      }),
    });
    assert.equal(failActive.exitCode, 1);
    assert.equal(loadState(statePath).activeTask, null);
  });
});

describe('runCli input validation and mocked bridge execution across statuses', () => {
  it('doctor returns structured health check and handles missing ego-browser binary', async () => {
    const dataDir = makeTempDir('muse-data-doc-');
    const res = await runCli(['doctor'], {
      dataDir,
      egoPath: 'C:/mock/ego-browser.exe',
      runEgoAction: async (action, payload) => {
        assert.equal(action, 'doctor');
        assert.equal(payload.keep, false);
        return {
          ok: true,
          loggedIn: true,
          agentName: 'MyMuse',
          statusText: '已连接',
          pendingApprovals: [],
          selectorsOk: true,
        };
      },
    });

    assert.equal(res.exitCode, 0);
    assert.equal(res.output.ok, true);
    assert.equal(res.output.loggedIn, true);
    assert.equal(res.output.agentName, 'MyMuse');
    assert.equal(res.output.selectorsOk, true);
    assert.equal(res.output.egoPath, 'C:/mock/ego-browser.exe');

    const missingRes = await runCli(['doctor'], {
      dataDir,
      egoPath: 'C:/does/not/exist/ego-browser.exe',
      existsSync: () => false,
    });
    assert.equal(missingRes.exitCode, 1);
    assert.equal(missingRes.output.ok, false);
    assert.equal(missingRes.output.status, STATUSES.ERROR);
  });

  it('send validates input JSON, upload files, and applies CLI overrides', async () => {
    const dataDir = makeTempDir('muse-data-val-');

    const noInput = await runCli(['send'], { dataDir });
    assert.equal(noInput.exitCode, 1);
    assert.equal(noInput.output.status, STATUSES.ERROR);

    const badJsonPath = path.join(dataDir, 'bad.json');
    fs.writeFileSync(badJsonPath, '{not json', 'utf8');
    const badJson = await runCli(['send', '--input', badJsonPath], { dataDir });
    assert.equal(badJson.exitCode, 1);
    assert.equal(badJson.output.status, STATUSES.ERROR);

    const missingFileInput = path.join(dataDir, 'missing-file.json');
    fs.writeFileSync(
      missingFileInput,
      JSON.stringify({
        message: '发布草稿',
        files: [path.join(dataDir, 'nonexistent.png')],
        safetyMode: 'draft',
      }),
      'utf8',
    );
    const missingFileRes = await runCli(['send', '--input', missingFileInput], { dataDir });
    assert.equal(missingFileRes.exitCode, 1);
    assert.equal(missingFileRes.output.status, STATUSES.ERROR);
    assert.match(missingFileRes.output.error, /does not exist/);

    // Valid send with real attachment + --force + --screenshot
    const coverPath = path.join(dataDir, 'cover.png');
    fs.writeFileSync(coverPath, 'fake-png', 'utf8');
    const validInput = path.join(dataDir, 'req.json');
    fs.writeFileSync(
      validInput,
      JSON.stringify({
        message: '帮我整理一篇小红书探店图文草稿',
        files: [coverPath],
        safetyMode: 'draft',
        sidechatTitleHint: '小红书-探店草稿',
      }),
      'utf8',
    );

    let capturedPayload = null;
    const doneRes = await runCli(['send', '--input', validInput, '--force', '--screenshot'], {
      dataDir,
      egoPath: 'C:/mock/ego-browser.exe',
      runEgoAction: async (action, payload) => {
        assert.equal(action, 'send');
        capturedPayload = payload;
        return {
          ok: true,
          status: STATUSES.DONE,
          spaceId: null,
          sidechat: {
            id: 'thread-abc123',
            title: '小红书-探店草稿',
            url: 'https://muse.ai/thread/thread-abc123',
          },
          baselineCount: 0,
          baselineLastHash: null,
          reply: '已保存草稿：https://www.xiaohongshu.com/draft/123。',
          links: ['https://www.xiaohongshu.com/draft/123'],
          activity: [],
          approvals: [],
          screenshotPath: path.join(dataDir, 'screenshots', 'done.png'),
        };
      },
    });

    assert.equal(doneRes.exitCode, 0);
    assert.equal(doneRes.output.ok, true);
    assert.equal(doneRes.output.status, STATUSES.DONE);
    assert.equal(doneRes.output.spaceId, null);
    assert.deepEqual(doneRes.output.links, ['https://www.xiaohongshu.com/draft/123']);
    assert.equal(capturedPayload.force, true);
    assert.equal(capturedPayload.screenshotOnDone, true);
    assert.match(capturedPayload.prompt, /草稿模式/);
    assert.match(capturedPayload.prompt, /cover\.png/);

    // Verify state.json persisted sidechat & cleared activeTask
    const state = loadState(path.join(dataDir, 'state.json'));
    assert.equal(state.activeTask, null);
    assert.equal(state.sidechats['thread-abc123'].url, 'https://muse.ai/thread/thread-abc123');
    assert.equal(state.sidechats['thread-abc123'].status, STATUSES.DONE);
  });

  it('handles running, local single-slot busy, --force override, and needs_approval preemption', async () => {
    const dataDir = makeTempDir('muse-data-slot-');
    const reqPath = path.join(dataDir, 'req.json');
    fs.writeFileSync(reqPath, JSON.stringify({ message: '深度调研任务', safetyMode: 'standard' }), 'utf8');

    // 1. Send returns running -> sets activeTask lease
    const runningRes = await runCli(['send', '--input', reqPath], {
      dataDir,
      egoPath: 'C:/mock/ego-browser.exe',
      runEgoAction: async () => ({
        ok: true,
        status: STATUSES.RUNNING,
        spaceId: 42,
        sidechat: { id: 'sc-run', title: '调研旁聊', url: 'https://muse.ai/thread/sc-run' },
        baselineCount: 1,
        baselineLastHash: 'abc1234567890def',
        reply: '',
        links: [],
        activity: ['正在搜索小红书笔记'],
        approvals: [],
        screenshotPath: null,
      }),
    });
    assert.equal(runningRes.exitCode, 0);
    assert.equal(runningRes.output.status, STATUSES.RUNNING);
    assert.equal(runningRes.output.spaceId, 42);

    // 2. Second send without --force is blocked locally as busy without invoking bridge
    let bridgeCalled = false;
    const busyRes = await runCli(['send', '--input', reqPath], {
      dataDir,
      egoPath: 'C:/mock/ego-browser.exe',
      runEgoAction: async () => {
        bridgeCalled = true;
        return {};
      },
    });
    assert.equal(busyRes.exitCode, 0);
    assert.equal(busyRes.output.status, STATUSES.BUSY);
    assert.equal(bridgeCalled, false);

    // 3. Send with --force bypasses local running lease and hits needs_approval
    const screenshotsDir = path.join(dataDir, 'screenshots');
    fs.mkdirSync(screenshotsDir, { recursive: true });
    for (let i = 0; i < 23; i++) {
      const f = path.join(screenshotsDir, `shot-${String(i).padStart(2, '0')}.png`);
      fs.writeFileSync(f, 'img', 'utf8');
      const t = new Date(Date.now() - (30 - i) * 1000);
      fs.utimesSync(f, t, t);
    }

    const approvalRes = await runCli(['send', '--input', reqPath, '--force'], {
      dataDir,
      egoPath: 'C:/mock/ego-browser.exe',
      runEgoAction: async () => ({
        ok: true,
        status: STATUSES.NEEDS_APPROVAL,
        spaceId: 55,
        sidechat: { id: 'sc-app', title: '上传旁聊', url: 'https://muse.ai/thread/sc-app' },
        baselineCount: 0,
        baselineLastHash: null,
        reply: '',
        links: [],
        activity: [],
        approvals: ['允许向小红书上传文件？'],
        screenshotPath: path.join(screenshotsDir, 'shot-22.png'),
      }),
    });
    assert.equal(approvalRes.exitCode, 0);
    assert.equal(approvalRes.output.status, STATUSES.NEEDS_APPROVAL);
    assert.equal(approvalRes.output.spaceId, 55);
    assert.deepEqual(approvalRes.output.approvals, ['允许向小红书上传文件？']);
    // Screenshots pruned to MAX_SCREENSHOTS (20)
    assert.equal(fs.readdirSync(screenshotsDir).length, 20);

    // 4. Even with --force, local needs_approval lease blocks new sends
    let calledDuringApproval = false;
    const blockedByApproval = await runCli(['send', '--input', reqPath, '--force'], {
      dataDir,
      egoPath: 'C:/mock/ego-browser.exe',
      runEgoAction: async () => {
        calledDuringApproval = true;
        return {};
      },
    });
    assert.equal(blockedByApproval.exitCode, 0);
    assert.equal(blockedByApproval.output.status, STATUSES.NEEDS_APPROVAL);
    assert.equal(calledDuringApproval, false);
  });

  it('poll, resume, stop, sidechats, and close persist and preserve cold-reattach state', async () => {
    const dataDir = makeTempDir('muse-data-flow-');
    const statePath = path.join(dataDir, 'state.json');

    // Seed state with a running sidechat
    const seed = loadState(statePath);
    upsertSidechat(seed, {
      id: 'sc-cold',
      title: '冷重连旁聊',
      url: 'https://muse.ai/thread/sc-cold',
      baselineCount: 2,
      baselineLastHash: 'deadbeef12345678',
      status: STATUSES.RUNNING,
      spaceId: 77,
    });
    setActiveTask(seed, {
      spaceId: 77,
      sidechatId: 'sc-cold',
      status: STATUSES.RUNNING,
      title: '冷重连旁聊',
      url: 'https://muse.ai/thread/sc-cold',
    });
    saveState(statePath, seed);

    // 1. close --space-id 77 --keep-state preserves baseline & status for cold-reattach
    const closeRes = await runCli(['close', '--space-id', '77', '--keep-state'], {
      dataDir,
      egoPath: 'C:/mock/ego-browser.exe',
      runEgoAction: async (action, payload) => {
        assert.equal(action, 'close');
        assert.equal(payload.spaceId, 77);
        return { ok: true, closedSpaceIds: [77] };
      },
    });
    assert.equal(closeRes.exitCode, 0);
    assert.deepEqual(closeRes.output, { ok: true, closedSpaceIds: [77] });

    const afterClose = loadState(statePath);
    assert.equal(afterClose.activeTask, null);
    assert.equal(afterClose.sidechats['sc-cold'].spaceId, null);
    assert.equal(afterClose.sidechats['sc-cold'].status, STATUSES.RUNNING);
    assert.equal(afterClose.sidechats['sc-cold'].baselineCount, 2);
    assert.equal(afterClose.sidechats['sc-cold'].baselineLastHash, 'deadbeef12345678');

    // 2. poll --sidechat sc-cold cold-reattaches with saved baseline
    let pollPayload = null;
    const pollRes = await runCli(['poll', '--sidechat', 'sc-cold', '--wait-ms', '30000'], {
      dataDir,
      egoPath: 'C:/mock/ego-browser.exe',
      runEgoAction: async (action, payload) => {
        assert.equal(action, 'poll');
        pollPayload = payload;
        return {
          ok: true,
          status: STATUSES.DONE,
          spaceId: null,
          sidechat: { id: 'sc-cold', title: '冷重连旁聊', url: 'https://muse.ai/thread/sc-cold' },
          reply: '冷重连完成！',
          links: [],
          activity: [],
          approvals: [],
          screenshotPath: null,
        };
      },
    });
    assert.equal(pollRes.exitCode, 0);
    assert.equal(pollRes.output.status, STATUSES.DONE);
    assert.equal(pollPayload.baselineCount, 2);
    assert.equal(pollPayload.baselineLastHash, 'deadbeef12345678');
    assert.equal(pollPayload.targetSidechat.url, 'https://muse.ai/thread/sc-cold');

    // 3. resume --space-id 88
    const resumeRes = await runCli(['resume', '--space-id', '88', '--wait-ms', '60000'], {
      dataDir,
      egoPath: 'C:/mock/ego-browser.exe',
      runEgoAction: async (action, payload) => {
        assert.equal(action, 'resume');
        assert.equal(payload.spaceId, 88);
        return {
          ok: true,
          status: STATUSES.DONE,
          spaceId: null,
          sidechat: { id: 'sc-res', title: '审批后续', url: 'https://muse.ai/thread/sc-res' },
          reply: '批准后继续执行完成',
          links: [],
          activity: [],
          approvals: [],
          screenshotPath: null,
        };
      },
    });
    assert.equal(resumeRes.exitCode, 0);
    assert.equal(resumeRes.output.status, STATUSES.DONE);

    // 4. stop passes STOP_INSTRUCTION and handles stopped cleanly
    let stopPayload = null;
    const stopRes = await runCli(['stop', '--sidechat', 'sc-cold'], {
      dataDir,
      egoPath: 'C:/mock/ego-browser.exe',
      runEgoAction: async (action, payload) => {
        assert.equal(action, 'stop');
        stopPayload = payload;
        return {
          ok: true,
          status: STATUSES.STOPPED,
          spaceId: null,
          sidechat: { id: 'sc-cold', title: '冷重连旁聊', url: 'https://muse.ai/thread/sc-cold' },
          reply: '已停止当前任务。',
          links: [],
          activity: [],
          approvals: [],
          screenshotPath: null,
        };
      },
    });
    assert.equal(stopRes.exitCode, 0);
    assert.equal(stopRes.output.status, STATUSES.STOPPED);
    assert.equal(stopPayload.stopInstruction, STOP_INSTRUCTION);

    // 5. sidechats merges live & saved and honors --limit
    const listRes = await runCli(['sidechats', '--limit', '2'], {
      dataDir,
      egoPath: 'C:/mock/ego-browser.exe',
      runEgoAction: async (action) => {
        assert.equal(action, 'sidechats');
        return {
          ok: true,
          sidechats: [
            { id: 'sc-live', title: '页面新旁聊', url: 'https://muse.ai/thread/sc-live', status: 'idle' },
          ],
        };
      },
    });
    assert.equal(listRes.exitCode, 0);
    assert.equal(listRes.output.ok, true);
    assert.equal(listRes.output.sidechats.length, 2);
  });

  it('returns non-zero exitCode and structured error JSON on bridge exceptions', async () => {
    const dataDir = makeTempDir('muse-data-err-');
    const res = await runCli(['poll', '--space-id', '99'], {
      dataDir,
      egoPath: 'C:/mock/ego-browser.exe',
      runEgoAction: async () => {
        throw new Error('ego-browser crashed');
      },
    });
    assert.equal(res.exitCode, 1);
    assert.equal(res.output.ok, false);
    assert.equal(res.output.status, STATUSES.ERROR);
    assert.match(res.output.error, /ego-browser crashed/);
  });

  it('subprocess invocation outputs valid JSON error on invalid CLI invocation', () => {
    const proc = spawnSync(process.execPath, [CLI_SCRIPT_PATH, 'unknown-subcommand'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(proc.status, 1);
    const parsed = JSON.parse(proc.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.status, STATUSES.ERROR);
    assert.match(parsed.error, /Unknown subcommand/);
  });
});
