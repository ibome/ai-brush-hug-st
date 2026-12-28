import { CHAT_SLOT_LIMIT, parseImageTags } from './chat.js';
import { chatIllustrationRoute } from './chat-illustration-route.js';
import { CHAT_REPLY_WORLDBOOK } from './data/chat-reply-prompt-worldbook.js';

export const CHAT_DRAWING_MODES = Object.freeze([
  ['tavern', '随酒馆回复配图'],
  ['tags', '仅识别世界书或已有标签'],
  ['assistant', '助手分析剧情'],
]);

export const REPLY_COUNT_CHOICES = Object.freeze(['auto', '1', '2', '3', '4', 'custom']);

export function validReplyCount(value) {
  return Number.isInteger(value) && value >= 1 && value <= CHAT_SLOT_LIMIT;
}

// Zero means the original prompt and the user's batch settings are untouched.
export function fixedReplyCount(settings) {
  const choice = settings.chatReplyCount;
  if (chatDrawingMode(settings) !== 'tavern' || !REPLY_COUNT_CHOICES.includes(choice) || choice === 'auto') return 0;
  if (choice !== 'custom') return Number(choice);
  return validReplyCount(settings.chatReplyCustomCount) ? settings.chatReplyCustomCount : 1;
}

export function replyTagPolicy(settings, binding, automatic) {
  if (!automatic || binding.kind === 'smart') return 'preset';
  const count = fixedReplyCount(settings);
  if (!count) return 'preset';
  // Keep all bindings visible and clickable; limit only automatic submissions.
  return binding.slot < count ? 'single' : 'manual';
}

export function chatTagSource(settings) {
  // Schema 1 had no built-in reply option. A stale 'tavern' field must not inject rules on upgrade.
  if (Number(settings.settingsVersion) === 1) return 'tags';
  if (['tags', 'tavern'].includes(settings.chatTagSource)) return settings.chatTagSource;
  return settings.settingsVersion ? 'tags' : 'tavern';
}

export function chatDrawingMode(settings) {
  return settings.assistant?.autoPrompt ? 'assistant' : chatTagSource(settings);
}

export function selectChatDrawingMode(settings, mode) {
  if (!CHAT_DRAWING_MODES.some(([id]) => id === mode)) return;
  if (Number(settings.settingsVersion) === 1) {
    settings.chatTagSource = 'tags';
    settings.settingsVersion = 2;
  }
  settings.assistant.autoPrompt = mode === 'assistant';
  if (mode !== 'assistant') settings.chatTagSource = mode;
}

function instructionFor(prefix, suffix, count) {
  const quantity = `本轮需要配图时，恰好输出 ${count} 个配图标签，每个标签对应一个不同的画面，不要重复同一场景`;
  if (prefix === 'image###' && suffix === '###') {
    if (!count) return CHAT_REPLY_WORLDBOOK;
    // Change only this request. The stock prompt uses a minimum, not a fixed target.
    return CHAT_REPLY_WORLDBOOK
      .replace('{{setvar::图片总数::1~2}}', `{{setvar::图片总数::${count}}}`)
      .replace('每次回复至少包含{{getvar::图片总数}}张图片', quantity);
  }
  return [
    count ? `遵循当前酒馆预设和角色设定，正常完成正文。${quantity}，在对应段落后另起一行插入。`
      : '遵循当前酒馆预设和角色设定，先完成本轮正文，再为一个适合绘制的场景另起一行输出配图标签。本轮已有配图标签时不要重复添加。',
    `标签以 ${JSON.stringify(prefix)} 开头，以 ${JSON.stringify(suffix)} 结束，中间用英文描述人物外观、动作、环境和构图。`,
  ].join('\n');
}

export function createChatReplyPrompt(getContext, settings) {
  const key = 'linghuashi_chat_illustration';
  let applied = false;
  function clear() {
    if (applied) getContext()?.setExtensionPrompt?.(key, '', 1, 1, false, 0);
    applied = false;
  }
  function start(type, options, dryRun) {
    if (dryRun) return;
    clear();
    const state = settings();
    if (state.enabled === false || state.auto === false || chatDrawingMode(state) !== 'tavern'
      || !['normal', 'regenerate', 'swipe', 'continue'].includes(type) || options?.quiet_prompt) return;
    const context = getContext();
    if (!context?.setExtensionPrompt || chatIllustrationRoute(state, context, false)[0].missing) return;
    const prefix = state.triggerPrefix || 'image###', suffix = state.triggerSuffix || '###';
    if (type === 'continue' && parseImageTags(context.chat?.at(-1)?.mes, prefix, suffix).length) return;
    const prompt = instructionFor(prefix, suffix, fixedReplyCount(state));
    // SillyTavern IN_CHAT, depth 1, SYSTEM. Leave the user's newest message last.
    context.setExtensionPrompt(key, prompt, 1, 1, false, 0);
    applied = true;
  }
  return { start, clear };
}
