import Schema from '@openaddresses/batch-schema';
import { Type } from '@sinclair/typebox';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import type { Config } from '../lib/config.js';
import { verifySignedUrl } from '../lib/signing.js';
import NodeCache from 'node-cache';
import { getCloudTAKPath } from '../lib/persist.js';
import { Manifest } from '../lib/manifest.js';
import Err from '@openaddresses/batch-error';
import { isHLSPath } from '../lib/payload.js';
import { upstreamFetch, isLocalUpstream, LOCAL_HLS_ORIGIN } from '../lib/upstream.js';
import { assertLeaseReadable } from '../lib/lease-auth.js';

const REQUEST_HEADER_ALLOWLIST = ['authorization', 'user-agent', 'accept', 'accept-language', 'accept-encoding', 'range', 'if-range', 'if-none-match', 'if-modified-since'];
const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
    'set-cookie'
]);

const cache = new NodeCache({ stdTTL: 600 });

export function getUpstreamRequestMethod(method: string): 'GET' | 'HEAD' {
    return method === 'HEAD' ? 'HEAD' : 'GET';
}

export function getPlaylistUpstreamUrl(stream: string, proxy: string | null | undefined): URL {
    if (proxy && isHLSPath(proxy)) {
        const url = new URL(proxy);

        if (isLocalUpstream(url)) {
            throw new Err(400, null, 'Proxy address is not permitted');
        }

        return url;
    }

    return new URL(`${LOCAL_HLS_ORIGIN}/${stream}/index.m3u8`);
}

type AbortAwareEmitter = {
    aborted?: boolean;
    destroyed?: boolean;
    once(event: 'aborted' | 'close', listener: () => void): void;
    off(event: 'aborted' | 'close', listener: () => void): void;
};

export function getProxyRequestHeaders(
    headers: Record<string, string | string[] | undefined>,
    url: string | URL
): Record<string, string> {
    const forwardedHeaders: Record<string, string> = {};
    const local = isLocalUpstream(url);

    for (const header of REQUEST_HEADER_ALLOWLIST) {
        if (header === 'authorization' && !local) continue;

        const value = headers[header];
        if (typeof value === 'string') {
            forwardedHeaders[header] = value;
        } else if (Array.isArray(value) && value.length) {
            forwardedHeaders[header] = value.join(', ');
        }
    }

    return forwardedHeaders;
}

export function getProxyResponseHeaders(headers: Headers): Array<[string, string]> {
    const forwardedHeaders: Array<[string, string]> = [];

    for (const [header, value] of headers.entries()) {
        if (HOP_BY_HOP_RESPONSE_HEADERS.has(header.toLowerCase())) continue;
        forwardedHeaders.push([header, value]);
    }

    return forwardedHeaders;
}

export function bindClientDisconnectAbort(req: AbortAwareEmitter, res: AbortAwareEmitter): { signal: AbortSignal; cleanup: () => void } {
    const controller = new AbortController();

    const abortUpstream = () => {
        if (!controller.signal.aborted) controller.abort();
    };

    const cleanup = () => {
        req.off('aborted', abortUpstream);
        req.off('close', abortUpstream);
        res.off('close', abortUpstream);
    };

    req.once('aborted', abortUpstream);
    req.once('close', abortUpstream);
    res.once('close', abortUpstream);
    controller.signal.addEventListener('abort', cleanup, { once: true });

    if (req.aborted || req.destroyed || res.destroyed) {
        abortUpstream();
    }

    return {
        signal: controller.signal,
        cleanup
    };
}

export function getUpstreamErrorDetail(body: string): string | null {
    const text = body.trim();
    if (!text) return null;

    // MediaMTX returns errors as { "status": "error", "error": "<reason>" }
    try {
        const parsed = JSON.parse(text);

        if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
            return parsed.error.trim().slice(0, 512);
        }

        // Parseable JSON without a usable error message - the raw blob is noise
        return null;
    } catch {
        // Not JSON - fall through to plain text handling
    }

    // An HTML error page from an intermediate proxy is noise, not a cause
    if (text.startsWith('<')) return null;

    return text.slice(0, 512);
}

async function throwPlaylistError(resPlaylist: Response): Promise<never> {
    let detail: string | null = null;
    try {
        detail = getUpstreamErrorDetail(await resPlaylist.text());
    } catch {
        // Body unreadable - fall back to status text
    }

    if (resPlaylist.status === 404) {
        throw new Err(404, null, detail
            ? `Stream not found: ${detail}`
            : `Stream not found: ${resPlaylist.status}: ${resPlaylist.statusText}`);
    } else {
        throw new Err(500, null, detail
            ? `Stream cannot play: ${detail}`
            : `Failed to fetch playlist: ${resPlaylist.status}: ${resPlaylist.statusText}`);
    }
}

