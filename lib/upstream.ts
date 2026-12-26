import { fetch } from 'undici';
import type { RequestInit, Dispatcher } from 'undici';
import { BLOCKED_CODE } from '@tak-ps/node-safeurl';
import { sourceGuard } from './source-allow.js';
import Err from '@openaddresses/batch-error';

export const MAX_PLAYLIST_BYTES = 1024 * 1024;
export const PLAYLIST_TIMEOUT_MS = 10 * 1000;

/**
 * Read a response body as text, refusing one larger than the limit
 */
export async function readLimitedText(res: Response, limit: number = MAX_PLAYLIST_BYTES): Promise<string> {
    if (Number(res.headers.get('content-length')) > limit) {
        await res.body?.cancel();
        throw new Err(413, null, 'Playlist is too large');
    }

    if (!res.body) return '';

    const chunks: Uint8Array[] = [];
    let size = 0;

    const reader = res.body.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;

        size += value.byteLength;
        if (size > limit) {
            await reader.cancel();
            throw new Err(413, null, 'Playlist is too large');
        }

        chunks.push(value);
    }

    return Buffer.concat(chunks).toString('utf8');
}

export const LOCAL_HLS_ORIGIN = 'http://localhost:8888';

const LOCAL_HLS_PREFIX = `${LOCAL_HLS_ORIGIN}/`;

export function isLocalUpstream(url: string | URL): boolean {
    const href = typeof url === 'string' ? url : url.href;
    return href.startsWith(LOCAL_HLS_PREFIX);
}

/**
 * Fetch an HLS resource. The local MediaMTX HLS output is fetched directly,
 * anything else connects through a guard that refuses internal addresses
 * that are not approved
 */
export async function upstreamFetch(
    url: string | URL,
    init: RequestInit = {},
    dispatcher: Dispatcher = sourceGuard()
): Promise<Response> {
    if (isLocalUpstream(url)) return await fetch(url, init) as unknown as Response;

    try {
        return await fetch(url, { ...init, dispatcher }) as unknown as Response;
    } catch (err) {
        const cause = err instanceof Error ? err.cause : undefined;

        if (cause instanceof Error && 'code' in cause && cause.code === BLOCKED_CODE) {
            throw new Err(403, null, 'Upstream address is not permitted');
        }

        throw err;
    }
}
