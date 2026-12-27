import test from 'node:test';
import assert from 'node:assert/strict';

import { buildMusePrompt, STOP_INSTRUCTION } from '../lib/prompt-builder.mjs';

test('STOP_INSTRUCTION is a clear non-empty Chinese abort directive', () => {
  assert.equal(typeof STOP_INSTRUCTION, 'string');
  assert.ok(STOP_INSTRUCTION.length > 10);
  assert.match(STOP_INSTRUCTION, /停止/);
  assert.match(STOP_INSTRUCTION, /不要继续/);
});

test('buildMusePrompt draft mode (default) enforces draft-only / pause-before-publish guardrails', () => {
  const prompt = buildMusePrompt({
    message: '帮我准备一条周末咖啡探店的小红书笔记',
    files: ['E:/assets/cover.png', 'E:\\assets\\interior.jpg'],
  });

  assert.match(prompt, /草稿/);
  assert.match(prompt, /「?发布」?按钮前|严禁.*公开发布/);
  assert.match(prompt, /批准|Sentinel/);
  assert.match(prompt, /cover\.png/);
  assert.match(prompt, /interior\.jpg/);
  assert.doesNotMatch(prompt, /E:\\assets\\interior\.jpg/);
  assert.match(prompt, /帮我准备一条周末咖啡探店的小红书笔记/);
});

test('buildMusePrompt publish mode authorizes publish while preserving Sentinel approvals', () => {
  const prompt = buildMusePrompt({
    message: '直接发布这篇小红书图文笔记',
    safetyMode: 'publish',
  });

  assert.match(prompt, /授权.*公开发布|公开发布/);
  assert.match(prompt, /批准|Sentinel/);
  assert.match(prompt, /链接/);
  assert.match(prompt, /直接发布这篇小红书图文笔记/);
  assert.doesNotMatch(prompt, /仅允许.*保存草稿/);
});

test('buildMusePrompt standard mode creates a clean task brief without draft-save-button noise', () => {
  const prompt = buildMusePrompt({
    message: '调研最近一周小红书上关于 AI Agent 的热门话题并总结前 5 条',
    safetyMode: 'standard',
  });

  assert.match(prompt, /调研最近一周小红书上关于 AI Agent 的热门话题并总结前 5 条/);
  assert.match(prompt, /链接/);
  assert.doesNotMatch(prompt, /停留在最终「发布」按钮前/);
});

test('buildMusePrompt raw mode passes message through verbatim without wrapping', () => {
  const rawMessage = '  原样透传消息\n第二行  ';
  const prompt = buildMusePrompt({
    message: rawMessage,
    safetyMode: 'draft',
    raw: true,
    files: ['E:/a.png'],
  });

  assert.equal(prompt, rawMessage);
});

test('buildMusePrompt rejects empty message or invalid safetyMode', () => {
  assert.throws(() => buildMusePrompt({ message: '' }), /message/i);
  assert.throws(() => buildMusePrompt({ message: '   ' }), /message/i);
  assert.throws(() => buildMusePrompt({ message: 'hi', safetyMode: 'invalid' }), /safetyMode/i);
});
