import type { Item } from "./types";

// The key exists only in the active page's memory. Reloading requires online authentication.
let sessionKey: CryptoKey | undefined;
let sessionKeyRequest: Promise<CryptoKey> | undefined;
let currentActor: string | undefined;
let sessionEpoch = 0;
type Snapshot = {
  actor: string;
  synced_at: string;
  expires_at: number;
  items: Item[];
};
function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("schoolflow-confirmed-cache", 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore("snapshots");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function cacheConfirmed(
  actor: string,
  items: Item[],
  syncedAt: string,
) {
  if (!globalThis.crypto?.subtle || !globalThis.indexedDB) return;
  if (currentActor !== actor) {
    const clearing = clearCache();
    const resetEpoch = sessionEpoch;
    await clearing;
    if (resetEpoch !== sessionEpoch) return;
    currentActor = actor;
  }
  const epoch = sessionEpoch;
  sessionKeyRequest ??= crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  const key = await sessionKeyRequest;
  if (epoch !== sessionEpoch || currentActor !== actor) return;
  sessionKey = key;
  const minimal = items.map((item) => ({
    ...item,
    evidence: [],
    source_document_id: null,
    value: {
      ...item.value,
      description: "",
      date_expression: "",
      condition_text: "",
      checklist: [],
      amount_jpy: null,
      payment_method_note: "",
    },
  }));
  const snapshot: Snapshot = {
    actor,
    synced_at: syncedAt,
    expires_at: Date.now() + 24 * 60 * 60 * 1000,
    items: minimal,
  };
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(JSON.stringify(snapshot)),
  );
  if (epoch !== sessionEpoch || currentActor !== actor) return;
  const db = await openDb();
  if (epoch !== sessionEpoch || currentActor !== actor) {
    db.close();
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction("snapshots", "readwrite");
    transaction.objectStore("snapshots").put({ iv, ciphertext }, "confirmed");
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
  db.close();
}
export async function readCache(actor: string): Promise<Snapshot | null> {
  if (!sessionKey || currentActor !== actor) return null;
  try {
    const db = await openDb();
    const stored = await new Promise<
      { iv: Uint8Array<ArrayBuffer>; ciphertext: ArrayBuffer } | undefined
    >((resolve, reject) => {
      const request = db
        .transaction("snapshots")
        .objectStore("snapshots")
        .get("confirmed");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
    if (!stored) return null;
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: stored.iv },
      sessionKey,
      stored.ciphertext,
    );
    const snapshot = JSON.parse(new TextDecoder().decode(plain)) as Snapshot;
    if (snapshot.actor !== actor || snapshot.expires_at < Date.now()) {
      await clearCache();
      return null;
    }
    return snapshot;
  } catch {
    return null;
  }
}
export async function clearCache() {
  sessionEpoch++;
  sessionKey = undefined;
  sessionKeyRequest = undefined;
  currentActor = undefined;
  if (!globalThis.indexedDB) return;
  try {
    const db = await openDb();
    const transaction = db.transaction("snapshots", "readwrite");
    transaction.objectStore("snapshots").clear();
    db.close();
  } catch {
    /* Cache is optional and cannot prevent logout. */
  }
}
