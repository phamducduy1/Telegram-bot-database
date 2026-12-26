// All encryption happens here, in the browser. The server only ever sees
// ciphertext and hashes. Also imported by the Node tests, so: WebCrypto only.
//
//   password --PBKDF2--HKDF--> auth value (sent at login) + wrapping key (kept)
//   master key   random, wrapped by the password and, separately, the recovery key
//   file key     random per file, wrapped by the master key
//   file key     encrypts the file's chunks and its metadata (name, type, ...)
//   share secret random per link --HKDF--> token (sent) + key that wraps the
//                file key or encrypts a text. The secret stays in the link's # part.
//
// Every ciphertext is bound to its purpose, file and position, so the server
// cannot swap chunks, names or keys around without decryption failing.

const subtle = globalThis.crypto.subtle;
const utf8 = new TextEncoder();
const GCM = "AES-GCM";
const IV_BYTES = 12;

export const PBKDF2_ITERATIONS = 600_000;
export const CHUNK_SIZE = 19 * 1024 * 1024; // Telegram bots can fetch max 20 MB
export const CHUNK_OVERHEAD = IV_BYTES + 16; // IV + GCM tag

const random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

export function toBase64(bytes) {
    let s = "";
    for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64(text) {
    const s = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

const importAes = (raw) =>
    subtle.importKey("raw", raw, GCM, false, ["encrypt", "decrypt"]);

async function seal(key, data, context) {
    const iv = random(IV_BYTES);
    const body = await subtle.encrypt(
        { name: GCM, iv, additionalData: utf8.encode(context) },
        key,
        data
    );
    return { iv, body };
}

const open = (key, sealed, context) =>
    subtle.decrypt(
        {
            name: GCM,
            iv: sealed.subarray(0, IV_BYTES),
            additionalData: utf8.encode(context),
        },
        key,
        sealed.subarray(IV_BYTES)
    );

async function sealText(key, data, context) {
    const { iv, body } = await seal(key, data, context);
    const out = new Uint8Array(iv.length + body.byteLength);
    out.set(iv);
    out.set(new Uint8Array(body), iv.length);
    return toBase64(out);
}

// --- Account keys ---------------------------------------------------------

async function splitSecret(secret, label) {
    const base = await subtle.importKey("raw", secret, "HKDF", false, [
        "deriveBits",
    ]);
    const derive = (purpose) =>
        subtle.deriveBits(
            {
                name: "HKDF",
                hash: "SHA-256",
                salt: new Uint8Array(),
                info: utf8.encode(`v1:${label}:${purpose}`),
            },
            base,
            256
        );
    return {
        auth: toBase64(await derive("auth")),
        wrapKey: await importAes(await derive("wrap")),
    };
}

export async function derivePassword(password, salt, iterations) {
    const base = await subtle.importKey(
        "raw",
        utf8.encode(password.normalize("NFKC")),
        "PBKDF2",
        false,
        ["deriveBits"]
    );
    const secret = await subtle.deriveBits(
        { name: "PBKDF2", hash: "SHA-256", salt: fromBase64(salt), iterations },
        base,
        256
    );
    return splitSecret(secret, "password");
}

export const newMasterKey = () => random(32);

export async function passwordCredentials(password, master) {
    const salt = toBase64(random(16));
    const { auth, wrapKey } = await derivePassword(
        password,
        salt,
        PBKDF2_ITERATIONS
    );
    return {
        salt,
        iterations: PBKDF2_ITERATIONS,
        auth,
        master_wrapped: await sealText(wrapKey, master, "v1:master:password"),
    };
}

export const unwrapMaster = async (wrapKey, wrapped, kind = "password") =>
    new Uint8Array(await open(wrapKey, fromBase64(wrapped), `v1:master:${kind}`));

// Non-extractable, so it can be kept in IndexedDB without exposing the bytes.
export const importMaster = importAes;

// Recovery keys use an alphabet without I, L, O and U to survive handwriting.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function newRecoveryKey() {
    const chars = Array.from(random(32), (b) => ALPHABET[b & 31]).join("");
    return chars.match(/.{4}/g).join("-"); // 160 bits
}

export function deriveRecovery(recoveryKey) {
    const chars = recoveryKey
        .toUpperCase()
        .replace(/[\s-]/g, "")
        .replace(/O/g, "0")
        .replace(/[IL]/g, "1");
    if (chars.length !== 32 || [...chars].some((c) => !ALPHABET.includes(c))) {
        throw new Error("That recovery key isn't valid. Check it for typos.");
    }
    return splitSecret(utf8.encode(chars), "recovery");
}

export async function recoveryCredentials(recoveryKey, master) {
    const { auth, wrapKey } = await deriveRecovery(recoveryKey);
    return {
        recovery_auth: auth,
        master_recovery: await sealText(wrapKey, master, "v1:master:recovery"),
    };
}

// --- Files ----------------------------------------------------------------

export async function createFileKey(masterKey, fileId) {
    const raw = random(32);
    return {
        key: await importAes(raw),
        key_wrapped: await sealText(masterKey, raw, `v1:file:${fileId}`),
    };
}

export const openFileKey = async (masterKey, fileId, wrapped) =>
    importAes(await open(masterKey, fromBase64(wrapped), `v1:file:${fileId}`));

export const sealMeta = (key, fileId, meta) =>
    sealText(key, utf8.encode(JSON.stringify(meta)), `v1:meta:${fileId}`);

export const openMeta = async (key, fileId, sealed) =>
    JSON.parse(
        new TextDecoder().decode(
            await open(key, fromBase64(sealed), `v1:meta:${fileId}`)
        )
    );

const chunkContext = (fileId, index) => `v1:chunk:${fileId}:${index}`;

// Returns a Blob rather than one array to avoid another 19 MiB copy.
export async function sealChunk(key, fileId, index, data) {
    const { iv, body } = await seal(key, data, chunkContext(fileId, index));
    return new Blob([iv, body]);
}

export const openChunk = async (key, fileId, index, sealed) =>
    new Uint8Array(await open(key, sealed, chunkContext(fileId, index)));

// --- Share links ------------------------------------------------------------

export async function deriveShare(secret) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) {
        throw new Error("This link is incomplete. Copy all of it and try again.");
    }
    const { auth, wrapKey } = await splitSecret(fromBase64(secret), "share");
    return { secret, token: auth, key: wrapKey };
}

