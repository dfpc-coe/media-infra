import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import Schema from '@openaddresses/batch-schema';
import router from '../routes/hls.js';
import { setSourceAllow } from '../lib/source-allow.js';
import { MAX_PLAYLIST_BYTES } from '../lib/upstream.js';
import type { Config } from '../lib/config.js';

async function listen(handler: http.RequestListener): Promise<{ origin: string; close: () => void }> {
    const server = http.createServer(handler);
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });

    return {
        origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        close: () => { server.closeAllConnections(); server.close(); }
    };
}

function basic(user: string, password: string): string {
    return `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
}

test('HLS playlist route', async (t) => {
    let master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nvariant.m3u8';

    const source = await listen((req, res) => {
        if (req.url === '/seg0.ts') {
            res.setHeader('Content-Type', 'text/html');
            res.setHeader('Service-Worker-Allowed', '/');
            res.setHeader('Strict-Transport-Security', 'max-age=0');
            res.end('<script>alert(1)</script>');
            return;
        }

        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
        res.end(req.url === '/master.m3u8' ? master : '#EXTM3U\n#EXTINF:2.0,\nseg0.ts');
    });

    let lease: Record<string, unknown> | null = null;

    const requested: string[] = [];

    const api = await listen((req, res) => {
        requested.push(req.url || '');

        if (!lease) {
            res.statusCode = 404;
            res.end(JSON.stringify({ status: 404, message: 'Not Found' }));
        } else {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(lease));
        }
    });

    process.env.API_URL = api.origin;
    await setSourceAllow(['127.0.0.1'], path.join(os.tmpdir(), `source-allow-${process.pid}`));

    const app = express();
    const schema = new Schema(express.Router(), { logging: false });
    app.use('/', schema.router);
    await router(schema, { SigningSecret: 'secret' } as Config);

    const media = await listen((req, res) => { app(req, res); });

    t.after(async () => {
        media.close();
        api.close();
        source.close();
        await setSourceAllow([]);
    });

    function reset(overrides = {}) {
        lease = {
            id: 1,
            path: 'stream',
            recording: false,
            proxy: `${source.origin}/master.m3u8`,
            expiration: null,
            read_user: 'read',
            read_pass: 'pass',
            ...overrides
        };
    }

    async function variant(): Promise<string> {
        const res = await fetch(`${media.origin}/stream/stream/index.m3u8`, { headers: { authorization: basic('read', 'pass') } });
        assert.equal(res.status, 200);

        const line = (await res.text()).split('\n').find(l => l.startsWith('/stream/'));
        assert.ok(line !== undefined, 'master playlist should name a signed variant');

        return `${media.origin}${line}`;
    }

    await t.test('a stream name cannot change the address of the Lease lookup', async () => {
        reset({ read_user: null, read_pass: null });

        for (const name of [
            encodeURIComponent(`../../esri/server?server=${encodeURIComponent(source.origin)}`),
            encodeURIComponent('../lease'),
            encodeURIComponent('stream?a=b'),
            '%2E%2E',
            '.'
        ]) {
            requested.length = 0;

            const res = await fetch(`${media.origin}/stream/${name}/index.m3u8`);
            assert.equal(res.status, 404, name);
            assert.deepEqual(requested, [], name);
        }

        requested.length = 0;
        const res = await fetch(`${media.origin}/stream/stream/index.m3u8`);
        assert.equal(res.status, 200);
        assert.deepEqual(requested, ['/api/video/lease/stream']);
    });

    await t.test('a reply that is not the requested Lease is refused', async () => {
        for (const reply of [
            { proxy: `${source.origin}/master.m3u8` },
            { id: 1, path: 'other', recording: false, proxy: `${source.origin}/master.m3u8` }
        ]) {
            lease = reply;
            const res = await fetch(`${media.origin}/stream/stream/index.m3u8`);
            assert.equal(res.status, 404);
        }
    });

    await t.test('a signed variant playlist plays without the read login', async () => {
        reset();
        const res = await fetch(await variant());
        assert.equal(res.status, 200);
        assert.match(await res.text(), /segment\.ts\?token=/);
    });

    await t.test('a signed variant playlist is refused once the Lease expires', async () => {
        reset();
        const url = await variant();
        reset({ expiration: '2020-01-01T00:00:00Z' });
        assert.equal((await fetch(url)).status, 403);
    });

    await t.test('a signed variant playlist is refused once the read login changes', async () => {
        reset();
        const url = await variant();
        reset({ read_pass: 'rotated' });
        assert.equal((await fetch(url)).status, 403);
    });

    await t.test('a signed variant playlist is refused once the Lease is deleted', async () => {
        reset();
        const url = await variant();
        lease = null;
        assert.equal((await fetch(url)).status, 404);
    });

    await t.test('a signed variant playlist is refused on the segment route once the Lease expires', async () => {
        reset();
        const url = (await variant()).replace('/segment.m3u8?', '/segment.mp4?');
        assert.equal((await fetch(url)).status, 200);
        reset({ expiration: '2020-01-01T00:00:00Z' });
        assert.equal((await fetch(url)).status, 403);
    });

    await t.test('an outside source cannot serve an active document from the Media Server', async () => {
        reset();
        const line = (await (await fetch(await variant())).text()).split('\n').find(l => l.startsWith('/stream/'));
        assert.ok(line !== undefined, 'variant playlist should name a signed segment');

        const res = await fetch(`${media.origin}${line}`);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('content-security-policy'), "sandbox; default-src 'none'");
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(res.headers.get('service-worker-allowed'), null);
        assert.equal(res.headers.get('strict-transport-security'), null);
    });

    await t.test('an oversized playlist is refused', async () => {
        reset({ read_user: null, read_pass: null });
        master = '#EXTM3U\n' + '#'.repeat(MAX_PLAYLIST_BYTES);
        assert.equal((await fetch(`${media.origin}/stream/stream/index.m3u8`)).status, 413);
    });
});
