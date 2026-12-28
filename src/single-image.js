// Call only on a task snapshot, never on the saved workshop preset.
export function requestSingleImage(snapshot, { comic = false } = {}) {
  const params = snapshot.params || snapshot.config.params;
  if (snapshot.provider === 'novelai') params.nSamples = 1;
  if (snapshot.provider === 'sdwebui') params.batch = 1;
  if (snapshot.provider === 'openai') {
    params.n = 1;
    let extra;
    try { extra = JSON.parse(params.extra || '{}'); }
    catch { throw new Error('附加参数必须是有效 JSON 对象'); }
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw new Error('附加参数必须是 JSON 对象');
    delete extra.n;
    for (const key of ['n_samples', 'batch_size', 'batch_count']) if (Object.hasOwn(extra, key)) extra[key] = 1;
    if (comic && Object.hasOwn(extra, 'seed')) extra.seed = -1;
    params.extra = JSON.stringify(extra);
  }
  if (snapshot.provider === 'comfyui') {
    params.batchSize = 1;
    params.batch = 1;
    if (!snapshot.config.mapping.batch && Object.values(snapshot.config.graph).some((node) => Number(node.inputs?.batch_size) > 1)) {
      throw new Error(`${comic ? '漫画每格' : '固定数量配图每个画面'}仅生成 1 张，请先在 ComfyUI 工作流映射批量数量或将 batch_size 设为 1`);
    }
  }
}
