// Local storage for Pulse: everything lives in this phone's IndexedDB, nowhere else.
const DB_NAME = "pulse";
const DB_VERSION = 1;

let dbPromise;
function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains("days")) d.createObjectStore("days", { keyPath: "d" });
        if (!d.objectStoreNames.contains("kv")) d.createObjectStore("kv");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function tx(store, mode, fn) {
  return db().then(
    (d) =>
      new Promise((resolve, reject) => {
        const t = d.transaction(store, mode);
        const s = t.objectStore(store);
        const out = fn(s);
        t.oncomplete = () => resolve(out && "result" in out ? out.result : out);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      })
  );
}

export async function allDays() {
  const rows = await tx("days", "readonly", (s) => s.getAll());
  return rows.sort((a, b) => (a.d < b.d ? -1 : 1));
}

// Merge day objects into what's stored. Nested device blocks (w = WHOOP, f = Fitbit)
// are merged key by key so a Google sync never wipes imported history.
export async function mergeDays(days) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction("days", "readwrite");
    const s = t.objectStore("days");
    let n = 0;
    for (const day of days) {
      const get = s.get(day.d);
      get.onsuccess = () => {
        const prev = get.result || { d: day.d };
        const next = { ...prev };
        for (const [k, v] of Object.entries(day)) {
          if (v && typeof v === "object" && !Array.isArray(v)) next[k] = { ...(prev[k] || {}), ...v };
          else if (v !== null && v !== undefined) next[k] = v;
        }
        s.put(next);
        n++;
      };
    }
    t.oncomplete = () => resolve(n);
    t.onerror = () => reject(t.error);
  });
}

export const kvGet = (key) => tx("kv", "readonly", (s) => s.get(key));
export const kvSet = (key, value) => tx("kv", "readwrite", (s) => s.put(value, key));

export async function wipe() {
  await tx("days", "readwrite", (s) => s.clear());
  await tx("kv", "readwrite", (s) => s.clear());
}

export async function persist() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch (_) {}
  return false;
}
