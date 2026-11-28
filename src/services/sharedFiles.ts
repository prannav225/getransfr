/**
 * Reads files handed to the PWA by the OS share sheet.
 *
 * The service worker (sw.ts) receives the POST to /_share, stores the files in
 * IndexedDB under "pending_share" and redirects to "/?share-target=true".
 * This module picks them up on the page side and clears the entry.
 */
const DB_NAME = "SharedFilesDB";
const DB_VERSION = 2; // must match sw.ts
const STORE = "files";
const KEY = "pending_share";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Returns any pending shared files and removes them from storage. */
export async function takeSharedFiles(): Promise<File[]> {
  const db = await openDb();
  try {
    return await new Promise<File[]>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      let result: File[] = [];
      const getReq = store.get(KEY);
      getReq.onsuccess = () => {
        const value = getReq.result as unknown;
        if (Array.isArray(value)) {
          result = value.filter((v): v is File => v instanceof File);
        }
        store.delete(KEY);
      };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
