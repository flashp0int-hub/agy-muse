import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  PLUGIN_ROOT,
  DEFAULT_WAIT_MS,
  POLL_INTERVAL_MS,
  STABLE_SAMPLES,
  MAX_SCREENSHOTS,
  MUSE_URL,
  STALE_LEASE_MS,
  getDataPaths,
  resolveEgoBrowserPath,
} from '../lib/config.mjs';

import {
  createEmptyState,
  loadState,
  saveState,
  getActiveTask,
  setActiveTask,
  clearActiveTask,
  isLeaseStale,
  upsertSidechat,
  getSidechat,
  listSidechats,
  findSidechat,
  pruneScreenshots,
} from '../lib/state.mjs';

function makeTempDir(prefix = 'muse-state-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('config.mjs exports expected defaults and resolves data paths', () => {
  assert.equal(DEFAULT_WAIT_MS, 90000);
  assert.equal(POLL_INTERVAL_MS, 2500);
  assert.equal(STABLE_SAMPLES, 2);
  assert.equal(MAX_SCREENSHOTS, 20);
  assert.equal(MUSE_URL, 'https://muse.ai/');
  assert.equal(STALE_LEASE_MS, 1800000);
  assert.ok(path.isAbsolute(PLUGIN_ROOT));
  assert.ok(fs.existsSync(path.join(PLUGIN_ROOT, 'plugin.json')));

  const defaultPaths = getDataPaths();
  assert.equal(
    path.normalize(defaultPaths.dataDir).toLowerCase(),
    path.normalize(path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'muse')).toLowerCase(),
  );
  assert.equal(defaultPaths.statePath, path.join(defaultPaths.dataDir, 'state.json'));
  assert.equal(defaultPaths.jobsDir, path.join(defaultPaths.dataDir, 'jobs'));
  assert.equal(defaultPaths.screenshotsDir, path.join(defaultPaths.dataDir, 'screenshots'));

  const customDir = path.join(os.tmpdir(), 'custom-muse-data');
  const customPaths = getDataPaths(customDir);
  assert.equal(customPaths.dataDir, path.resolve(customDir));
  assert.equal(customPaths.statePath, path.join(path.resolve(customDir), 'state.json'));
  assert.equal(customPaths.jobsDir, path.join(path.resolve(customDir), 'jobs'));
  assert.equal(customPaths.screenshotsDir, path.join(path.resolve(customDir), 'screenshots'));
});

test('resolveEgoBrowserPath follows EGO_BROWSER_PATH -> where.exe -> fallback precedence', () => {
  const fromEnv = resolveEgoBrowserPath({
    platform: 'win32',
    env: { EGO_BROWSER_PATH: '  C:\\Custom\\ego-browser.exe  ' },
    spawnSync: () => {
      throw new Error('should not call where.exe when EGO_BROWSER_PATH is set');
    },
  });
  assert.equal(fromEnv, 'C:\\Custom\\ego-browser.exe');

  const fromWhere = resolveEgoBrowserPath({
    platform: 'win32',
    env: {},
    spawnSync: () => ({
      status: 0,
      stdout: 'C:\\Tools\\ego-browser\r\nC:\\Tools\\ego-browser.exe\r\n',
      stderr: '',
    }),
    existsSync: (p) => p === 'C:\\Tools\\ego-browser.exe',
  });
  assert.equal(fromWhere, 'C:\\Tools\\ego-browser.exe');

  const fromPathScan = resolveEgoBrowserPath({
    platform: 'win32',
    env: { PATH: 'C:\\FakeBin;"D:\\EgoDir"' },
    spawnSync: () => ({ status: 1, stdout: '', stderr: '' }),
    existsSync: (p) => p === path.win32.join('D:\\EgoDir', 'ego-browser.exe'),
  });
  assert.equal(fromPathScan, path.win32.join('D:\\EgoDir', 'ego-browser.exe'));

  const fromFallback = resolveEgoBrowserPath({
    platform: 'win32',
    homedir: 'C:\\Users\\demo',
    env: { PATH: '' },
    spawnSync: () => ({ status: 1, stdout: '', stderr: 'not found' }),
    existsSync: () => false,
  });
  assert.equal(
    fromFallback,
    path.win32.join('C:\\Users\\demo', '.local', 'share', 'ego', 'active_version_dir', 'ego-browser.exe'),
  );
});

