import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  STATUSES,
  SAFETY_MODES,
  isIdleStatusText,
  unwrapRedirectUrl,
  validateSendInput,
  hashText,
  extractUrls,
  evaluatePollSnapshot,
  evaluatePreSendCheck,
  buildResult,
} from '../lib/protocol.mjs';

test('STATUSES and SAFETY_MODES are frozen with expected values', () => {
  assert.ok(Object.isFrozen(STATUSES));
  assert.ok(Object.isFrozen(SAFETY_MODES));
  assert.deepEqual(STATUSES, {
    DONE: 'done',
    RUNNING: 'running',
    BUSY: 'busy',
    NEEDS_APPROVAL: 'needs_approval',
    NEEDS_LOGIN: 'needs_login',
    STOPPED: 'stopped',
    ERROR: 'error',
  });
  assert.deepEqual(SAFETY_MODES, ['draft', 'publish', 'standard']);
});

test('validateSendInput validates defaults, types, safetyMode, and optional file existence', () => {
  // Minimal valid input gets proper defaults
  const okMin = validateSendInput({ message: '帮我整理小红书草稿' });
  assert.equal(okMin.ok, true);
  assert.deepEqual(okMin.errors, []);
  assert.deepEqual(okMin.value, {
    message: '帮我整理小红书草稿',
    files: [],
    safetyMode: 'draft',
    sidechatId: null,
    sidechatTitleHint: null,
    useMainChat: false,
    raw: false,
    waitMs: 90000,
    screenshotOnDone: false,
    force: false,
  });

  // raw: true preserves exact whitespace in message
  const okRaw = validateSendInput({ message: '  保留空格\n', raw: true });
  assert.equal(okRaw.ok, true);
  assert.equal(okRaw.value.message, '  保留空格\n');

  // Invalid inputs
  assert.equal(validateSendInput(null).ok, false);
  assert.equal(validateSendInput({ message: '   ' }).ok, false);
  assert.equal(validateSendInput({ message: 'ok', safetyMode: 'yolo' }).ok, false);
  assert.equal(validateSendInput({ message: 'ok', files: 'not-array' }).ok, false);
  assert.equal(validateSendInput({ message: 'ok', files: [''] }).ok, false);
  assert.equal(validateSendInput({ message: 'ok', waitMs: -5 }).ok, false);
  assert.equal(validateSendInput({ message: 'ok', waitMs: Number.NaN }).ok, false);
  assert.equal(validateSendInput({ message: 'ok', useMainChat: 'yes' }).ok, false);
  assert.equal(validateSendInput({ message: 'ok', raw: 1 }).ok, false);
  assert.equal(validateSendInput({ message: 'ok', screenshotOnDone: 'true' }).ok, false);
  assert.equal(validateSendInput({ message: 'ok', force: 'true' }).ok, false);
  assert.equal(validateSendInput({ message: 'ok', sidechatId: '' }).ok, false);

  // checkFilesExist: true validates absolute path + existing file
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'muse-proto-test-'));
  try {
    const realFile = path.join(tmpDir, 'cover.png');
    fs.writeFileSync(realFile, 'fake-png');

    const okFiles = validateSendInput(
      { message: '上传封面', files: [realFile], safetyMode: 'publish', force: true, waitMs: 45000 },
      { checkFilesExist: true },
    );
    assert.equal(okFiles.ok, true);
    assert.deepEqual(okFiles.value.files, [realFile]);
    assert.equal(okFiles.value.safetyMode, 'publish');
    assert.equal(okFiles.value.force, true);
    assert.equal(okFiles.value.waitMs, 45000);

    const relFail = validateSendInput(
      { message: '上传', files: ['relative/cover.png'] },
      { checkFilesExist: true },
    );
    assert.equal(relFail.ok, false);
    assert.ok(relFail.errors.some((e) => /absolute/i.test(e)));

    const missingFail = validateSendInput(
      { message: '上传', files: [path.join(tmpDir, 'missing.png')] },
      { checkFilesExist: true },
    );
    assert.equal(missingFail.ok, false);
    assert.ok(missingFail.errors.some((e) => /exist/i.test(e)));

    const dirFail = validateSendInput(
      { message: '上传', files: [tmpDir] },
      { checkFilesExist: true },
    );
    assert.equal(dirFail.ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('hashText produces deterministic sha256 hex prefix', () => {
  const h1 = hashText('收到，草稿已保存');
  const h2 = hashText('收到，草稿已保存');
  const h3 = hashText('收到，草稿未保存');
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
  assert.match(h1, /^[0-9a-f]{16}$/);
  assert.match(hashText(''), /^[0-9a-f]{16}$/);
});

test('extractUrls strips trailing Chinese/ASCII punctuation, splits adjacent CJK, keeps balanced parens, deduplicates', () => {
  const text = [
    '草稿已保存：https://www.xiaohongshu.com/explore/65f1a2b30000000012034567。',
    '重复链接（https://www.xiaohongshu.com/explore/65f1a2b30000000012034567），请查收！',
    '创作者后台https://creator.xiaohongshu.com/publish/publish?from=menu&tab=note已打开；',
    '短链：https://xhslink.com/a/BcDeFg123、或者看[这里](https://muse.ai/chat/123)！',
    '中文引号：「https://www.xiaohongshu.com/explore/999?xsec_token=AB-cd_12%3D&xsec_source=pc_feed」『https://xhslink.com/a/XYZ』——已核验……',
    '百科参考：https://en.wikipedia.org/wiki/Muse_(AI).',
    '带引号："http://example.com/a?x=1&y=2",',
  ].join('\n');

  assert.deepEqual(extractUrls(text), [
    'https://www.xiaohongshu.com/explore/65f1a2b30000000012034567',
    'https://creator.xiaohongshu.com/publish/publish?from=menu&tab=note',
    'https://xhslink.com/a/BcDeFg123',
    'https://muse.ai/chat/123',
    'https://www.xiaohongshu.com/explore/999?xsec_token=AB-cd_12%3D&xsec_source=pc_feed',
    'https://xhslink.com/a/XYZ',
    'https://en.wikipedia.org/wiki/Muse_(AI)',
    'http://example.com/a?x=1&y=2',
  ]);

  assert.deepEqual(extractUrls(''), []);
  assert.deepEqual(extractUrls(null), []);

  // Unwraps l.meta.ai redirector links and deduplicates with plain target URL
  const wrapped = 'https://l.meta.ai/?u=https%3A%2F%2Fwww.xiaohongshu.com%2Fexplore%2Fabc123%3Fx%3D1&h=AT123';
  assert.equal(unwrapRedirectUrl(wrapped), 'https://www.xiaohongshu.com/explore/abc123?x=1');
  assert.deepEqual(
    extractUrls(`链接：${wrapped}，原文 https://www.xiaohongshu.com/explore/abc123?x=1。`),
    ['https://www.xiaohongshu.com/explore/abc123?x=1'],
  );
});

test('isIdleStatusText treats 空闲中 and settled 已连接/Connected as idle, and guards negative states', () => {
  for (const idleText of ['空闲中', '空闲', '已连接', 'MyMuse · 已连接', 'Connected', 'idle', 'ready']) {
    assert.equal(isIdleStatusText(idleText), true, `expected idle: ${idleText}`);
  }
  for (const nonIdleText of [
    '',
    null,
    '非空闲',
    '未连接',
    '断开连接',
    '已断开连接',
    '正在连接',
    '重新连接',
    '连接中',
    '正在预热',
    '工作中',
    '已连接 · 工作中',
    '已连接 · 需要批准',
    'Connected · Needs approval',
    '需要审核',
    '等待搜索结果加载',
    'Disconnected',
    'Not connected',
    'Connecting',
    'Connected (working)',
  ]) {
    assert.equal(isIdleStatusText(nonIdleText), false, `expected non-idle: ${nonIdleText}`);
  }
});

test('evaluatePreSendCheck enforces login -> approval -> busy vs --force priority', () => {
  // Login expired cannot be forced
  const noLogin = evaluatePreSendCheck({
    isLoggedIn: false,
    statusText: '空闲中',
    isGenerating: false,
    pendingApprovals: [],
    force: true,
  });
  assert.equal(noLogin.allowed, false);
  assert.equal(noLogin.status, STATUSES.NEEDS_LOGIN);

  // Pending approvals cannot be forced
  const approvalBlocked = evaluatePreSendCheck({
    isLoggedIn: true,
    statusText: '空闲中',
    isGenerating: false,
    pendingApprovals: ['上传文件 cover.png'],
    force: true,
  });
  assert.equal(approvalBlocked.allowed, false);
  assert.equal(approvalBlocked.status, STATUSES.NEEDS_APPROVAL);

  // Busy blocks without force
  const busyStatus = evaluatePreSendCheck({
    isLoggedIn: true,
    statusText: '正在执行任务',
    isGenerating: false,
    pendingApprovals: [],
    force: false,
  });
  assert.equal(busyStatus.allowed, false);
  assert.equal(busyStatus.status, STATUSES.BUSY);

  const busyGen = evaluatePreSendCheck({
    isLoggedIn: true,
    statusText: '空闲中',
    isGenerating: true,
    pendingApprovals: [],
    force: false,
  });
  assert.equal(busyGen.allowed, false);
  assert.equal(busyGen.status, STATUSES.BUSY);

  // Busy allowed with force: true
  const busyForced = evaluatePreSendCheck({
    isLoggedIn: true,
    statusText: '工作中',
    isGenerating: true,
    pendingApprovals: [],
    force: true,
  });
  assert.equal(busyForced.allowed, true);
  assert.equal(busyForced.status, null);

  // Idle allowed
  const idleOk = evaluatePreSendCheck({
    isLoggedIn: true,
    statusText: '空闲中',
    isGenerating: false,
    pendingApprovals: [],
    force: false,
  });
  assert.equal(idleOk.allowed, true);
  assert.equal(idleOk.status, null);

  // Single-slot activeTask lease: busy without force, allowed with force, never bypasses needs_approval
  const slotBusy = evaluatePreSendCheck({
    isLoggedIn: true,
    statusText: '空闲中',
    isGenerating: false,
    pendingApprovals: [],
    activeTask: { spaceId: 5, sidechatId: 'sc-1', status: 'running' },
    force: false,
  });
  assert.equal(slotBusy.allowed, false);
  assert.equal(slotBusy.status, STATUSES.BUSY);

  const slotForced = evaluatePreSendCheck({
    isLoggedIn: true,
    statusText: '空闲中',
    isGenerating: false,
    pendingApprovals: [],
    activeTask: { spaceId: 5, sidechatId: 'sc-1', status: 'running' },
    force: true,
  });
  assert.equal(slotForced.allowed, true);

  const slotApproval = evaluatePreSendCheck({
    isLoggedIn: true,
    statusText: '空闲中',
    isGenerating: false,
    pendingApprovals: [],
    activeTask: { spaceId: 5, sidechatId: 'sc-1', status: 'needs_approval' },
    force: true,
  });
  assert.equal(slotApproval.allowed, false);
  assert.equal(slotApproval.status, STATUSES.NEEDS_APPROVAL);

  // Settled "已连接" status is treated as idle in both pre-send check and poll completion
  const connectedOk = evaluatePreSendCheck({
    isLoggedIn: true,
    statusText: '已连接',
    isGenerating: false,
    pendingApprovals: [],
    force: false,
  });
  assert.equal(connectedOk.allowed, true);
  assert.equal(connectedOk.status, null);

  const disconnectedBlocked = evaluatePreSendCheck({
    isLoggedIn: true,
    statusText: '未连接',
    isGenerating: false,
    pendingApprovals: [],
    force: false,
  });
  assert.equal(disconnectedBlocked.allowed, false);
  assert.equal(disconnectedBlocked.status, STATUSES.BUSY);

  // Warming up status counts as busy
  const warming = evaluatePreSendCheck({
    isLoggedIn: true,
    statusText: '正在预热',
    isGenerating: false,
    pendingApprovals: [],
    force: false,
  });
  assert.equal(warming.allowed, false);
  assert.equal(warming.status, STATUSES.BUSY);
});

test('evaluatePollSnapshot prevents stale pre-baseline replies and handles hash collision accurately', () => {
  const oldMsg = '收到，之前的任务已完成。';
  const baselineHash = hashText(oldMsg);

  // Same count + same hash -> STALE, must remain running with empty reply
  const stale = evaluatePollSnapshot({
    baselineCount: 1,
    baselineLastHash: baselineHash,
    assistantMessages: [oldMsg],
    statusText: '空闲中',
    isGenerating: false,
    pendingApprovals: [],
    isLoggedIn: true,
    prevCandidateText: '',
    stableHits: 0,
  });
  assert.equal(stale.status, STATUSES.RUNNING);
  assert.equal(stale.isComplete, false);
  assert.equal(stale.reply, '');
  assert.equal(stale.candidateText, '');
  assert.equal(stale.stableHits, 0);

  // Fewer messages than baseline (hydrating DOM) -> STALE
  const hydrating = evaluatePollSnapshot({
    baselineCount: 2,
    baselineLastHash: baselineHash,
    assistantMessages: [oldMsg],
    statusText: '空闲中',
    isGenerating: false,
    pendingApprovals: [],
    isLoggedIn: true,
    prevCandidateText: '',
    stableHits: 0,
  });
  assert.equal(hydrating.status, STATUSES.RUNNING);
  assert.equal(hydrating.reply, '');

  // Hash collision: Muse genuinely sends an identical message as a NEW bubble (count 1 -> 2)
  const collisionFirst = evaluatePollSnapshot({
    baselineCount: 1,
    baselineLastHash: baselineHash,
    assistantMessages: [oldMsg, oldMsg],
    statusText: '空闲中',
    isGenerating: false,
    pendingApprovals: [],
    isLoggedIn: true,
    prevCandidateText: '',
    stableHits: 0,
  });
  assert.equal(collisionFirst.status, STATUSES.RUNNING);
  assert.equal(collisionFirst.candidateText, oldMsg);
  assert.equal(collisionFirst.stableHits, 1);

  const collisionSecond = evaluatePollSnapshot({
    baselineCount: 1,
    baselineLastHash: baselineHash,
    assistantMessages: [oldMsg, oldMsg],
    statusText: '空闲中',
    isGenerating: false,
    pendingApprovals: [],
    isLoggedIn: true,
    prevCandidateText: collisionFirst.candidateText,
    stableHits: collisionFirst.stableHits,
  });
  assert.equal(collisionSecond.status, STATUSES.DONE);
  assert.equal(collisionSecond.isComplete, true);
  assert.equal(collisionSecond.reply, oldMsg);
  assert.equal(collisionSecond.stableHits, 2);

  // Empty placeholder streaming bubble is ignored
  const emptyBubble = evaluatePollSnapshot({
    baselineCount: 1,
    baselineLastHash: baselineHash,
    assistantMessages: [oldMsg, '   '],
    statusText: '空闲中',
    isGenerating: false,
    pendingApprovals: [],
    isLoggedIn: true,
    prevCandidateText: '',
    stableHits: 0,
  });
  assert.equal(emptyBubble.status, STATUSES.RUNNING);
  assert.equal(emptyBubble.candidateText, '');
  assert.equal(emptyBubble.stableHits, 0);

  // Multi-bubble reply + DOM-extracted anchor links merge
  const multi1 = evaluatePollSnapshot({
    baselineCount: 1,
    baselineLastHash: baselineHash,
    assistantMessages: [
      { text: oldMsg, links: ['https://stale.example.com/ignore'] },
      { text: '已进入创作者中心', links: [] },
      {
        text: '草稿保存完成，点此查看',
        links: ['https://l.meta.ai/?u=https%3A%2F%2Fcreator.xiaohongshu.com%2Fdraft%2F777&h=sig'],
      },
    ],
    statusText: '已连接',
    isGenerating: false,
    pendingApprovals: [],
    isLoggedIn: true,
    prevCandidateText: '',
    stableHits: 0,
    requiredStableHits: 1,
  });
  assert.equal(multi1.status, STATUSES.DONE);
  assert.equal(multi1.reply, '已进入创作者中心\n\n草稿保存完成，点此查看');
  assert.deepEqual(multi1.links, ['https://creator.xiaohongshu.com/draft/777']);
  // Head-virtualization case: DOM shrinks (< baselineCount) while new reply appears at tail
  const virt = evaluatePollSnapshot({
    baselineCount: 5,
    baselineLastHash: hashText('上一轮旧回复'),
    assistantMessages: ['较早回复', '虚拟滚动后的全新回复'],
    statusText: '已连接',
    isGenerating: false,
    prevCandidateText: '虚拟滚动后的全新回复',
    stableHits: 1,
  });
  assert.equal(virt.status, STATUSES.DONE);
  assert.equal(virt.reply, '虚拟滚动后的全新回复');
});

test('evaluatePollSnapshot handles streaming stability, busy/idle gating, and approval/login preemption', () => {
  // Streaming text grows -> stableHits stays 1
  const s1 = evaluatePollSnapshot({
    baselineCount: 0,
    baselineLastHash: null,
    assistantMessages: ['正在保存草稿'],
    statusText: '工作中',
    isGenerating: true,
    pendingApprovals: [],
    isLoggedIn: true,
    prevCandidateText: '',
    stableHits: 0,
  });
  assert.equal(s1.status, STATUSES.RUNNING);
  assert.equal(s1.stableHits, 1);
  assert.equal(s1.isComplete, false);

  // Approval preempts EVEN WHILE generating!
  const approvalHit = evaluatePollSnapshot({
    baselineCount: 0,
    baselineLastHash: null,
    assistantMessages: ['请批准上传图片'],
    statusText: '工作中',
    isGenerating: true,
    pendingApprovals: [{ title: '允许上传本地文件' }],
    isLoggedIn: true,
    prevCandidateText: s1.candidateText,
    stableHits: s1.stableHits,
  });
  assert.equal(approvalHit.status, STATUSES.NEEDS_APPROVAL);
  assert.equal(approvalHit.isComplete, false);
  assert.equal(approvalHit.reply, '请批准上传图片');

  // Login expiry preempts everything (even approvals)
  const loginHit = evaluatePollSnapshot({
    baselineCount: 0,
    baselineLastHash: null,
    assistantMessages: ['请批准上传图片'],
    statusText: '空闲中',
    isGenerating: false,
    pendingApprovals: [{ title: '允许上传本地文件' }],
    isLoggedIn: false,
    prevCandidateText: '请批准上传图片',
    stableHits: 2,
  });
  assert.equal(loginHit.status, STATUSES.NEEDS_LOGIN);
  assert.equal(loginHit.isComplete, false);

  // Text stabilized twice, but agent still NOT idle -> must remain running
  const finalText = '小红书草稿已保存：https://creator.xiaohongshu.com/draft/999。';
  const stillWorking = evaluatePollSnapshot({
    baselineCount: 0,
    baselineLastHash: null,
    assistantMessages: [finalText],
    statusText: '正在整理',
    isGenerating: false,
    pendingApprovals: [],
    isLoggedIn: true,
    prevCandidateText: finalText,
    stableHits: 1,
  });
  assert.equal(stillWorking.status, STATUSES.RUNNING);
  assert.equal(stillWorking.isComplete, false);
  assert.equal(stillWorking.stableHits, 2);

  // Now agent returns to 空闲中 -> completes with extracted link
  const completed = evaluatePollSnapshot({
    baselineCount: 0,
    baselineLastHash: null,
    assistantMessages: [finalText],
    statusText: '空闲中',
    isGenerating: false,
    pendingApprovals: [],
    isLoggedIn: true,
    prevCandidateText: stillWorking.candidateText,
    stableHits: stillWorking.stableHits,
  });
  assert.equal(completed.status, STATUSES.DONE);
  assert.equal(completed.isComplete, true);
  assert.equal(completed.reply, finalText);
  assert.deepEqual(completed.links, ['https://creator.xiaohongshu.com/draft/999']);
});

test('buildResult normalizes CLI JSON output contract', () => {
  const doneRes = buildResult({
    status: STATUSES.DONE,
    spaceId: 12,
    sidechat: { id: 'sc-1', title: '测试旁聊', url: 'https://muse.ai/c/sc-1' },
    reply: '已完成：https://www.xiaohongshu.com/explore/abc123！',
    elapsedMs: 3210.4,
  });
  assert.deepEqual(doneRes, {
    ok: true,
    status: 'done',
    spaceId: 12,
    sidechat: { id: 'sc-1', title: '测试旁聊', url: 'https://muse.ai/c/sc-1' },
    reply: '已完成：https://www.xiaohongshu.com/explore/abc123！',
    links: ['https://www.xiaohongshu.com/explore/abc123'],
    activity: [],
    approvals: [],
    screenshotPath: null,
    elapsedMs: 3210,
  });

  const errRes = buildResult({
    status: STATUSES.ERROR,
    error: 'ego-browser executable not found',
  });
  assert.equal(errRes.ok, false);
  assert.equal(errRes.status, 'error');
  assert.equal(errRes.error, 'ego-browser executable not found');
  assert.equal(errRes.spaceId, null);
  assert.equal(errRes.screenshotPath, null);
});
