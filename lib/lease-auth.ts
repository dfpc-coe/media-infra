import { createHash, timingSafeEqual } from 'node:crypto';
import type { Static } from '@sinclair/typebox';
import Err from '@openaddresses/batch-error';
import type { CloudTAKRemotePath } from './types.js';

export function parseBasicAuth(header: string | string[] | undefined): { user: string; password: string } | null {
    if (typeof header !== 'string') return null;

    const match = /^Basic\s+(\S+)$/i.exec(header.trim());
    if (!match) return null;

    const decoded = Buffer.from(match[1], 'base64').toString('utf8');
    const split = decoded.indexOf(':');
    if (split === -1) return null;

    return {
        user: decoded.slice(0, split),
        password: decoded.slice(split + 1)
    };
}

function safeEqual(a: string, b: string): boolean {
    return timingSafeEqual(
        createHash('sha256').update(a).digest(),
        createHash('sha256').update(b).digest()
    );
}

/**
 * Apply the read checks MediaMTX applies to the streams it serves
 */
export function assertLeaseReadable(
    lease: Static<typeof CloudTAKRemotePath>,
    authorization: string | string[] | undefined,
    now: number = Date.now()
): void {
    if (lease.expiration && new Date(lease.expiration).getTime() <= now) {
        throw new Err(403, null, 'Lease has expired');
    }

    if (!lease.read_user || !lease.read_pass) return;

    const auth = parseBasicAuth(authorization);

    if (!auth || !safeEqual(auth.user, lease.read_user) || !safeEqual(auth.password, lease.read_pass)) {
        throw new Err(401, null, 'Unauthorized');
    }
}
