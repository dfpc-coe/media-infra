import Err from '@openaddresses/batch-error';
import type { Config } from './config.js';
import { managementToken, leaseToken } from './auth.js';
import { isSegment, segment } from './segment.js';
import { fetch } from 'undici';
import { CloudTAKRemotePath, CloudTAKRemotePaths, Path } from './types.js';
import { createPayload, isHLSPath } from './payload.js';
import type { Static } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { schedule as cronSchedule } from 'node-cron';
import { syncSourceAllow } from './source-allow.js';

export async function schedule(config: Config) {
    cronSchedule('0,10,20,30,40,50 * * * * *', async () => {
        try {
            await sync(config);
        } catch (err) {
            console.error('Error during sync:', err);
        }
    });
}

/**
 * Perform a single sync operation
 */
export async function sync(config: Config) {
    await syncSourceAllow(config);
    await syncPaths(config);
}

/**
 * Sync Paths from CloudTAK to Media Server
 */
export async function syncPaths(config: Config): Promise<void> {
    const paths = await listCloudTAKPaths(config);

    const existing = await listMediaMTXPathsMap(config);

    for (const path of paths.values()) {
        const exists = existing.get(path.path);

        if (isHLSPath(path.proxy)) {
            // We use the HLS proxy for existing HLS streams
            continue;
        }

        const payload = createPayload(path);

        try {
            if (!exists) {
                await createMediaMTXPath(config, payload);
            } else if (
                exists.record !== payload.record
                || exists.runOnInit !== payload.runOnInit
            ) {
                await updateMediaMTXPath(config, payload);
            }
        } catch (err) {
            console.error(`Failed to sync path ${path.path}:`, err);
        }
    }

    for (const exist of existing.keys()) {
        if (!paths.has(exist)) {
            try {
                await removeMediaMTXPath(config, exist);
            } catch (err) {
                console.error(`Failed to remove path ${exist}:`, err);
            }
        }
    }
}

export async function removeMediaMTXPath(config: Config, uuid: string): Promise<void> {
    const url = new URL(`http://localhost:4000/v3/config/paths/delete/${segment(uuid)}`);

    const res = await fetch(url, {
        method: 'DELETE',
        headers: {
            'Authorization': `Basic ${btoa(`management:${managementToken(config.SigningSecret)}`)}`,
        },
    });

    if (!res.ok) throw new Error(await res.text());
}

export async function createMediaMTXPath(config: Config, path: Static<typeof Path>): Promise<void> {
    const url = new URL(`http://localhost:4000/v3/config/paths/add/${segment(path.name)}`);

    const res = await fetch(url, {
        method: 'POST',
        headers: {
            'Authorization': `Basic ${btoa(`management:${managementToken(config.SigningSecret)}`)}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(path)
    });

    if (!res.ok) throw new Error(await res.text());
}

export async function updateMediaMTXPath(config: Config, path: Static<typeof Path>): Promise<void> {
    const url = new URL(`http://localhost:4000/v3/config/paths/replace/${segment(path.name)}`);

    const res = await fetch(url, {
        method: 'POST',
        headers: {
            'Authorization': `Basic ${btoa(`management:${managementToken(config.SigningSecret)}`)}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(path)
    });

    if (!res.ok) throw new Error(await res.text());
}

export async function listMediaMTXPathsMap(config: Config): Promise<Map<string, Static<typeof Path>>> {
    const limit = 100;
    let page = 0;

    const paths = new Map<string, Static<typeof Path>>();

    while (true) {
        const url = new URL('http://localhost:4000/v3/config/paths/list');
        url.searchParams.append('itemsPerPage', String(limit));
        url.searchParams.append('page', String(page));

        const res = await fetch(url, {
            method: 'GET',
            headers: {
                'Authorization': `Basic ${btoa(`management:${managementToken(config.SigningSecret)}`)}`,
            }
        });

        if (!res.ok) {
            console.error(res);
            throw new Error(await res.text());
        }

        const body = await res.json() as {
            pageCount: number,
            itemCount: number,
            items: Array<Static<typeof Path>>
        };

        for (const item of body.items) {
            paths.set(item.name, item);
        }

        ++page;

        if (body.itemCount <= page * limit) {
            break;
        }
    }

    return paths;
}

export async function getCloudTAKPath(config: Config, path: string): Promise<Static<typeof CloudTAKRemotePath>> {
    if (!isSegment(path)) {
        throw new Err(404, null, 'Lease not found');
    }

    const url = new URL(process.env.API_URL + `/api/video/lease/${segment(path)}`);

    const res = await fetch(url, {
        method: 'GET',
        headers: {
            Authorization: `Bearer etl.${leaseToken(config.SigningSecret)}`
        }
    });

    if (res.status === 400 || res.status === 404) {
        throw new Err(404, null, 'Lease not found');
    } else if (!res.ok) {
        console.error(`Failed CloudTAK API Call: ${url.toString()}`);
        throw new Error(await res.text());
    }

    const lease = await res.json();

    if (!Value.Check(CloudTAKRemotePath, lease) || lease.path !== path) {
        console.error(`Unexpected CloudTAK Lease reply: ${url.toString()}`);
        throw new Err(404, null, 'Lease not found');
    }

    return lease;
}

export async function listCloudTAKPaths(config: Config): Promise<Map<string, Static<typeof CloudTAKRemotePath>>> {
    const limit = 100;
    let page = 0;

    const paths = new Map();

    while (true) {
        const url = new URL(process.env.API_URL + '/api/video/lease');
        url.searchParams.append('limit', String(limit));
        url.searchParams.append('expired', 'false');
        url.searchParams.append('ephemeral', 'all');
        url.searchParams.append('impersonate', 'true');
        url.searchParams.append('page', String(page));

        const res = await fetch(url, {
            method: 'GET',
            headers: {
                Authorization: `Bearer etl.${leaseToken(config.SigningSecret)}`
            }
        });

        if (!res.ok) {
            console.error(`Failed CloudTAK API Call: ${url.toString()}`);
            throw new Error(await res.text());
        }

        const body = await res.json() as Static<typeof CloudTAKRemotePaths>;

        for (const item of body.items) {
            paths.set(item.path, item);
        }

        ++page;

        if (body.total <= page * limit) {
            break;
        }
    }

    return paths;
}
