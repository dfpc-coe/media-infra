import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
    bindClientDisconnectAbort,
    getPlaylistUpstreamUrl,
    getProxyRequestHeaders,
    getProxyResponseHeaders,
    getUpstreamErrorDetail,
    getUpstreamRequestMethod,
    shouldSendProxyBody
} from '../routes/hls.js';

class MockAbortEmitter extends EventEmitter {
    aborted = false;
    destroyed = false;
}

test('getProxyRequestHeaders', async (t) => {
    await t.test('forwards range request headers', () => {
        const headers = getProxyRequestHeaders({
            authorization: 'Bearer token',
            range: 'bytes=0-1023',
            'if-range': '"segment-etag"',
            'if-none-match': 'W/"playlist-etag"',
            'if-modified-since': 'Fri, 14 Mar 2026 12:00:00 GMT',
            cookie: 'ignored=true'
        }, 'http://localhost:8888/stream/index.m3u8');

        assert.deepEqual(headers, {
            authorization: 'Bearer token',
            range: 'bytes=0-1023',
            'if-range': '"segment-etag"',
            'if-none-match': 'W/"playlist-etag"',
            'if-modified-since': 'Fri, 14 Mar 2026 12:00:00 GMT'
        });
    });

    await t.test('does not forward authorization to an outside source', () => {
        const headers = getProxyRequestHeaders({
            authorization: 'Basic cmVhZDpwYXNz',
            range: 'bytes=0-1023'
        }, 'https://camera.example.com/live/index.m3u8');

        assert.deepEqual(headers, {
            range: 'bytes=0-1023'
        });
    });

    await t.test('normalizes repeated request headers', () => {
        const headers = getProxyRequestHeaders({
            accept: ['video/mp4', 'application/octet-stream']
        }, 'http://localhost:8888/stream/index.m3u8');

        assert.deepEqual(headers, {
            accept: 'video/mp4, application/octet-stream'
        });
    });
});

test('getProxyResponseHeaders', async (t) => {
    await t.test('preserves range-related response headers', () => {
        const headers = new Headers({
            'accept-ranges': 'bytes',
            'cache-control': 'public, max-age=60',
            'content-length': '1024',
            'content-range': 'bytes 0-1023/4096',
            'content-type': 'video/mp4',
            etag: '"segment-etag"',
            'last-modified': 'Fri, 14 Mar 2026 12:00:00 GMT'
        });

        assert.deepEqual(getProxyResponseHeaders(headers), [
            ['accept-ranges', 'bytes'],
            ['cache-control', 'public, max-age=60'],
            ['content-length', '1024'],
            ['content-range', 'bytes 0-1023/4096'],
            ['content-type', 'video/mp4'],
            ['etag', '"segment-etag"'],
            ['last-modified', 'Fri, 14 Mar 2026 12:00:00 GMT']
        ]);
    });

    await t.test('only passes on player headers from an outside source', () => {
        const headers = new Headers({
            'content-type': 'video/mp2t',
            'service-worker-allowed': '/',
            'strict-transport-security': 'max-age=0',
            'www-authenticate': 'Basic'
        });

        assert.deepEqual(getProxyResponseHeaders(headers, 'https://example.com/seg.ts'), [
            ['content-type', 'video/mp2t']
        ]);

        assert.deepEqual(getProxyResponseHeaders(new Headers({
            'content-type': 'video/mp4',
            'www-authenticate': 'Basic'
        }), 'http://localhost:8888/stream/seg.mp4'), [
            ['content-type', 'video/mp4'],
            ['www-authenticate', 'Basic']
        ]);
    });

    await t.test('drops hop-by-hop response headers', () => {
        const headers = new Headers({
            connection: 'keep-alive',
            'transfer-encoding': 'chunked',
            'content-type': 'video/mp2t'
        });

        assert.deepEqual(getProxyResponseHeaders(headers), [
            ['content-type', 'video/mp2t']
        ]);
    });
});

