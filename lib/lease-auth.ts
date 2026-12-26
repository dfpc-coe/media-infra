import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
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

export function assertLeaseActive(
    lease: Static<typeof CloudTAKRemotePath>,
    now: number = Date.now()
): void {
    if (lease.expiration && new Date(lease.expiration).getTime() <= now) {
        throw new Err(403, null, 'Lease has expired');
    }
}

/**
 * Identifies the read login a Lease had when a signed URL was issued for it
 */
export function leaseReadKey(secret: string, lease: Static<typeof CloudTAKRemotePath>): string {
    const login = lease.read_user && lease.read_pass ? JSON.stringify([lease.read_user, lease.read_pass]) : '';
    return createHmac('sha256', secret).update(login).digest('hex').slice(0, 32);
}

/**
 * A signed playlist URL is only honoured while the Lease is unexpired and
 * still has the read login it was issued under
 */
export function assertLeaseUnchanged(
    secret: string,
    lease: Static<typeof CloudTAKRemotePath>,
    issued: string | undefined,
    now: number = Date.now()
): void {
    assertLeaseActive(lease, now);

    if (!issued || !safeEqual(issued, leaseReadKey(secret, lease))) {
        throw new Err(403, null, 'Lease read access has changed');
    }
}

/**
 * Apply the read checks MediaMTX applies to the streams it serves
 */
export function assertLeaseReadable(
    lease: Static<typeof CloudTAKRemotePath>,
    authorization: string | string[] | undefined,
    now: number = Date.now()
): void {
    assertLeaseActive(lease, now);

    if (!lease.read_user || !lease.read_pass) return;

    const auth = parseBasicAuth(authorization);

    if (!auth || !safeEqual(auth.user, lease.read_user) || !safeEqual(auth.password, lease.read_pass)) {
        throw new Err(401, null, 'Unauthorized');
    }
}