export const newShare = () => deriveShare(toBase64(random(32)));

export async function shareFileKey(masterKey, shareKey, fileId, wrapped) {
    const raw = await open(masterKey, fromBase64(wrapped), `v1:file:${fileId}`);
    return sealText(shareKey, raw, `v1:share:file:${fileId}`);
}

export const openSharedFileKey = async (shareKey, fileId, sealed) =>
    importAes(await open(shareKey, fromBase64(sealed), `v1:share:file:${fileId}`));

export const sealSharedText = (shareKey, text) =>
    sealText(shareKey, utf8.encode(text), "v1:share:text");

export const openSharedText = async (shareKey, sealed) =>
    new TextDecoder("utf-8", { ignoreBOM: true }).decode(
        await open(shareKey, fromBase64(sealed), "v1:share:text")
    );

// The server knows a share by its token's hash, so that is what this is bound to.
const shareContext = (id) => `v1:share:owner:${id}`;

export async function sealShareInfo(masterKey, token, info) {
    const hash = new Uint8Array(await subtle.digest("SHA-256", utf8.encode(token)));
    const id = Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
    return sealText(masterKey, utf8.encode(JSON.stringify(info)), shareContext(id));
}

export const openShareInfo = async (masterKey, id, sealed) =>
    JSON.parse(
        new TextDecoder().decode(
            await open(masterKey, fromBase64(sealed), shareContext(id))
        )
    );