test('loadState returns clean empty state when file does not exist or is corrupt', () => {
  const tmpDir = makeTempDir();
  try {
    const missingPath = path.join(tmpDir, 'nonexistent', 'state.json');
    const empty = loadState(missingPath);
    assert.deepEqual(empty, createEmptyState());
    assert.equal(empty.activeTask, null);
    assert.deepEqual(empty.sidechats, {});

    // Corrupt JSON
    const corruptPath = path.join(tmpDir, 'corrupt.json');
    fs.writeFileSync(corruptPath, '{ "activeTask": { broken json', 'utf8');
    const recovered = loadState(corruptPath);
    assert.deepEqual(recovered, createEmptyState());

    // Empty whitespace file
    const blankPath = path.join(tmpDir, 'blank.json');
    fs.writeFileSync(blankPath, '   \r\n  ', 'utf8');
    assert.deepEqual(loadState(blankPath), createEmptyState());

    // Valid JSON but wrong top-level type (array)
    const arrayPath = path.join(tmpDir, 'array.json');
    fs.writeFileSync(arrayPath, '["unexpected"]', 'utf8');
    assert.deepEqual(loadState(arrayPath), createEmptyState());
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('saveState creates parent dirs, writes atomically without leftover temp files, and round-trips UTF-8', () => {
  const tmpDir = makeTempDir();
  try {
    const nestedStatePath = path.join(tmpDir, 'deep', 'nested', 'state.json');
    const state = createEmptyState();
    setActiveTask(state, {
      spaceId: 42,
      sidechatId: 'sc-xhs-1',
      status: 'running',
      title: '小红书-周末探店草稿',
      url: 'https://muse.ai/sidechat/sc-xhs-1',
    });
    upsertSidechat(state, {
      id: 'sc-xhs-1',
      title: '小红书-周末探店草稿',
      url: 'https://muse.ai/sidechat/sc-xhs-1',
      baselineCount: 3,
      baselineLastHash: 'abcdef0123456789',
      status: 'running',
      spaceId: 42,
    });

    saveState(nestedStatePath, state);

    assert.ok(fs.existsSync(nestedStatePath));
    const filesInDir = fs.readdirSync(path.dirname(nestedStatePath));
    assert.deepEqual(filesInDir, ['state.json']);

    const loaded = loadState(nestedStatePath);
    assert.equal(loaded.activeTask.spaceId, 42);
    assert.equal(loaded.activeTask.sidechatId, 'sc-xhs-1');
    assert.equal(loaded.sidechats['sc-xhs-1'].title, '小红书-周末探店草稿');
    assert.equal(loaded.sidechats['sc-xhs-1'].baselineCount, 3);
    assert.equal(loaded.sidechats['sc-xhs-1'].baselineLastHash, 'abcdef0123456789');

    // Overwrite existing file cleanly
    clearActiveTask(loaded);
    saveState(nestedStatePath, loaded);
    const reloaded = loadState(nestedStatePath);
    assert.equal(reloaded.activeTask, null);
    assert.equal(reloaded.sidechats['sc-xhs-1'].id, 'sc-xhs-1');
    assert.deepEqual(fs.readdirSync(path.dirname(nestedStatePath)), ['state.json']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('active task lease helpers handle freshness, staleness, and selective clear', () => {
  const state = createEmptyState();
  const baseTime = Date.parse('2026-12-26T10:00:00.000Z');

  assert.equal(getActiveTask(state, { now: baseTime }), null);
  assert.equal(isLeaseStale(null, { now: baseTime }), true);

  setActiveTask(
    state,
    { spaceId: 7, sidechatId: 'sc-1', status: 'running' },
    { now: new Date(baseTime) },
  );

  // Fresh 10 minutes later
  assert.equal(isLeaseStale(state.activeTask, { now: baseTime + 600000 }), false);
  assert.equal(getActiveTask(state, { now: baseTime + 600000 }).spaceId, 7);

  // Stale exactly at STALE_LEASE_MS (30 min)
  assert.equal(isLeaseStale(state.activeTask, { now: baseTime + STALE_LEASE_MS }), true);
  assert.equal(getActiveTask(state, { now: baseTime + STALE_LEASE_MS }), null);
  assert.equal(getActiveTask(state, { now: baseTime + STALE_LEASE_MS, includeStale: true }).spaceId, 7);

  // Numeric staleMs shorthand against current wall clock
  const pastTask = { spaceId: 8, sidechatId: 'sc-old', status: 'running', updatedAt: new Date(Date.now() - 10000).toISOString() };
  assert.equal(isLeaseStale(pastTask, 5000), true);
  assert.equal(isLeaseStale(pastTask, 60000), false);

  // Selective clear mismatch does not clear
  assert.equal(clearActiveTask(state, { spaceId: 999 }), false);
  assert.equal(state.activeTask.spaceId, 7);

  // Selective clear match clears
  assert.equal(clearActiveTask(state, { spaceId: 7 }), true);
  assert.equal(state.activeTask, null);
  assert.equal(clearActiveTask(state), false);
});

test('sidechat registry preserves cold-reattach metadata and supports find/list queries', () => {
  const state = createEmptyState();

  upsertSidechat(
    state,
    {
      id: 'sc-1',
      title: '小红书-咖啡探店草稿',
      url: 'https://muse.ai/c/sc-1/',
      baselineCount: 2,
      baselineLastHash: '1111aaaa2222bbbb',
      status: 'running',
      spaceId: 10,
    },
    { now: new Date('2026-12-26T10:00:00.000Z') },
  );

  upsertSidechat(
    state,
    {
      id: 'sc-2',
      title: '竞品调研-AI笔记',
      url: 'https://muse.ai/c/sc-2',
      baselineCount: 0,
      baselineLastHash: null,
      status: 'done',
      spaceId: null,
    },
    { now: new Date('2026-12-26T11:00:00.000Z') },
  );

  // Partial update preserves baselineCount, baselineLastHash, url, title while clearing spaceId on close
  upsertSidechat(
    state,
    {
      id: 'sc-1',
      status: 'running',
      spaceId: null,
    },
    { now: new Date('2026-12-26T12:00:00.000Z') },
  );

  const sc1 = getSidechat(state, 'sc-1');
  assert.equal(sc1.title, '小红书-咖啡探店草稿');
  assert.equal(sc1.url, 'https://muse.ai/c/sc-1/');
  assert.equal(sc1.baselineCount, 2);
  assert.equal(sc1.baselineLastHash, '1111aaaa2222bbbb');
  assert.equal(sc1.spaceId, null);

  // listSidechats sorted newest first with optional limit
  const all = listSidechats(state);
  assert.deepEqual(all.map((s) => s.id), ['sc-1', 'sc-2']);
  assert.deepEqual(listSidechats(state, { limit: 1 }).map((s) => s.id), ['sc-1']);

  // findSidechat by id, normalized url, exact title, substring title, and object query
  assert.equal(findSidechat(state, 'sc-2').id, 'sc-2');
  assert.equal(findSidechat(state, 'https://muse.ai/c/sc-1').id, 'sc-1');
  assert.equal(findSidechat(state, '竞品调研-AI笔记').id, 'sc-2');
  assert.equal(findSidechat(state, '咖啡探店').id, 'sc-1');
  assert.equal(findSidechat(state, { title: 'ai笔记' }).id, 'sc-2');
  assert.equal(findSidechat(state, '不存在的旁聊'), null);
});

test('pruneScreenshots removes oldest files beyond maxKeep and handles missing dirs safely', () => {
  const tmpDir = makeTempDir('muse-shots-test-');
  try {
    // Non-existent dir is a safe no-op
    const missingResult = pruneScreenshots(path.join(tmpDir, 'no-such-dir'), 20);
    assert.deepEqual(missingResult, { kept: [], deleted: [] });

    const shotsDir = path.join(tmpDir, 'screenshots');
    fs.mkdirSync(shotsDir, { recursive: true });
    // Put a subdirectory that must not be touched
    fs.mkdirSync(path.join(shotsDir, 'keep-subdir'));

    const baseSec = 1700000000;
    for (let i = 1; i <= 25; i++) {
      const fileName = `shot-${String(i).padStart(2, '0')}.png`;
      const fullPath = path.join(shotsDir, fileName);
      fs.writeFileSync(fullPath, `img-${i}`);
      const ts = baseSec + i * 10;
      fs.utimesSync(fullPath, ts, ts);
    }

    const res = pruneScreenshots(shotsDir, 20);
    assert.equal(res.kept.length, 20);
    assert.equal(res.deleted.length, 5);

    const deletedNames = res.deleted.map((p) => path.basename(p)).sort();
    assert.deepEqual(deletedNames, [
      'shot-01.png',
      'shot-02.png',
      'shot-03.png',
      'shot-04.png',
      'shot-05.png',
    ]);

    const remainingFiles = fs
      .readdirSync(shotsDir)
      .filter((name) => fs.statSync(path.join(shotsDir, name)).isFile())
      .sort();
    assert.equal(remainingFiles.length, 20);
    assert.equal(remainingFiles[0], 'shot-06.png');
    assert.equal(remainingFiles[19], 'shot-25.png');
    assert.ok(fs.existsSync(path.join(shotsDir, 'keep-subdir')));

    // Already within maxKeep -> deletes nothing
    const noOpRes = pruneScreenshots(shotsDir, 20);
    assert.equal(noOpRes.kept.length, 20);
    assert.equal(noOpRes.deleted.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
