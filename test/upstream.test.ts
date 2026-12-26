import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import NodeCache from 'node-cache';
import { guardedAgent } from '@tak-ps/node-safeurl';
import { Manifest } from '../lib/manifest.js';
import { upstreamFetch, readLimitedText, isLocalUpstream } from '../lib/upstream.js';
import { getPlaylistUpstreamUrl } from '../routes/hls.js';
import type { Config } from '../lib/config.js';

async function listen(handler: http.RequestListener): Promise<{ origin: string; hits: string[]; close: () => void }> {
    const hits: string[] = [];

    const srv = http.createServer((req, res) => {
        hits.push(String(req.url));
        handler(req, res);
    });

    await new Promise<void>((resolve) => { srv.listen(0, '127.0.0.1', resolve); });

    return {
        origin: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`,
        hits,
        close: () => {
            srv.closeAllConnections();
            srv.close();
        }
    };
}

test('isLocalUpstream', () => {
    assert.equal(isLocalUpstream('http://localhost:8888/stream/index.m3u8'), true);
    assert.equal(isLocalUpstream(new URL('http://localhost:8888/stream/index.m3u8')), true);
    assert.equal(isLocalUpstream('http://localhost:8888@example.com/index.m3u8'), false);
    assert.equal(isLocalUpstream('http://localhost:88889/index.m3u8'), false);
    assert.equal(isLocalUpstream('http://127.0.0.1:8888/index.m3u8'), false);
    assert.equal(isLocalUpstream('https://example.com/index.m3u8'), false);
});

test('Manifest.rewrite upstream boundaries', async (t) => {
    const config = { SigningSecret: 'secret' } as Config;

    await t.test('remote playlist cannot name the local MediaMTX output', () => {
        const cache = new NodeCache();

        assert.throws(() => {
            Manifest.rewrite('#EXTM3U\n#EXTINF:2.0,\nhttp://localhost:8888/other/index.m3u8', 'https://example.com/live/index.m3u8', 'stream', config, cache);
        }, { status: 400 });

        assert.equal(cache.keys().length, 0);
    });

    await t.test('local playlist cannot name another host', () => {
        const cache = new NodeCache();

        assert.throws(() => {
            Manifest.rewrite('#EXTM3U\n#EXTINF:2.0,\nhttp://169.254.169.254/latest/meta-data.ts', 'http://localhost:8888/stream/index.m3u8', 'stream', config, cache);
        }, { status: 400 });

        assert.equal(cache.keys().length, 0);
    });

    await t.test('rejects non http protocols', () => {
        assert.throws(() => {
            Manifest.rewrite('#EXTM3U\n#EXTINF:2.0,\nfile:///etc/passwd.ts', 'https://example.com/live/index.m3u8', 'stream', config, new NodeCache());
        }, { status: 400 });
    });

    await t.test('remote playlist may name another public host', () => {
        const cache = new NodeCache();

        Manifest.rewrite('#EXTM3U\n#EXTINF:2.0,\nhttps://cdn.example.com/seg0.ts\n#EXTINF:2.0,\nseg1.ts', 'https://example.com/live/index.m3u8', 'stream', config, cache);

        assert.equal(cache.keys().length, 2);
    });
});

test('getPlaylistUpstreamUrl refuses a proxy naming the local MediaMTX output', () => {
    assert.throws(() => getPlaylistUpstreamUrl('stream', 'http://localhost:8888/other/index.m3u8'), { status: 400 });
});

test('upstreamFetch', async (t) => {
    await t.test('refuses an internal address without connecting', async () => {
        const internal = await listen((req, res) => { res.end('secret'); });

        try {
            await assert.rejects(upstreamFetch(`${internal.origin}/secret.ts`), { status: 403 });
            assert.deepEqual(internal.hits, []);
        } finally {
            internal.close();
        }
    });

    await t.test('refuses the instance metadata address', async () => {
        await assert.rejects(upstreamFetch('http://169.254.169.254/latest/meta-data/x.ts'), { status: 403 });
    });

    await t.test('refuses a redirect to an internal address', async () => {
        const internal = await listen((req, res) => { res.end('secret'); });
        const upstream = await listen((req, res) => {
            if (req.url === '/redirect.ts') {
                res.writeHead(302, { location: `${internal.origin}/secret.ts` });
                res.end();
            } else {
                res.end('segment');
            }
        });

        const dispatcher = guardedAgent({ allow: [upstream.origin] });

        try {
            const ok = await upstreamFetch(`${upstream.origin}/seg0.ts`, {}, dispatcher);
            assert.equal(await ok.text(), 'segment');

            await assert.rejects(upstreamFetch(`${upstream.origin}/redirect.ts`, {}, dispatcher), { status: 403 });
            assert.deepEqual(internal.hits, []);
        } finally {
            await dispatcher.destroy();
            internal.close();
            upstream.close();
        }
    });
});

function status(err: unknown): number | undefined {
    return (err as { status?: number }).status;
}

test('readLimitedText', async (t) => {
    await t.test('returns a body within the limit', async () => {
        assert.equal(await readLimitedText(new Response('#EXTM3U'), 16), '#EXTM3U');
    });

    await t.test('refuses a declared length over the limit', async () => {
        const res = new Response('#EXTM3U', { headers: { 'content-length': '1024' } });
        await assert.rejects(readLimitedText(res, 16), err => status(err) === 413);
    });

    await t.test('refuses a body that grows past the limit', async () => {
        const body = new ReadableStream<Uint8Array>({
            pull(controller) {
                controller.enqueue(new Uint8Array(8));
            }
        });

        await assert.rejects(readLimitedText(new Response(body), 16), err => status(err) === 413);
    });
});
