import { debugLog, debugId, debugError, debugFile } from './debug-log.js';
const DB_NAME = 'jyonn-photo-archive';
const DB_VERSION = 3;
const STORE = 'photos';
const ASSET_STORE = 'assets';

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      const photos = db.objectStoreNames.contains(STORE)
        ? request.transaction.objectStore(STORE)
        : db.createObjectStore(STORE, { keyPath: 'id' });
      if (!photos.indexNames.contains('collectionId')) photos.createIndex('collectionId', 'collectionId');
      if (!db.objectStoreNames.contains(ASSET_STORE)) db.createObjectStore(ASSET_STORE, { keyPath: 'id' });
    };
    let blocked = false;
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      if (blocked) database.close();
      else resolve(database);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('其他标签页正在使用旧版相册，请关闭后重试。'));
    };
  });
}

async function transaction(mode, callback) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    let tx;
    try {
    tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    callback(store);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { debugLog('IndexedDB 事务错误', debugError(tx.error)); db.close(); reject(tx.error); };
    tx.onabort = () => { debugLog('IndexedDB 事务中止', debugError(tx.error)); db.close(); reject(tx.error || new Error('IndexedDB transaction aborted')); };
    } catch (error) { debugLog('IndexedDB 构造事务或 put 失败', debugError(error)); db.close(); reject(error); }
  });
}

export function photoId(file, collectionId = 'default') {
  return `${collectionId}:${file.name}:${file.size}:${file.lastModified}`;
}

export async function savePhoto(item) {
  const trace = debugId(), start = performance.now();
  debugLog('照片本地保存开始', {trace, state: item.cloudSyncStatus || 'local', ...debugFile(item.file)});
  const slow = setTimeout(() => debugLog('照片本地保存等待超过15秒', {trace}), 15000);
  const record = {
    id: item.id,
    collectionId: item.collectionId,
    file: item.file,
    thumbnail: item.thumbnail || null,
    width: item.width,
    height: item.height,
    exif: item.exif,
    place: item.place || '',
    places: item.places || {},
    placeEdited: Boolean(item.placeEdited),
    placeEditedByService: item.placeEditedByService || {},
    placeService: item.placeService || '',
    locationSource: item.locationSource || '',
    cropY: Number.isFinite(item.cropY) ? item.cropY : 50,
    cropX: Number.isFinite(item.cropX) ? item.cropX : 50,
    cropMode: item.cropMode || 'window',
    cloudSyncStatus: item.cloudSyncStatus || '',
    cloudUpdatedAt: Number(item.cloudUpdatedAt) || 0,
    cloudDeleted: Boolean(item.cloudDeleted),
    createdAt: item.createdAt,
  };
  try {
    await transaction('readwrite', store => store.put(record));
    debugLog('照片本地保存完成', {trace, ms: Math.round(performance.now() - start)});
  } catch (error) { debugLog('照片本地保存失败', {trace, ...debugError(error)}); throw error; }
  finally { clearTimeout(slow); }
}

export async function removePhoto(id) {
  return removePhotos([id]);
}

export async function removePhotos(ids) {
  await transaction('readwrite', store => ids.forEach(id => store.delete(id)));
}

export async function loadPhotos(collectionId) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const store = tx.objectStore(STORE);
    const request = collectionId === undefined ? store.getAll() : store.index('collectionId').getAll(collectionId);
    request.onsuccess = () => resolve(request.result.sort((a, b) => a.createdAt - b.createdAt));
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => db.close();
  });
}

export async function saveAsset(id, blob) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ASSET_STORE, 'readwrite');
    tx.objectStore(ASSET_STORE).put({ id, blob, updatedAt: Date.now() });
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export async function loadAsset(id) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ASSET_STORE, 'readonly');
    const request = tx.objectStore(ASSET_STORE).get(id);
    request.onsuccess = () => resolve(request.result?.blob || null);
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => db.close();
  });
}

export async function loadAssets(prefix = '') {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ASSET_STORE, 'readonly');
    const request = tx.objectStore(ASSET_STORE).getAll();
    request.onsuccess = () => resolve(request.result
      .filter(asset => asset.id.startsWith(prefix))
      .sort((a, b) => a.updatedAt - b.updatedAt));
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => db.close();
  });
}

export async function removeAsset(id) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ASSET_STORE, 'readwrite');
    tx.objectStore(ASSET_STORE).delete(id);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}
