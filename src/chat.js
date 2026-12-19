import { sha256Hex } from './crypto-compat.js';

export const CHAT_SLOT_LIMIT = 16;
export const CHAT_PENDING = new Set(['preparing', 'confirming', 'queued', 'running']);
export const CHAT_DEFAULTS = Object.freeze({ auto: true, confirm: false, inline: true });

export function parseImageTags(text, prefix = 'image###', suffix = '###') {
  if (typeof text !== 'string' || !prefix || !suffix || text.length > 1000000) return [];
  const ignored = [...text.matchAll(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`/g)]
    .map((match) => [match.index, match.index + match[0].length]);
  const slots = [];
  let cursor = 0;
  while (slots.length < CHAT_SLOT_LIMIT) {
    const start = text.indexOf(prefix, cursor);
    if (start < 0) break;
    const code = ignored.find(([left, right]) => start >= left && start < right);
    if (code) { cursor = code[1]; continue; }
    const end = text.indexOf(suffix, start + prefix.length);
    if (end < 0) break;
    const nested = text.indexOf(prefix, start + prefix.length);
    if (nested >= 0 && nested < end) { cursor = nested; continue; }
    const prompt = text.slice(start + prefix.length, end).trim();
    cursor = end + suffix.length;
    if (!prompt || prompt.length > 32000) continue;
    slots.push({ index: slots.length, prompt, start, end: cursor });
  }
  return slots;
}

export function chatIdentity(context) {
  const chatId = context?.getCurrentChatId?.() ?? context?.chatId;
  const owner = context?.groupId
    ? ['group', String(context.groupId)]
    : ['character', context?.characters?.[context.characterId]?.avatar || String(context?.characterId ?? '')];
  return chatId ? JSON.stringify([...owner, String(chatId)]) : '';
}

export function eligibleMessage(message) {
  return message && !message.is_user && !message.is_system && typeof message.mes === 'string';
}

export async function digest(value) {
  return sha256Hex(new TextEncoder().encode(value));
}

function messageIdentity(context, message) {
  // Date and speaker survive message deletion/reordering; index is only a fallback.
  return message.send_date
    ? [String(message.send_date), String(message.name || '')]
    : ['undated', context.chat.indexOf(message), String(message.name || '')];
}

function slotId(chatKey, identity, { swipe, branch, slot, kind }, prompt) {
  const fields = kind === 'smart' ? ['smart', ...(slot ? [slot] : [])] : [slot, prompt];
  return digest(JSON.stringify([chatKey, identity, swipe, branch, ...fields]));
}

export async function bindAncestorSlot(context, message, slot, chatKey) {
  const binding = { ...slot.binding, chatKey };
  binding.id = await slotId(chatKey, messageIdentity(context, message), binding, slot.prompt);
  return binding;
}

export async function bindImageSlots(context, message, prefix, suffix) {
  const chatKey = chatIdentity(context);
  if (!chatKey || !eligibleMessage(message)) return [];
  const text = message.mes;
  const swipe = Number.isSafeInteger(message.swipe_id) ? message.swipe_id : 0;
  const prompts = parseImageTags(text, prefix, suffix);
  if (!prompts.length) return [];
  const branch = await digest(text);
  const identity = messageIdentity(context, message);
  return Promise.all(prompts.map(async (slot) => {
    const binding = { chatKey, branch, swipe, slot: slot.index,
      characterName: String(context.name2 || message.name || '').slice(0, 120),
      chatName: String(context.getCurrentChatId?.() ?? context.chatId ?? '').slice(0, 120),
    };
    return { ...slot, binding: { ...binding, id: await slotId(chatKey, identity, binding, slot.prompt) } };
  }));
}

// Smart slots 0–3 belong to full-reply plans. Passage slots use the remaining
// storage-compatible indices, never replacing a tag or an automatic illustration.
export const PASSAGE_FIRST = 4;
export const isPassage = (binding) => binding?.kind === 'smart' && Number.isInteger(binding.slot)
  && binding.slot >= PASSAGE_FIRST && binding.slot < CHAT_SLOT_LIMIT;

export async function bindSmartSlot(context, message, slot = 0) {
  return slot < PASSAGE_FIRST ? bindAssistantSlot(context, message, slot) : null;
}

export async function bindAssistantSlot(context, message, slot) {
  const chatKey = chatIdentity(context);
  if (!chatKey || !eligibleMessage(message) || !Number.isInteger(slot) || slot < 0 || slot >= CHAT_SLOT_LIMIT) return null;
  const branch = await digest(message.mes);
  const swipe = Number.isSafeInteger(message.swipe_id) ? message.swipe_id : 0;
  const binding = { chatKey, branch, swipe, slot, kind: 'smart',
    characterName: String(context.name2 || message.name || '').slice(0, 120),
    chatName: String(context.getCurrentChatId?.() ?? context.chatId ?? '').slice(0, 120),
  };
  return { index: slot, prompt: '', binding: { ...binding, id: await slotId(chatKey, messageIdentity(context, message), binding, '') } };
}

export function bindingIsCurrent(entry, context, settings) {
  if (!settings.enabled || chatIdentity(context) !== entry.binding.chatKey
    || !context.chat.includes(entry.message) || !eligibleMessage(entry.message)
    || entry.message.mes !== entry.text
    || (entry.message.swipe_id || 0) !== entry.binding.swipe) return false;
  if (entry.binding.kind === 'smart') return true;
  const slots = parseImageTags(entry.message.mes, settings.triggerPrefix, settings.triggerSuffix);
  return slots[entry.binding.slot]?.prompt === entry.prompt;
}

export function validBinding(value) {
  return value && /^[a-f0-9]{64}$/.test(value.id) && /^[a-f0-9]{64}$/.test(value.branch)
    && typeof value.chatKey === 'string' && value.chatKey.length <= 2048
    && Number.isSafeInteger(value.swipe) && value.swipe >= 0
    && Number.isSafeInteger(value.slot) && value.slot >= 0 && value.slot < CHAT_SLOT_LIMIT;
}
