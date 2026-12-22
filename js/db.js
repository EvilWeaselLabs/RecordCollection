'use strict';

// IndexedDB stores: records (details and track list), covers, links (the collection folder and the media server), state (position and bookmarks), copies (tracks downloaded from the media server).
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

  async function change(stores, id, fn) {
    let out;
    await run(stores, 'readwrite', tx => {
      const got = [];
      let left = stores.length;
      stores.forEach((s, i) => {
        tx.objectStore(s).get(id).onsuccess = e => {
          got[i] = e.target.result;
          if (--left) return;
          out = fn(got);
          if (out) out.forEach((v, k) => { if (v) tx.objectStore(stores[k]).put(v); });
        };
      });
    });
    return out;
  }

  return {
    get: (store, id) => run(store, 'readonly', tx => tx.objectStore(store).get(id)),
    all: (store) => run(store, 'readonly', tx => tx.objectStore(store).getAll()),
    keys: (store) => run(store, 'readonly', tx => tx.objectStore(store).getAllKeys()),
    put: (store, value) => run(store, 'readwrite', tx => tx.objectStore(store).put(value)),
    del: (store, id) => run(store, 'readwrite', tx => tx.objectStore(store).delete(id)),
    // Changes one stored value in a single step: fn gets it and returns what to store, or nothing to leave it alone.
    patch: (store, id, fn) => change([store], id, v => { const n = fn(v[0]); return n && [n]; }).then(v => v && v[0]),
    // The same for a record and its listening data together.
    patchRecord: (id, fn) => change(['records', 'state'], id, v => fn(v[0], v[1])),
    // A record and its listening data, read together.
    record: async (id) => {
      const v = [];
      await run(['records', 'state'], 'readonly', tx => { ['records', 'state'].forEach((s, i) => { tx.objectStore(s).get(id).onsuccess = e => { v[i] = e.target.result; }; }); });
      return { rec: v[0], state: v[1] };
    },
    // Copies the named fields of each value onto its stored one.
    putFields: (store, values, fields) => run(store, 'readwrite', tx => {
      const s = tx.objectStore(store);
      for (const v of values) {
        s.get(v.id).onsuccess = e => {
          const old = e.target.result;
          if (!old) return;
          for (const f of fields) if (v[f] === undefined) delete old[f]; else old[f] = v[f];
          s.put(old);
        };
      }
    }),
    putMany: (store, values) => run(store, 'readwrite', tx => { const s = tx.objectStore(store); values.forEach(v => s.put(v)); }),
    clear: (store) => run(store, 'readwrite', tx => { tx.objectStore(store).clear(); }),
    delMany: (store, ids) => run(store, 'readwrite', tx => { const s = tx.objectStore(store); ids.forEach(id => s.delete(id)); }),
    removeRecord: (id) => run(STORES, 'readwrite', tx => { STORES.forEach(s => tx.objectStore(s).delete(id)); })
  };
})();