function shouldSendUpstreamBody(status: number, body: Response['body'] | null): body is Response['body'] {
    return body !== null && ![204, 205, 304].includes(status);
}

export function shouldSendProxyBody(
    method: string,
    status: number,
    body: Response['body'] | null
): body is Response['body'] {
    return method !== 'HEAD' && shouldSendUpstreamBody(status, body);
}

export default async function router(schema: Schema, config: Config) {
    await schema.get('/stream/:stream/:type.m3u8', {
        name: 'HLS Manifest',
        group: 'Stream',
        description: 'Returns Proxied HLS Manifest',
        query: Type.Object({
            token: Type.Optional(Type.String())
        }),
        params: Type.Object({
            type: Type.Union([Type.Literal('index'), Type.Literal('segment')]),
            stream: Type.String()
        }),
    }, async (req, res) => {
        try {
            if (req.query.token) {
                const decoded = verifySignedUrl(config.SigningSecret, req.params.stream, req.query.token);

                if (!decoded || typeof decoded === 'boolean') {
                    throw new Err(403, null, 'Invalid or expired signed URL');
                }

                const realUrl = cache.get<string>(`${req.params.stream}-${decoded.hash}`);
                if (!realUrl) {
                    return res.status(404).json({ error: 'Resource not found or expired' });
                }

                const headers = getProxyRequestHeaders(req.headers, realUrl);
                const method = getUpstreamRequestMethod(req.method);

                const resPlaylist = await upstreamFetch(realUrl, {
                    method,
                    headers
                });

                if (!resPlaylist.ok) {
                    await throwPlaylistError(resPlaylist);
                }

                res.status(resPlaylist.status);

                if (req.method === 'HEAD') {
                    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
                    res.end();
                    return;
                }

                const m3u8Content = await resPlaylist.text();

                const newM3U8 = Manifest.rewrite(m3u8Content, realUrl, req.params.stream, config, cache);

                res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
                res.send(newM3U8);
            } else {
                const cloudtakPath = await getCloudTAKPath(config, req.params.stream);
                assertLeaseReadable(cloudtakPath, req.headers.authorization);

                const url = getPlaylistUpstreamUrl(req.params.stream, cloudtakPath.proxy);

                const headers = getProxyRequestHeaders(req.headers, url);
                const method = getUpstreamRequestMethod(req.method);

                const resPlaylist = await upstreamFetch(url, {
                    method,
                    headers
                });

                if (!resPlaylist.ok) {
                    await throwPlaylistError(resPlaylist);
                }

                res.status(resPlaylist.status);

                if (req.method === 'HEAD') {
                    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
                    res.end();
                    return;
                }

                const m3u8Content = await resPlaylist.text();

                const newM3U8 = Manifest.rewrite(m3u8Content, url.href, req.params.stream, config, cache);

                res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
                res.send(newM3U8);
            }
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/stream/:stream/segment.:format', {
        name: 'HLS Manifest',
        group: 'Stream',
        description: 'Returns Proxied HLS Media',
        query: Type.Object({
            token: Type.String()
        }),
        params: Type.Object({
            stream: Type.String(),
            format: Type.String()
        }),
    }, async (req, res) => {
        const { signal, cleanup } = bindClientDisconnectAbort(req, res);

        try {
            const decoded = verifySignedUrl(config.SigningSecret, req.params.stream, req.query.token);

            if (!decoded || typeof decoded === 'boolean') {
                throw new Err(403, null, 'Invalid or expired signed URL');
            }

            const realUrl = cache.get<string>(`${req.params.stream}-${decoded.hash}`);
            if (!realUrl) {
                return res.status(404).json({ error: 'Resource not found or expired' });
            }

            // Convert to fetch
            const headers = getProxyRequestHeaders(req.headers, realUrl);
            const method = getUpstreamRequestMethod(req.method);

            const segmentResp = await upstreamFetch(realUrl, { method, headers, signal });

            res.status(segmentResp.status);

            for (const [header, value] of getProxyResponseHeaders(segmentResp.headers)) {
                res.setHeader(header, value);
            }

            if (!segmentResp.headers.has('content-type')) {
                res.setHeader('Content-Type', 'application/octet-stream');
            }

            if (!shouldSendProxyBody(req.method, segmentResp.status, segmentResp.body)) {
                res.end();
                return;
            }

            await pipeline(
                Readable.fromWeb(segmentResp.body as ReadableStream),
                res
            );
        } catch (err) {
            if (signal.aborted) return;

            if (res.headersSent) {
                res.destroy(err instanceof Error ? err : new Error('Failed to stream media segment'));
            } else {
                Err.respond(err, res);
            }
        } finally {
            cleanup();
        }
    });
}
