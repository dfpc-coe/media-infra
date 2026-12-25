import fs from 'node:fs/promises';
import jwt from 'jsonwebtoken';
import { fetch } from 'undici';
import type { Agent } from 'undici';
import { guardedAgent } from '@tak-ps/node-safeurl';
import type { Config } from './config.js';

export const SOURCE_ALLOW_FILE = process.env.SOURCE_ALLOW_FILE || '/tmp/source-allow';

let allow: string[] = [];
let guard: Agent = guardedAgent();
let lastError = '';

/**
 * Dispatcher for outside HLS sources, refusing internal addresses that are not approved
 */
export function sourceGuard(): Agent {
    return guard;
}

export function sourceAllow(): string[] {
    return allow;
}

/**
 * Reduce allow entries (hostname or origin) to the host or host:port lines read by MediaMTX
 */
export function sourceAllowLines(entries: string[]): string[] {
    const lines = new Set<string>();

    for (const entry of entries) {
        const trimmed = entry.trim();
        if (!trimmed) continue;

        let url: URL;
        try {
            url = new URL(trimmed.includes('://') ? trimmed : `http://${trimmed}`);
        } catch {
            continue;
        }

        if (!url.hostname) continue;

        lines.add(url.port ? `${url.hostname}:${url.port}` : url.hostname);
    }

    return Array.from(lines).toSorted();
}

export async function setSourceAllow(entries: string[], file = SOURCE_ALLOW_FILE): Promise<void> {
    const next = Array.from(new Set(entries.map((e) => e.trim()).filter(Boolean))).toSorted();

    if (JSON.stringify(next) !== JSON.stringify(allow)) {
        const previous = guard;
        allow = next;
        guard = guardedAgent({ allow });
        previous.close().catch(() => {});
    }

    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, sourceAllowLines(allow).join('\n') + '\n');
    await fs.rename(tmp, file);
}

export async function fetchSourceAllow(config: Config): Promise<string[]> {
    const url = new URL(process.env.API_URL + '/api/video/proxy');

    const res = await fetch(url, {
        method: 'GET',
        headers: {
            Authorization: `Bearer etl.${jwt.sign({ access: 'lease', id: 'any', internal: true }, config.SigningSecret)}`
        }
    });

    if (!res.ok) throw new Error(`Failed CloudTAK API Call: ${url.toString()}: ${res.status}`);

    const body = await res.json() as { allow?: unknown };

    if (!Array.isArray(body.allow) || !body.allow.every((a) => typeof a === 'string')) {
        throw new Error(`Invalid CloudTAK API Response: ${url.toString()}`);
    }

    return body.allow;
}

/**
 * Sync the approved internal sources from CloudTAK, keeping the last list on failure
 */
export async function syncSourceAllow(config: Config): Promise<void> {
    try {
        await setSourceAllow(await fetchSourceAllow(config));
        lastError = '';
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (message !== lastError) console.error('warn - Failed to sync source allow list:', message);
        lastError = message;

        await setSourceAllow(allow);
    }
}
