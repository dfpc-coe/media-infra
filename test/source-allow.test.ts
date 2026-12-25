import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { sourceAllowLines, setSourceAllow, sourceAllow } from '../lib/source-allow.js';
import { upstreamFetch } from '../lib/upstream.js';

test('sourceAllowLines', () => {
    assert.deepEqual(sourceAllowLines([
        'Camera.Internal',
        'http://10.0.0.5:554',
        'rtsp://10.0.0.6:8554/cam1',
        'https://nvr.internal',
        'nvr.internal:8554',
        'http://[fd00::5]:554',
        ' ',
        'http://',
        'camera.internal'
    ]), [
        '10.0.0.5:554',
        '10.0.0.6:8554',
        '[fd00::5]:554',
        'camera.internal',
        'nvr.internal',
        'nvr.internal:8554'
    ]);
});

test('setSourceAllow', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'source-allow-'));
    const file = path.join(dir, 'allow');

    const hits: string[] = [];
    const srv = http.createServer((req, res) => {
        hits.push(String(req.url));
        res.end('segment');
    });
    await new Promise<void>((resolve) => { srv.listen(0, '127.0.0.1', resolve); });
    const origin = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

    t.after(async () => {
        await setSourceAllow([], file);
        srv.closeAllConnections();
        srv.close();
        await fs.rm(dir, { recursive: true });
    });

    await t.test('an empty list refuses an internal HLS source', async () => {
        await setSourceAllow([], file);

        assert.equal(await fs.readFile(file, 'utf8'), '\n');
        await assert.rejects(upstreamFetch(`${origin}/seg0.ts`), { status: 403 });
        assert.deepEqual(hits, []);
    });

    await t.test('an approved internal HLS source is fetched', async () => {
        await setSourceAllow([origin, 'camera.internal', origin], file);

        assert.deepEqual(sourceAllow(), [origin, 'camera.internal'].sort());
        assert.equal(await fs.readFile(file, 'utf8'), `${new URL(origin).host}\ncamera.internal\n`);

        const res = await upstreamFetch(`${origin}/seg0.ts`);
        assert.equal(await res.text(), 'segment');
    });

    await t.test('removing the approval refuses it again', async () => {
        await setSourceAllow([], file);

        await assert.rejects(upstreamFetch(`${origin}/seg1.ts`), { status: 403 });
        assert.deepEqual(hits, ['/seg0.ts']);
    });
});
