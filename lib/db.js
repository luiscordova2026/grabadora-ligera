// IndexedDB con promesas. Stores: recordings (metadatos), chunks (trozos de 3 s mientras se graba),
// blobs (audio final por id) y kv (ajustes, transcripciones, resúmenes y el grafo).
const open = new Promise((res, rej) => {
  const r = indexedDB.open('grabadora-ligera', 1);
  r.onupgradeneeded = () => {
    const d = r.result;
    d.createObjectStore('recordings', { keyPath: 'id' });
    d.createObjectStore('chunks', { keyPath: ['recId', 'seq'] });
    d.createObjectStore('blobs');
    d.createObjectStore('kv');
  };
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});

function run(store, mode, fn) {
  return open.then(d => new Promise((res, rej) => {
    const tx = d.transaction(store, mode), r = fn(tx.objectStore(store));
    tx.oncomplete = () => res(r.result);
    tx.onerror = tx.onabort = () => rej(tx.error);
  }));
}

export const get = (s, k) => run(s, 'readonly', o => o.get(k));
export const all = (s, range) => run(s, 'readonly', o => o.getAll(range));
export const put = (s, v, k) => run(s, 'readwrite', o => (k === undefined ? o.put(v) : o.put(v, k)));
export const del = (s, k) => run(s, 'readwrite', o => o.delete(k));
export const chunkRange = id => IDBKeyRange.bound([id, 0], [id, Infinity]);
