import { api } from "./api";
import * as c from "./crypto";

// The master key is kept in IndexedDB as a non-extractable key, so a page
// reload doesn't ask for the password again but scripts can't read its bytes.
function store(mode, fn) {
    return new Promise((resolve, reject) => {
        const open = indexedDB.open("storage", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("keys");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction("keys", mode);
            const req = fn(tx.objectStore("keys"));
            tx.oncomplete = () => {
                db.close();
                resolve(req.result);
            };
            tx.onerror = tx.onabort = () => {
                db.close();
                reject(tx.error);
            };
        };
    });
}

const cleanName = (username) => username.trim().toLowerCase();

async function begin(username, rawMaster) {
    const masterKey = await c.importMaster(rawMaster);
    // Private windows may refuse storage; then a reload just asks to log in.
    await store("readwrite", (s) => s.put({ username, masterKey }, "current")).catch(() => {});
    return { username, masterKey };
}

export async function resume() {
    const saved = await store("readonly", (s) => s.get("current")).catch(() => null);
    if (!saved) return null;
    try {
        const { username } = await api("GET", "/api/me");
        return username === saved.username ? saved : null;
    } catch (err) {
        if (err.status === 401) return null;
        throw err;
    }
}

async function derive(username, password) {
    const { salt, iterations } = await api("POST", "/api/auth/params", { username });
    // A tampered server could ask for a weak hash to learn the password.
    if (iterations < c.PBKDF2_ITERATIONS) throw new Error("Unsafe login settings from server");
    return c.derivePassword(password, salt, iterations);
}

export async function login(name, password) {
    const username = cleanName(name);
    const { auth, wrapKey } = await derive(username, password);
    const { master_wrapped } = await api("POST", "/api/auth/login", { username, auth });
    return begin(username, await c.unwrapMaster(wrapKey, master_wrapped));
}

export async function signup(invite, name, password) {
    const username = cleanName(name);
    const master = c.newMasterKey();
    const recoveryKey = c.newRecoveryKey();
    await api("POST", "/api/auth/signup", {
        invite,
        username,
        ...(await c.passwordCredentials(password, master)),
        ...(await c.recoveryCredentials(recoveryKey, master)),
    });
    return { session: await begin(username, master), recoveryKey };
}

export async function recover(name, recoveryKey, newPassword) {
    const username = cleanName(name);
    const { auth: recovery_auth, wrapKey } = await c.deriveRecovery(recoveryKey);
    const { master_recovery } = await api("POST", "/api/auth/recover", { username, recovery_auth });
    const master = await c.unwrapMaster(wrapKey, master_recovery, "recovery");
    await api("POST", "/api/auth/recover/finish", {
        username,
        recovery_auth,
        ...(await c.passwordCredentials(newPassword, master)),
    });
    return begin(username, master);
}

export async function changePassword(username, current, next) {
    const { auth, wrapKey } = await derive(username, current);
    // Logging in again returns the wrapped master key and proves the password.
    const { master_wrapped } = await api("POST", "/api/auth/login", { username, auth });
    const master = await c.unwrapMaster(wrapKey, master_wrapped);
    await api("POST", "/api/auth/password", {
        current_auth: auth,
        ...(await c.passwordCredentials(next, master)),
    });
}

export async function logout() {
    await store("readwrite", (s) => s.clear()).catch(() => {});
    await api("POST", "/api/auth/logout").catch(() => {});
}
