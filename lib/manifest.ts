import { URL } from 'node:url';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { generateSignedUrl } from './signing.js';
import type { Config } from './config.js';
import NodeCache from 'node-cache';
import Err from '@openaddresses/batch-error';
import { isLocalUpstream } from './upstream.js';

export const MAX_PLAYLIST_RESOURCES = 5000;
export const MAX_STREAM_RESOURCES = 20000;

const counters = new WeakMap<NodeCache, Map<string, number>>();

/**
 * Resources currently held in a cache for each stream
 */
function streamCounts(cache: NodeCache): Map<string, number> {
    let counts = counters.get(cache);
    if (counts) return counts;

    const created = new Map<string, number>();
    counts = created;

    const release = (key: string) => {
        const stream = key.slice(0, key.lastIndexOf('-'));
        const count = (created.get(stream) ?? 0) - 1;

        if (count > 0) created.set(stream, count);
        else created.delete(stream);
    };

    cache.on('del', release);
    cache.on('expired', release);
    cache.on('flush', () => { created.clear(); });

    counters.set(cache, counts);
    return counts;
}

export class Manifest {
    static readonly URI_TAGS = ['#EXT-X-MAP', '#EXT-X-MEDIA', '#EXT-X-PART', '#EXT-X-PRELOAD-HINT'];

    static resourceHash(absoluteUrl: string): string {
        return createHash('sha256').update(absoluteUrl).digest('hex');
    }

    static rewriteSignedUrl(
        uri: string,
        baseUrl: string,
        stream: string,
        config: Config,
        cache: NodeCache,
        auth: string = ''
    ): string {
        const resolved = new URL(uri, baseUrl);

        if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
            throw new Err(400, null, `Unsupported media segment protocol: ${resolved.protocol}`);
        }

        const absoluteUrl = resolved.href;

        if (isLocalUpstream(absoluteUrl) !== isLocalUpstream(baseUrl)) {
            throw new Err(400, null, 'Media segment address is not permitted');
        }

        const resourceHash = Manifest.resourceHash(absoluteUrl);

        const ext = path.parse(resolved.pathname).ext;

        if (!ext || ext.length <= 1) {
            throw new Err(400, null, `Unsupported media segment type: ${ext}`);
        }

        const { url, expires } = generateSignedUrl(config.SigningSecret, stream, resourceHash, ext.slice(1), auth);

        const key = `${stream}-${resourceHash}`;

        if (!cache.has(key)) {
            const counts = streamCounts(cache);
            const count = counts.get(stream) ?? 0;

            if (count >= MAX_STREAM_RESOURCES) {
                throw new Err(429, null, 'Stream has too many active resources');
            }

            counts.set(stream, count + 1);
        }

        // The cache entry must outlive the token signed for it, otherwise an
        // expiring mapping turns into a 404 rather than the resource it signs
        cache.set(key, absoluteUrl, expires);

        return url;
    }

    static rewriteUriTag(
        line: string,
        baseUrl: string,
        stream: string,
        config: Config,
        cache: NodeCache,
        auth: string = ''
    ): string | null {
        const isUriTag = Manifest.URI_TAGS.some((tag) => line.startsWith(`${tag}:`));
        if (!isUriTag || !line.includes('URI="')) return null;

        return line.replace(/URI="([^"]+)"/, (_match, uri: string) => {
            const signedUrl = Manifest.rewriteSignedUrl(uri, baseUrl, stream, config, cache, auth);
            return `URI="${signedUrl}"`;
        });
    }

    static rewrite(
        content: string,
        baseUrl: string,
        stream: string,
        config: Config,
        cache: NodeCache,
        auth: string = ''
    ): string {
        if (!content.startsWith('#EXTM3U')) {
            console.error('Invalid M3U8 Manifest:', content.slice(0, 512));
            throw new Err(400, null, 'Invalid M3U8 Manifest');
        }

        const lines = content.split('\n');

        const resources = lines.filter((line) => {
            const trimmed = line.trim();
            return trimmed.length > 0 && (!trimmed.startsWith('#') || trimmed.includes('URI="'));
        }).length;

        if (resources > MAX_PLAYLIST_RESOURCES) {
            throw new Err(413, null, 'Playlist has too many entries');
        }

        const transformed = lines.map((line) => {
            const trimmed = line.trim();

            if (!trimmed) return line;

            const rewrittenUriTag = Manifest.rewriteUriTag(trimmed, baseUrl, stream, config, cache, auth);
            if (rewrittenUriTag) {
                return rewrittenUriTag;
            }

            // Pass through other tags
            if (trimmed.startsWith('#')) {
                return line;
            }

            // Handle URLs
            return Manifest.rewriteSignedUrl(trimmed, baseUrl, stream, config, cache, auth);
        });

        return transformed.join('\n');
    }
}
