import test from 'node:test';
import assert from 'node:assert/strict';
import { assertLeaseReadable, parseBasicAuth } from '../lib/lease-auth.js';

const NOW = Date.parse('2026-12-24T12:00:00Z');

function basic(user: string, password: string): string {
    return `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
}

function lease(overrides = {}) {
    return {
        id: 1,
        path: 'stream',
        recording: false,
        proxy: 'https://camera.example.com/live/index.m3u8',
        expiration: '2026-12-24T13:00:00Z',
        read_user: null,
        read_pass: null,
        ...overrides
    };
}

function status(fn: () => void): number | undefined {
    try {
        fn();
    } catch (err) {
        return (err as { status?: number }).status;
    }

    return undefined;
}

test('parseBasicAuth', async (t) => {
    await t.test('parses a login', () => {
        assert.deepEqual(parseBasicAuth(basic('read', 'pa:ss')), { user: 'read', password: 'pa:ss' });
    });

    await t.test('rejects anything else', () => {
        assert.equal(parseBasicAuth(undefined), null);
        assert.equal(parseBasicAuth('Bearer token'), null);
        assert.equal(parseBasicAuth(`Basic ${Buffer.from('nocolon').toString('base64')}`), null);
        assert.equal(parseBasicAuth([basic('read', 'pass')]), null);
    });
});

test('assertLeaseReadable', async (t) => {
    await t.test('open lease needs no login', () => {
        assert.equal(status(() => { assertLeaseReadable(lease(), undefined, NOW); }), undefined);
    });

    await t.test('lease without an expiration does not expire', () => {
        assert.equal(status(() => { assertLeaseReadable(lease({ expiration: null }), undefined, NOW); }), undefined);
    });

    await t.test('expired lease is refused', () => {
        assert.equal(status(() => { assertLeaseReadable(lease({ expiration: '2026-12-24T11:59:59Z' }), undefined, NOW); }), 403);
    });

    await t.test('expired secure lease is refused with the right login', () => {
        const secure = lease({ expiration: '2026-12-24T11:59:59Z', read_user: 'read', read_pass: 'secret' });
        assert.equal(status(() => { assertLeaseReadable(secure, basic('read', 'secret'), NOW); }), 403);
    });

    await t.test('secure lease refuses a missing or wrong login', () => {
        const secure = lease({ read_user: 'read', read_pass: 'secret' });

        assert.equal(status(() => { assertLeaseReadable(secure, undefined, NOW); }), 401);
        assert.equal(status(() => { assertLeaseReadable(secure, basic('read', 'wrong'), NOW); }), 401);
        assert.equal(status(() => { assertLeaseReadable(secure, basic('other', 'secret'), NOW); }), 401);
        assert.equal(status(() => { assertLeaseReadable(secure, 'Bearer secret', NOW); }), 401);
    });

    await t.test('secure lease accepts the right login', () => {
        const secure = lease({ read_user: 'read', read_pass: 'secret' });
        assert.equal(status(() => { assertLeaseReadable(secure, basic('read', 'secret'), NOW); }), undefined);
    });
});
