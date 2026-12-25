import { fetch } from 'undici';
import type { RequestInit, Dispatcher } from 'undici';
import { BLOCKED_CODE } from '@tak-ps/node-safeurl';
import { sourceGuard } from './source-allow.js';
import Err from '@openaddresses/batch-error';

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
