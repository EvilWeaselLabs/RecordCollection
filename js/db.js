'use strict';

// IndexedDB stores: records (details and track list), covers, links (the collection folder handle), state (position and bookmarks).
// The copies store held audio copies in version 1 and is emptied on start-up.
RC.DB = (function () {
  const STORES = ['records', 'covers', 'links', 'state'];
  const ALL = STORES.concat('copies');
  let dbp = null;

  function open() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const r = indexedDB.open('recordcollection', 1);
        r.onupgradeneeded = () => {
          for (const s of ALL) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s, { keyPath: 'id' });
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    return dbp;
  }

  async function run(stores, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      const req = fn(tx);
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Storage transaction aborted'));
    });
  }

  return {
    get: (store, id) => run(store, 'readonly', tx => tx.objectStore(store).get(id)),
    all: (store) => run(store, 'readonly', tx => tx.objectStore(store).getAll()),
    put: (store, value) => run(store, 'readwrite', tx => tx.objectStore(store).put(value)),
    del: (store, id) => run(store, 'readwrite', tx => tx.objectStore(store).delete(id)),
    putMany: (store, values) => run(store, 'readwrite', tx => { const s = tx.objectStore(store); values.forEach(v => s.put(v)); }),
    clear: (store) => run(store, 'readwrite', tx => { tx.objectStore(store).clear(); }),
    removeCopies: (id) => run('copies', 'readwrite', tx => { tx.objectStore('copies').delete(IDBKeyRange.bound(id + '/', id + '/\uffff')); }),
    removeRecord: (id) => run(ALL, 'readwrite', tx => {
      STORES.forEach(s => tx.objectStore(s).delete(id));
      tx.objectStore('copies').delete(IDBKeyRange.bound(id + '/', id + '/\uffff'));
    })
  };
})();
