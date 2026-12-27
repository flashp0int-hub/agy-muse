import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  getFallbackEgoBrowserPaths,
  resolveEgoBrowserPath,
} from '../lib/config.mjs';

describe('resolveEgoBrowserPath (cross-platform)', () => {
  it('prefers EGO_BROWSER_PATH override on any platform', () => {
    const resolved = resolveEgoBrowserPath({
      platform: 'darwin',
      env: { EGO_BROWSER_PATH: '/custom/ego-browser' },
      existsSync: () => false,
      spawnSync: () => {
        throw new Error('should not spawn');
      },
    });
    assert.equal(resolved, '/custom/ego-browser');
  });

  it('uses `which` and falls back to ~/.local/bin/ego-browser on macOS', () => {
    let calledCmd = null;
    const found = resolveEgoBrowserPath({
      platform: 'darwin',
      homedir: '/Users/alice',
      env: { PATH: '/usr/bin:/bin' },
      spawnSync: (cmd) => {
        calledCmd = cmd;
        return { status: 0, stdout: '/Users/alice/.local/bin/ego-browser\n' };
      },
      existsSync: (p) => p === '/Users/alice/.local/bin/ego-browser',
    });
    assert.equal(calledCmd, 'which');
    assert.equal(found, '/Users/alice/.local/bin/ego-browser');

    const fallback = resolveEgoBrowserPath({
      platform: 'darwin',
      homedir: '/Users/alice',
      env: { PATH: '/usr/bin:/bin' },
      spawnSync: () => ({ status: 1, stdout: '' }),
      existsSync: () => false,
    });
    assert.equal(fallback, '/Users/alice/.local/bin/ego-browser');
  });

  it('scans /opt/homebrew/bin on macOS when missing from PATH', () => {
    const found = resolveEgoBrowserPath({
      platform: 'darwin',
      homedir: '/Users/alice',
      env: { PATH: '/usr/bin:/bin' },
      spawnSync: () => ({ status: 1, stdout: '' }),
      existsSync: (p) => p === '/opt/homebrew/bin/ego-browser',
    });
    assert.equal(found, '/opt/homebrew/bin/ego-browser');
  });

  it('uses `where.exe` and Windows fallback path on win32', () => {
    let calledCmd = null;
    const found = resolveEgoBrowserPath({
      platform: 'win32',
      homedir: 'C:\\Users\\demo',
      env: { PATH: 'C:\\Windows\\System32' },
      spawnSync: (cmd) => {
        calledCmd = cmd;
        return { status: 0, stdout: 'C:\\Tools\\ego-browser\r\nC:\\Tools\\ego-browser.exe\r\n' };
      },
      existsSync: (p) => p.startsWith('C:\\Tools\\ego-browser'),
    });
    assert.equal(calledCmd, 'where.exe');
    assert.equal(found, 'C:\\Tools\\ego-browser.exe');

    const winFallbacks = getFallbackEgoBrowserPaths({
      platform: 'win32',
      homedir: 'C:\\Users\\demo',
    });
    assert.equal(
      winFallbacks[0],
      'C:\\Users\\demo\\.local\\share\\ego\\active_version_dir\\ego-browser.exe',
    );
  });

  it('scans PATH with POSIX delimiter on Linux', () => {
    const found = resolveEgoBrowserPath({
      platform: 'linux',
      homedir: '/home/dev',
      env: { PATH: '/usr/bin:/home/dev/.local/bin' },
      spawnSync: () => {
        throw new Error('which unavailable');
      },
      existsSync: (p) => p === '/home/dev/.local/bin/ego-browser',
    });
    assert.equal(found, '/home/dev/.local/bin/ego-browser');
  });
});
