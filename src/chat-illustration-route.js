import { assistantForTask } from './prompt-assistant.js';
import { imageReadiness, assistantReadiness } from './start-guide.js';

export function chatIllustrationRoute(settings, context, includeWriter) {
  const provider = settings.provider || 'novelai';
  const services = { novelai: 'NovelAI', openai: 'OpenAI 兼容', comfyui: 'ComfyUI', sdwebui: 'SDWebUI' };
  const params = provider === 'comfyui' ? settings.comfyui?.params : settings[provider];
  const model = params?.model ?? ({ novelai: 'nai-diffusion-4-5-full', openai: 'gpt-image-2' }[provider] || '');
  const conn = settings.connections?.[provider] || {};
  const image = imageReadiness({ provider, endpoint: conn.endpoint || (provider === 'openai' ? settings.openaiEndpoint : ''),
    hasKey: Boolean(conn.keyRef), auth: conn.auth, model, workflowReady: Boolean(settings.comfyui?.graph && settings.comfyui?.mapping?.positive) });
  const rows = [];
  if (includeWriter) {
    const options = assistantForTask(settings.assistant, 'illustrate');
    let current = options.tavernModel;
    if (options.source === 'tavern' && !current && context.mainApi === 'openai') {
      try { current = context.getChatCompletionModel?.(context.chatCompletionSettings); } catch { /* Host may still be loading. */ }
    }
    const api = options.source === 'api';
    const writer = assistantReadiness({ ...options, hasKey: Boolean(options.keyRef), installed: true, model: api ? options.model : current || '', tavernCurrent: current });
    rows.push({ label: '写提示词', value: api ? `独立 API · ${options.model || '未选模型'}` : `跟随酒馆 · ${current || '酒馆当前模型'}`,
      missing: !writer.canSubmit ? writer.label : api && !options.keyRef ? '文字秘钥未配置' : '', page: 'assistant', usesHostModel: !api && !current });
  }
  rows.push({ label: includeWriter ? '生成图片' : '已识别聊天标签，直接出图', value: `${services[provider]} · ${model || params?.checkpoint || settings[provider]?.name || '服务当前模型'}`,
    missing: !image.canSubmit ? image.label : '', page: 'connection' });
  return rows;
}
