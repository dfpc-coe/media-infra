import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import jwt from 'jsonwebtoken';
import Schema from '@openaddresses/batch-schema';
import router, { isLoopback } from '../routes/mediamtx.js';
import { segment } from '../lib/segment.js';
import { leaseToken } from '../lib/auth.js';
import type { Config } from '../lib/config.js';

test('segment', async (t) => {
    await t.test('encodes a single path segment', () => {
        assert.equal(segment('5f0c1a2e-0000-4000-8000-000000000000'), '5f0c1a2e-0000-4000-8000-000000000000');
        assert.equal(segment('a b'), 'a%20b');
    });

    await t.test('refuses a value that is not a single path segment', () => {
        for (const value of ['', '.', '..', '../x', 'a/b', 'a\\b', 'a?b', 'a#b', '%2e%2e']) {
            assert.throws(() => segment(value), /Invalid path name/, value);
        }
    });
});

test('leaseToken expires', () => {
    const decoded = jwt.verify(leaseToken('secret'), 'secret') as { access: string; id: string; internal: boolean; exp: number; iat: number };

    assert.equal(decoded.access, 'lease');
    assert.equal(decoded.id, 'any');
    assert.equal(decoded.internal, true);
    assert.equal(decoded.exp - decoded.iat, 120);
});

test('isLoopback', () => {
    assert.equal(isLoopback('127.0.0.1'), true);
    assert.equal(isLoopback('::1'), true);
    assert.equal(isLoopback('::ffff:127.0.0.1'), true);
    assert.equal(isLoopback('10.0.0.5'), false);
    assert.equal(isLoopback(undefined), false);
});

test('management routes refuse a path name that leaves its MediaMTX route', async (t) => {
    const app = express();
    const schema = new Schema(express.Router(), { logging: false });
    app.use('/', schema.router);
    await router(schema, { SigningSecret: 'secret' } as Config);

    const server = http.createServer((req, res) => { app(req, res); });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    t.after(() => { server.closeAllConnections(); server.close(); });

    const headers = {
        'Authorization': `Bearer etl.${jwt.sign({ access: 'media', internal: true }, 'secret')}`,
        'Content-Type': 'application/json'
    };

    for (const [method, path, body] of [
        ['DELETE', '/path/..%2F..%2Fglobal%2Fget', undefined],
        ['PATCH', '/path/..%2F..%2Fglobal%2Fpatch', '{}'],
        ['GET', '/v3/recordings/get/..%2F..%2Fconfig%2Fglobal%2Fget', undefined],
        ['POST', '/path', JSON.stringify({ name: '../../global/patch', record: false })]
    ] as const) {
        const res = await fetch(origin + path, { method, headers, body });
        assert.equal(res.status, 400, `${method} ${path}`);
    }
});
