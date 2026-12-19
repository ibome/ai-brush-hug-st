import { CHAT_SLOT_LIMIT, PASSAGE_FIRST, isPassage } from './chat.js';

export const PASSAGE_LIMIT = 32000;
export const passageHint = (binding) => ({ key: 'chat-passage:' + binding.branch + ':' + binding.slot });

// Do not expand lastMessage from the chat preset or save temporary state for
// a whole reply when the user explicitly scoped the request to a passage.
export const passageOptions = (options) => ({ ...options, presetMode: 'none', rememberState: false,
  inputOnly: false, illustrationCount: 1 });

const compact = (text) => text.replace(/\s+/g, ' ').trim();

// The storage protocol already retains an anchor. Keep a short quote plus the
// visible paragraph number for repeated dialogue, never the full source message.
export function selectedPassage(rows) {
  if (!rows.length) throw new Error('请先选择一段正文');
  const text = rows.map((row) => row.text.trim()).filter(Boolean).join('\n');
  if (!text) throw new Error('请选择聊天正文，不要选择图片或代码');
  if (text.length > PASSAGE_LIMIT) throw new Error('选中文字超过 32000 字，请缩短选段');
  const last = rows.at(-1);
  const quote = Array.from(compact(last.text)).slice(-120).join('');
  return { text, anchor: `第${last.number}段：${quote}` };
}

export function passageLocation(rows, anchor) {
  const match = /^第(\d+)段：(.+)$/u.exec(anchor || '');
  if (!match) return null;
  const matches = rows.filter((row) => compact(row.text).includes(match[2]));
  return matches.find((row) => row.number === Number(match[1])) || (matches.length === 1 ? matches[0] : null);
}

export function passageReaderEnd(body, anchor) {
  const rows = [];
  for (const line of body.matchAll(/[^\r\n]+/g)) {
    const text = line[0].replace(/[*_~`]/g, '').trim();
    if (text) rows.push({ number: rows.length + 1, text, end: line.index + line[0].length });
  }
  return passageLocation(rows, anchor)?.end ?? body.length;
}

export function rememberPassage(index, binding) {
  if (!isPassage(binding) || !/^[a-f0-9]{64}$/.test(binding.branch)) return;
  if (!index.has(binding.branch)) index.set(binding.branch, new Set());
  index.get(binding.branch).add(binding.slot);
}

export function passageNumbers(branch, ...indexes) {
  const numbers = new Set();
  for (const index of indexes) for (const number of index?.get(branch) || []) numbers.add(number);
  return [...numbers].sort((a, b) => a - b);
}

export async function freePassageSlot(makeSlot, occupied) {
  for (let number = PASSAGE_FIRST; number < CHAT_SLOT_LIMIT; number++) {
    const slot = await makeSlot(number);
    if (!slot) throw new Error('原回复已变化，请重新选择');
    if (!await occupied(slot)) return slot;
  }
  throw new Error(`这条回复已有 ${CHAT_SLOT_LIMIT - PASSAGE_FIRST} 个选段任务，请在原图上使用「修改提示词」`);
}

export function pinPassage(plan, anchor) {
  plan.anchor = anchor;
  if (plan.illustrations?.length) plan.illustrations[0].anchor = anchor;
  return plan;
}