test('getUpstreamRequestMethod', async (t) => {
    await t.test('preserves HEAD requests upstream', () => {
        assert.equal(getUpstreamRequestMethod('HEAD'), 'HEAD');
    });

    await t.test('defaults other methods to GET upstream', () => {
        assert.equal(getUpstreamRequestMethod('GET'), 'GET');
        assert.equal(getUpstreamRequestMethod('POST'), 'GET');
    });
});

test('getPlaylistUpstreamUrl', async (t) => {
    await t.test('uses direct upstream URL for HLS proxies', () => {
        const url = getPlaylistUpstreamUrl(
            'camera-1',
            'https://video.example.com/live/camera-1/index.m3u8'
        );

        assert.equal(url.toString(), 'https://video.example.com/live/camera-1/index.m3u8');
    });

    await t.test('uses local MediaMTX HLS output for RTSPS proxies', () => {
        const url = getPlaylistUpstreamUrl(
            'camera-1',
            'rtsps://user:pass@source.example.com:322/live'
        );

        assert.equal(url.toString(), 'http://localhost:8888/camera-1/index.m3u8');
    });

    await t.test('uses plain local MediaMTX HLS output when media URL is HTTPS', () => {
        const url = getPlaylistUpstreamUrl(
            'camera-1',
            null
        );

        assert.equal(url.toString(), 'http://localhost:8888/camera-1/index.m3u8');
    });
});

test('getUpstreamErrorDetail', async (t) => {
    await t.test('extracts the error message from a MediaMTX JSON error body', () => {
        assert.equal(
            getUpstreamErrorDetail(JSON.stringify({
                status: 'error',
                error: 'the MPEG-TS variant of HLS supports H264 video only'
            })),
            'the MPEG-TS variant of HLS supports H264 video only'
        );
    });

    await t.test('falls back to plain text bodies', () => {
        assert.equal(getUpstreamErrorDetail('  stream is not ready \n'), 'stream is not ready');
    });

    await t.test('ignores empty bodies', () => {
        assert.equal(getUpstreamErrorDetail(''), null);
        assert.equal(getUpstreamErrorDetail('   \n'), null);
    });

    await t.test('ignores JSON bodies without a usable error field', () => {
        assert.equal(getUpstreamErrorDetail(JSON.stringify({ status: 'error' })), null);
        assert.equal(getUpstreamErrorDetail(JSON.stringify({ error: '  ' })), null);
    });

    await t.test('ignores HTML error pages', () => {
        assert.equal(getUpstreamErrorDetail('<html><body>502 Bad Gateway</body></html>'), null);
    });

    await t.test('caps overly long messages', () => {
        const detail = getUpstreamErrorDetail('x'.repeat(2048));
        assert.equal(detail?.length, 512);
    });
});

test('shouldSendProxyBody', async (t) => {
    await t.test('skips bodies for HEAD requests', () => {
        assert.equal(shouldSendProxyBody('HEAD', 200, {} as Response['body']), false);
    });

    await t.test('skips bodies for empty upstream responses', () => {
        assert.equal(shouldSendProxyBody('GET', 204, {} as Response['body']), false);
        assert.equal(shouldSendProxyBody('GET', 200, null), false);
    });

    await t.test('streams bodies for normal GET responses', () => {
        assert.equal(shouldSendProxyBody('GET', 200, {} as Response['body']), true);
    });
});

test('bindClientDisconnectAbort', async (t) => {
    await t.test('aborts when the request is aborted', () => {
        const req = new MockAbortEmitter();
        const res = new MockAbortEmitter();
        const { signal } = bindClientDisconnectAbort(req, res);

        req.aborted = true;
        req.emit('aborted');

        assert.equal(signal.aborted, true);
    });

    await t.test('aborts when the response closes', () => {
        const req = new MockAbortEmitter();
        const res = new MockAbortEmitter();
        const { signal } = bindClientDisconnectAbort(req, res);

        res.destroyed = true;
        res.emit('close');

        assert.equal(signal.aborted, true);
    });

    await t.test('aborts immediately when the client is already gone', () => {
        const req = new MockAbortEmitter();
        const res = new MockAbortEmitter();
        req.aborted = true;

        const { signal } = bindClientDisconnectAbort(req, res);

        assert.equal(signal.aborted, true);
    });
});