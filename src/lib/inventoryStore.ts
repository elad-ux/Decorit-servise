/**
 * What the count screen keeps on the device, in IndexedDB:
 *  - catalog: the item list with its version (loaded from the server in pages);
 *  - queue: operations not yet confirmed by the server, in order, per user;
 *  - rejected: operations the server refused (shown to the counter, never silently lost).
 * Logging out does not clear any of it. Only the user who queued an op sends it.
 */
import type { ItemTuple } from "./inventoryMatch";
import type { Op } from "./inventoryLines";

const DB = "decorit-inventory";
const VERSION = 1;

export interface QueuedOp {
  seq?: number;
  phone: string;
  countId: string;
  op: Op;
  queuedAt: string;
}

export interface RejectedOp extends QueuedOp {
  error: string;
  rejectedAt: string;
}

export interface StoredCatalog {
  version: string;
  items: ItemTuple[];
  links: [string, string][];
  savedAt: string;
}

let dbp: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains("catalog")) d.createObjectStore("catalog");
      if (!d.objectStoreNames.contains("queue")) d.createObjectStore("queue", { keyPath: "seq", autoIncrement: true });
      if (!d.objectStoreNames.contains("rejected")) d.createObjectStore("rejected", { keyPath: "seq", autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbp = null;
      reject(req.error);
    };
  });
  return dbp;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const t = d.transaction(store, mode);
        const s = t.objectStore(store);
        const r = fn(s);
        let result: T;
        if (r) r.onsuccess = () => (result = r.result);
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

export const loadCatalog = () => tx<StoredCatalog | undefined>("catalog", "readonly", (s) => s.get("current"));
export const saveCatalog = (c: StoredCatalog) => tx<IDBValidKey>("catalog", "readwrite", (s) => s.put(c, "current"));

export const enqueue = (q: QueuedOp) => tx<IDBValidKey>("queue", "readwrite", (s) => s.add(q));
export const allQueued = () => tx<QueuedOp[]>("queue", "readonly", (s) => s.getAll());
export const allRejected = () => tx<RejectedOp[]>("rejected", "readonly", (s) => s.getAll());

/** Removes confirmed ops and moves refused ones to "rejected", in one transaction. */
export function settle(done: number[], refused: { q: QueuedOp; error: string }[]): Promise<void> {
  return db().then(
    (d) =>
      new Promise<void>((resolve, reject) => {
        const t = d.transaction(["queue", "rejected"], "readwrite");
        const qs = t.objectStore("queue");
        const rs = t.objectStore("rejected");
        for (const seq of done) qs.delete(seq);
        for (const { q, error } of refused) {
          if (q.seq !== undefined) qs.delete(q.seq);
          const r: RejectedOp = { phone: q.phone, countId: q.countId, op: q.op, queuedAt: q.queuedAt, error, rejectedAt: new Date().toISOString() };
          rs.add(r);
        }
        t.oncomplete = () => resolve();
        t.onerror = () => reject(t.error);
      }),
  );
}

export function clearRejected(phone: string, countId: string): Promise<void> {
  return allRejected().then((list) =>
    db().then(
      (d) =>
        new Promise<void>((resolve, reject) => {
          const t = d.transaction("rejected", "readwrite");
          const s = t.objectStore("rejected");
          for (const r of list) if (r.phone === phone && r.countId === countId && r.seq !== undefined) s.delete(r.seq);
          t.oncomplete = () => resolve();
          t.onerror = () => reject(t.error);
        }),
    ),
  );
}

/** Small per-device values (current zone, undo stack, last pick per shared barcode). */
export const local = {
  get<T>(key: string, fallback: T): T {
    try {
      const v = localStorage.getItem(`inv:${key}`);
      return v === null ? fallback : (JSON.parse(v) as T);
    } catch {
      return fallback;
    }
  },
  set(key: string, v: unknown) {
    try {
      localStorage.setItem(`inv:${key}`, JSON.stringify(v));
    } catch {
      // storage full or blocked: the queue in IndexedDB is what matters
    }
  },
};

export function newId(): string {
  const c: Crypto = globalThis.crypto;
  if (typeof c.randomUUID === "function") return c.randomUUID();
  // Fallback for old browsers: RFC 4122 v4 from getRandomValues.
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
