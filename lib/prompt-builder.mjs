import { SAFETY_MODES } from './protocol.mjs';

export const STOP_INSTRUCTION =
  '请立刻停止当前正在执行的任务，不要继续任何未完成的外部操作，并确认已停止';

const GUARDRAILS = Object.freeze({
  draft: [
    '【执行模式与安全约束：草稿模式（默认）】',
    '1. 涉及小红书等外部平台发帖、评论、提交或任何对外写入操作时，仅允许填写内容并保存草稿，或停留在最终「发布」按钮前；严禁未经主人再次确认直接公开发布。',
    '2. 若过程中触发系统或 Sentinel 安全审批门禁（如上传文件、填写凭证等），请立即暂停并说明需要主人批准的具体动作，等待主人手动批准后继续。',
    '3. 完成后请用中文清晰汇报当前页面状态、已填写的标题/正文/标签摘要、草稿保存状态以及可访问链接，等待主人确认下一步。',
  ].join('\n'),

  publish: [
    '【执行模式与安全约束：已授权公开发布模式】',
    '1. 主人已在本次对话中明确授权执行公开发布/外部提交操作，请严格核对标题、正文、标签与附件顺序无误后完成发布。',
    '2. 必须尊重系统与 Sentinel 安全审批门禁，绝不绕过审批；若触发需要主人「批准」的动作，请暂停并说明待批准内容，等待主人手动批准后继续。',
    '3. 发布完成后请用中文回报最终发布状态与可访问的页面/笔记链接。',
  ].join('\n'),

  standard: [
    '【执行模式：常规云端任务】',
    '1. 请在云端按要求完成查询、整理、分析或计算任务，不要执行未经要求的对外公开发布或敏感账号变更。',
    '2. 完成后请用简洁、结构化的中文汇报结果；如有参考页面或产出页面，请附上完整链接。',
  ].join('\n'),
});

/**
 * Build the final instruction text sent to muse.ai.
 *
 * @param {{ message: string, safetyMode?: 'draft' | 'publish' | 'standard', raw?: boolean, files?: string[] }} options
 * @returns {string}
 */
export function buildMusePrompt({ message, safetyMode = 'draft', raw = false, files = [] } = {}) {
  if (typeof message !== 'string' || !message.trim()) {
    throw new TypeError('message must be a non-empty string');
  }

  if (raw === true) {
    return message;
  }

  if (typeof safetyMode !== 'string' || !SAFETY_MODES.includes(safetyMode)) {
    throw new RangeError(`Invalid safetyMode "${safetyMode}". Expected one of: ${SAFETY_MODES.join(', ')}`);
  }

  const sections = [GUARDRAILS[safetyMode]];

  if (Array.isArray(files) && files.length > 0) {
    const fileLines = files
      .filter((f) => typeof f === 'string' && f.trim())
      .map((f, index) => `${index + 1}. ${f.trim().split(/[\\/]/).pop()}`);
    if (fileLines.length > 0) {
      sections.push(`【已上传附件清单（按顺序）】\n${fileLines.join('\n')}`);
    }
  }

  sections.push(`【任务指令】\n${message.trim()}`);
  return sections.join('\n\n');
}
