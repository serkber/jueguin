// IndexedDB record of the project folder picked in the browser (a FileSystemDirectoryHandle), shared by the page
// (src/projectStorage.ts) and the folder service worker (src/storageSw.ts). No record = the dev server is used.

const DB_NAME = 'jueguin-project';
const STORE = 'folder';
const KEY = 'root';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export async function getProjectFolder(): Promise<FileSystemDirectoryHandle | null> {
  try {
    return (await run<FileSystemDirectoryHandle | undefined>('readonly', (s) => s.get(KEY))) ?? null;
  } catch {
    return null;
  }
}

export async function setProjectFolder(handle: FileSystemDirectoryHandle): Promise<void> {
  await run('readwrite', (s) => s.put(handle, KEY));
}

export async function clearProjectFolder(): Promise<void> {
  await run('readwrite', (s) => s.delete(KEY));
}

/** Read / write permission state of a stored handle ('granted', 'prompt' or 'denied'). */
export async function folderPermission(handle: FileSystemDirectoryHandle, request = false): Promise<PermissionState> {
  const h = handle as FileSystemDirectoryHandle & {
    queryPermission(d: { mode: 'readwrite' }): Promise<PermissionState>;
    requestPermission(d: { mode: 'readwrite' }): Promise<PermissionState>;
  };
  return request ? h.requestPermission({ mode: 'readwrite' }) : h.queryPermission({ mode: 'readwrite' });
}
