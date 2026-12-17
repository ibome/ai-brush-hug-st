import { parseImageTags } from './chat.js';
import { chatIllustrationRoute } from './chat-illustration-route.js';
import { CHAT_REPLY_WORLDBOOK } from './data/chat-reply-prompt-worldbook.js';

export const CHAT_DRAWING_MODES = Object.freeze([
  ['tavern', '随酒馆回复配图'],
  ['tags', '仅识别世界书或已有标签'],
  ['assistant', '助手分析剧情'],
]);

export function chatTagSource(settings) {
  if (['tags', 'tavern'].includes(settings.chatTagSource)) return settings.chatTagSource;
  return settings.settingsVersion ? 'tags' : 'tavern';
}

export function chatDrawingMode(settings) {
  return settings.assistant?.autoPrompt ? 'assistant' : chatTagSource(settings);
}

export function selectChatDrawingMode(settings, mode) {
  if (!CHAT_DRAWING_MODES.some(([id]) => id === mode)) return;
  settings.assistant.autoPrompt = mode === 'assistant';
  if (mode !== 'assistant') settings.chatTagSource = mode;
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
    const prompt = prefix === 'image###' && suffix === '###' ? CHAT_REPLY_WORLDBOOK : [
      '遵循当前酒馆预设和角色设定，先完成本轮正文，再为一个适合绘制的场景另起一行输出配图标签。本轮已有配图标签时不要重复添加。',
      `标签以 ${JSON.stringify(prefix)} 开头，以 ${JSON.stringify(suffix)} 结束，中间用英文描述人物外观、动作、环境和构图。`,
    ].join('\n');
    // SillyTavern IN_CHAT, depth 1, SYSTEM. Leave the user's newest message last.
    context.setExtensionPrompt(key, prompt, 1, 1, false, 0);
    applied = true;
  }
  return { start, clear };
}
