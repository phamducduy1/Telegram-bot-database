import { api } from "./api";
import * as c from "./crypto";

export const MAX_TEXT_BYTES = 200_000;

export const shareLink = (secret) => `${location.origin}/#share=${secret}`;

async function create(session, { fileId = "", label, days }, seal) {
    const { secret, token, key } = await c.newShare();
    await api("POST", "/api/shares", {
        token,
        file_id: fileId,
        days,
        sealed: await seal(key),
        // Lets the owner see and copy the link again later, on any device.
        owner_info: await c.sealShareInfo(session.masterKey, token, { secret, label }),
    });
    return shareLink(secret);
}

export const shareFile = (session, file, days) =>
    create(session, { fileId: file.id, label: file.meta.name, days }, (key) =>
        c.shareFileKey(session.masterKey, key, file.id, file.key_wrapped)
    );

export function shareText(session, text, days) {
    if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) {
        throw new Error("That text is too long. Save it as a file and share that.");
    }
    const label = Array.from(text.trim().split("\n")[0]).slice(0, 80).join("");
    return create(session, { label, days }, (key) => c.sealSharedText(key, text));
}

export async function listShares(session) {
    const { shares } = await api("GET", "/api/shares");
    return Promise.all(
        shares.map(async (share) => {
            const info = await c.openShareInfo(session.masterKey, share.id, share.owner_info).catch(() => null);
            return { ...share, label: info?.label ?? "Unreadable link", link: info && shareLink(info.secret) };
        })
    );
}

export const removeShare = (share) => api("DELETE", `/api/shares/${share.id}`);

// Opens a link. Returns { text } or { file }, ready for download().
export async function openShare(secret) {
    const { token, key } = await c.deriveShare(secret);
    const headers = { "x-share-token": token };
    const share = await api("GET", "/api/share", undefined, undefined, headers);
    try {
        if (!share.file_id) return { text: await c.openSharedText(key, share.sealed), expires_at: share.expires_at };
        const fileKey = await c.openSharedFileKey(key, share.file_id, share.sealed);
        return {
            expires_at: share.expires_at,
            file: {
                id: share.file_id,
                chunk_size: share.chunk_size,
                key: fileKey,
                meta: await c.openMeta(fileKey, share.file_id, share.meta),
                chunks: { path: "/api/share/chunks", headers },
            },
        };
    } catch {
        throw new Error("This link couldn't be decrypted");
    }
}
