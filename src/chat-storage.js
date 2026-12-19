import { passageHint, rememberPassage } from './chat-passage.js';
import { isPassage } from './chat.js';
import { serverDrawing } from './server-storage.js';
import { currentDrawing, groupVersions, selectVersion } from '../server/linghuashi-storage/image-versions.mjs';
import { canRecoverGeneration } from './generation-recovery.js';

const requestResult = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export function createChatSync(sync, now = Date.now) {
  let active;
  let state;
  return async (chatKey, location) => {
    const key = JSON.stringify([chatKey, location]);
    while (active) {
      const pending = active;
      const result = await pending.promise;
      if (pending.key === key) return result;
    }
    if (state?.key !== key) state = { key, failures: 0, retryAt: 0 };
    if (now() < state.retryAt) return false;
    const attempt = { key };
    active = attempt;
    attempt.promise = Promise.resolve().then(() => sync(chatKey)).then(() => {
      state.failures = 0;
      state.retryAt = 0;
      return true;
    }, () => {
      state.failures++;
      state.retryAt = now() + Math.min(60000, 15000 * 2 ** Math.min(state.failures - 1, 2));
      return false;
    });
    try { return await attempt.promise; }
    finally { if (active === attempt) active = null; }
  };
}

export async function openChatStore(account, { mode = () => 'browser', request: serverRequest, ownsRequest = () => false } = {}) {
  const request = indexedDB.open(`linghuashi-drawings-v1:st:${encodeURIComponent(account)}`, 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('drawings', { keyPath: 'id' });
    request.result.createObjectStore('meta', { keyPath: 'key' });
  };
  const db = await requestResult(request);
  db.onversionchange = () => db.close();
  const key = (id) => `chat-slot:${id}`;
  const mutate = (id, change) => new Promise((resolve, reject) => {
    const transaction = db.transaction('meta', 'readwrite');
    const store = transaction.objectStore('meta');
    let result;
    const read = store.get(key(id));
    read.onsuccess = () => {
      result = change(read.result);
      if (result) store.put({ ...result, key: key(id) });
      if (!read.result && isPassage(result?.binding)) store.put(passageHint(result.binding));
    };
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(transaction.error || new Error('聊天任务记录保存失败'));
    transaction.onerror = () => {};
  });
  const local = {
    get: (id) => requestResult(db.transaction('meta', 'readonly').objectStore('meta').get(key(id))),
    reserve: (binding, requestId, force) => mutate(binding.id, (previous) => {
      if (previous && !force) return null;
      return { binding, requestId, status: 'preparing', savedIds: [],
        ...(previous?.assistant ? { assistant: previous.assistant } : {}), updatedAt: Date.now() };
    }),
    update: (id, requestId, value) => mutate(id, (previous) => {
      if (!previous || previous.requestId !== requestId) return null;
      return { ...previous, ...value, updatedAt: Date.now() };
    }),
    image: async (id) => currentDrawing(await requestResult(db.transaction('drawings', 'readonly').objectStore('drawings').getAll()), id),
    close: () => db.close(),
  };
  const changeImages = (change) => new Promise((resolve, reject) => {
    const transaction = db.transaction('drawings', 'readwrite'), store = transaction.objectStore('drawings');
    const read = store.getAll();
    let failure;
    read.onsuccess = () => {
      try { change(read.result).forEach((row) => store.put(row)); }
      catch (error) { failure = error; transaction.abort(); }
    };
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(failure || transaction.error || new Error('图片记录保存失败'));
    transaction.onerror = () => {};
  });
  const locations = new Map();
  const records = new Map();
  // Only hints: always re-bind to the message and check the actual record.
  // Avoid twelve storage reads per visible message on every reconciliation.
  const passages = new Map();
  const hints = await requestResult(db.transaction('meta', 'readonly').objectStore('meta')
    .getAllKeys(IDBKeyRange.bound('chat-passage:', 'chat-passage;')));
  for (const hint of hints) {
    const [, branch, number] = hint.split(':');
    rememberPassage(passages, { kind: 'smart', branch, slot: Number(number) });
  }
  const serverImages = new Set();
  let syncedChat;
  let syncedRecords = new Map();
  const fastRecords = new Map();
  const writes = new Map();
  let writeClock = 0;
  let taskRecords = new Map();
  let allTasks = [];
  let browserRows;
  let serverRows;
  const imageSnapshots = new Map();
  const freshImages = new Set();
  const invalidateImages = (keepLoading = false, force = false) => {
    if (force || !keepLoading || freshImages.has('browser')) browserRows = null;
    if (force || !keepLoading || freshImages.has('server')) serverRows = null;
    if (!keepLoading || force) imageSnapshots.clear();
    freshImages.clear();
  };
  const imageRows = (location) => {
    if (location === 'server' && serverRequest) {
      if (!serverRows) {
        const pending = serverRequest('list').then((result) => {
          const rows = result.rows.map((row) => serverDrawing(row, account));
          if (serverRows === pending) { imageSnapshots.set('server', rows); freshImages.add('server'); }
          return rows;
        }).catch((error) => { if (serverRows === pending) serverRows = null; throw error; });
        serverRows = pending;
      }
      return serverRows;
    }
    if (!browserRows) {
      const pending = requestResult(db.transaction('drawings', 'readonly').objectStore('drawings').getAll()).then((rows) => {
        if (browserRows === pending) { imageSnapshots.set('browser', rows); freshImages.add('browser'); }
        return rows;
      }).catch((error) => { if (browserRows === pending) browserRows = null; throw error; });
      browserRows = pending;
    }
    return browserRows;
  };
  const withTask = (row, id) => {
    const task = taskRecords.get(id);
    if (!task || row && row.requestId !== task.plan.chatRequestId && row.updatedAt > task.createdAt) return row;
    if (row?.requestId === task.plan.chatRequestId && row.status === 'completed'
      && ['paused', 'queued', 'running'].includes(task.status)) return row;
    const queuedHere = task.status === 'paused' && task.stage === 'waiting' && ownsRequest(task.plan.chatRequestId);
    return { ...row, binding: task.plan.chatBinding, requestId: task.plan.chatRequestId, taskId: task.id,
      status: queuedHere ? 'queued' : ['paused', 'uncertain'].includes(task.status) ? 'failed' : task.status,
      phase: task.phase, updatedAt: task.updatedAt,
      error: queuedHere ? '' : task.status === 'paused' ? '任务已恢复，等待手动继续' : task.error,
      recoverable: canRecoverGeneration(task),
      assistant: row?.assistant || task.plan.snapshot?.assistant,
      savedIds: [...new Set([...(row?.savedIds || []), ...task.savedIds])] };
  };
  const remember = (row, location) => {
    if (!row) return row;
    locations.set(row.binding.id, location);
    records.set(row.binding.id, row);
    if (location === 'server') for (const id of row.savedIds || []) serverImages.add(id);
    return { ...row, storageLocation: location };
  };
  return {
    passages,
    async readerData(chatKey, { ancestors = [], refresh = true } = {}) {
      if (refresh) invalidateImages();
      const keys = new Set([chatKey, ...ancestors].filter(Boolean));
      if (!keys.size) return { records: [], images: [], warnings: [] };
      const serverRecords = async () => {
        const batches = await Promise.allSettled([...keys].map((key) => serverRequest('chat/list', { chatKey: key })));
        return [batches.flatMap((batch) => batch.status === 'fulfilled' ? batch.value : []),
          batches.some((batch) => batch.status === 'rejected')];
      };
      const results = await Promise.allSettled([
        Promise.all([requestResult(db.transaction('meta', 'readonly').objectStore('meta').getAll()).then((rows) => [rows, false]), imageRows('browser')]),
        serverRequest ? Promise.all([serverRecords(), imageRows('server')]) : Promise.resolve([[[], false], []]),
      ]);
      const records = [], images = [], warnings = [];
      results.forEach((result, index) => {
        const location = index === 0 ? 'browser' : 'server';
        const warning = `${index === 0 ? '浏览器' : '酒馆服务器'}图片记录暂时无法读取，部分配图可能缺失`;
        if (result.status !== 'fulfilled') {
          warnings.push(warning);
          return;
        }
        const [[saved, incomplete], rows] = result.value;
        if (incomplete) warnings.push(warning);
        records.push(...saved.filter((row) => keys.has(row.binding?.chatKey)).map((row) => ({ ...row, storageLocation: location })));
        images.push(...rows.filter((row) => keys.has(row.chatBinding?.chatKey)).map((row) => ({ ...row, storageLocation: location })));
      });
      return { records, images, warnings };
    },
    async sync(chatKey) {
      const started = writeClock;
      invalidateImages(true);
      if (serverRequest && chatKey) {
        const tasks = await serverRequest('task/list');
        allTasks = tasks.rows.filter((task) => task.plan.chatBinding?.chatKey === chatKey);
        for (const task of allTasks) rememberPassage(passages, task.plan.chatBinding);
        taskRecords = new Map(allTasks
          .filter((task) => !task.plan.imageEdit).map((task) => [task.plan.chatBinding.id, task]));
      } else { allTasks = []; taskRecords.clear(); }
      if (mode() !== 'server' || !serverRequest || !chatKey) { syncedChat = null; return; }
      const rows = await serverRequest('chat/list', { chatKey });
      for (const row of rows) rememberPassage(passages, row.binding);
      const next = new Map(rows.map((row) => [row.binding.id, row]));
      // A scan started before a local task report must not restore its old status.
      for (const [id, row] of syncedRecords) {
        if (writes.get(id) > started && row.binding.chatKey === chatKey) next.set(id, row);
      }
      syncedChat = chatKey;
      syncedRecords = next;
      fastRecords.clear();
    },
    async get(id, { fast = false } = {}) {
      if (mode() === 'server' && serverRequest) {
        let row;
        if (syncedRecords.has(id)) row = syncedRecords.get(id);
        else if (fast && fastRecords.has(id)) row = fastRecords.get(id);
        else {
          row = await serverRequest('chat/get', { id, ...(fast ? { fast: true } : {}) });
          if (fast) fastRecords.set(id, row);
        }
        if (row) return remember(withTask(row, id), 'server');
      }
      const row = withTask(await local.get(id), id);
      const task = taskRecords.get(id);
      return remember(row, task && row?.taskId === task.id ? task.plan.storageLocation : 'browser');
    },
    async reserve(binding, requestId, force) {
      const location = mode() === 'server' && serverRequest ? 'server' : 'browser';
      const row = location === 'server'
        ? await serverRequest('chat/reserve', { binding, requestId, force, previousRequestId: records.get(binding.id)?.requestId })
        : await local.reserve(binding, requestId, force);
      if (row && isPassage(binding)) {
        rememberPassage(passages, binding);
        // This short index also restores native-server drafts before a picture exists.
        if (location === 'server') {
          await requestResult(db.transaction('meta', 'readwrite').objectStore('meta').put(passageHint(binding))).catch(() => {});
        }
      }
      if (row && location === 'server') {
        writes.set(binding.id, ++writeClock);
        syncedRecords.set(binding.id, row);
      }
      return remember(row, location);
    },
    async update(id, requestId, value) {
      const location = locations.get(id) || mode();
      const row = location === 'server' && serverRequest
        ? await serverRequest('chat/update', { id, requestId, value }) : await local.update(id, requestId, value);
      if (row && location === 'server') {
        writes.set(id, ++writeClock);
        syncedRecords.set(id, row);
      }
      if (row) {
        // A list request may have started before the generation finished and
        // resolve afterward with a stale snapshot. Discard in-flight lists when
        // a task reports saved images so the chat card reloads the new result.
        invalidateImages(true, value.status === 'completed' || Boolean(value.savedIds?.length));
        if (taskRecords.get(id)?.plan.chatRequestId === requestId) taskRecords.delete(id);
      }
      return remember(row, location);
    },
    async image(id, location = serverImages.has(id) ? 'server' : 'browser', { fast = false } = {}) {
      const rows = fast && imageSnapshots.has(location) ? imageSnapshots.get(location) : await imageRows(location);
      const row = currentDrawing(rows, id);
      return row ? { ...row, storageLocation: location } : null;
    },
    imagesReady: (location) => imageSnapshots.has(location),
    imagesFresh: (location) => freshImages.has(location),
    loadImages: imageRows,
    async versions(id, location, { fast = false } = {}) {
      const rows = fast && imageSnapshots.has(location) ? imageSnapshots.get(location) : await imageRows(location);
      return groupVersions(rows, id).map((row) => ({ ...row, storageLocation: location }));
    },
    imageTask(bindingId, groupId, location) {
      return allTasks.filter((task) => task.plan.chatBinding?.id === bindingId && task.plan.imageEdit?.groupId === groupId
        && task.plan.storageLocation === location).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))[0];
    },
    hasImageRequest(bindingId, requestId) {
      return allTasks.some((task) => task.plan.chatBinding?.id === bindingId && task.plan.imageEdit && task.plan.chatRequestId === requestId);
    },
    async favorite(id, favorite, location) {
      if (location === 'server') await serverRequest('favorite', { id, favorite });
      else await changeImages((rows) => {
        if (!rows.some((row) => row.id === id)) throw new Error('图片已经删除，请刷新聊天');
        return rows.map((row) => row.id === id ? { ...row, favorite } : row);
      });
      invalidateImages();
    },
    async selectVersion(id, location) {
      if (location === 'server') await serverRequest('version/select', { id });
      else await changeImages((rows) => selectVersion(rows, id));
      invalidateImages();
    },
    close: local.close,
  };
}
