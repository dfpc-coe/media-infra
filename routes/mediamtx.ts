import { Type } from '@sinclair/typebox';
import NodeCache from 'node-cache';
import Auth, { AuthResourceAccess, managementToken } from '../lib/auth.js';
import type { Config } from '../lib/config.js';
import Schema from '@openaddresses/batch-schema';
import { isHLSPath } from '../lib/payload.js'
import { getCloudTAKPath } from '../lib/persist.js';
import proxy from '../lib/proxy.js';
import { segment } from '../lib/segment.js';
import Err from '@openaddresses/batch-error';
import { authenticateMediaMTXRequest, MEDIA_MTX_AUTH_CACHE_TTL_SECONDS } from '../lib/mediamtx-auth.js';
import { MediaMTXAuthRequest, StandardResponse } from '../lib/types.js';

export function isLoopback(address: string | undefined): boolean {
    return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

export default async function router(schema: Schema, config: Config) {
    const authCache = new NodeCache({
        stdTTL: MEDIA_MTX_AUTH_CACHE_TTL_SECONDS,
        checkperiod: Math.max(1, Math.floor(MEDIA_MTX_AUTH_CACHE_TTL_SECONDS / 2)),
        useClones: false
    });

    await schema.post('/auth', {
        name: 'MediaMTX Auth',
        group: 'MediaMTX',
        description: 'Authenticate MediaMTX requests with a short-lived in-memory cache',
        body: MediaMTXAuthRequest,
        res: StandardResponse
    }, async (req, res) => {
        try {
            if (!isLoopback(req.socket.remoteAddress)) {
                throw new Err(404, null, 'Not Found');
            }

            const result = await authenticateMediaMTXRequest(config, authCache, req.body);
            res.status(result.status).json(result.body);
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/path', {
        name: 'Paths List',
        group: 'MediaMTX Paths',
        description: 'Returns Path List',
    }, async (req, res) => {
        try {
            await Auth.is_auth(config, req, {
                resources: [{ access: AuthResourceAccess.MEDIA }]
            });

            await proxy({
                url: 'http://localhost:4000/v3/paths/list',
                headers: {
                    'Authorization': `Basic ${btoa(`management:${managementToken(config.SigningSecret)}`)}`,
                },
            }, res);
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/path/:path', {
        name: 'Get Path',
        group: 'MediaMTX Paths',
        description: 'Return a single path',
        params: Type.Object({
            path: Type.String()
        }),
    }, async (req, res) => {
        try {
            await Auth.is_auth(config, req, {
                resources: [{ access: AuthResourceAccess.MEDIA }]
            });

            const lease = await getCloudTAKPath(config, req.params.path);

            if (lease.proxy && isHLSPath(lease.proxy)) {
                res.json({
                    name: req.params.path,
                    confName: req.params.path,
                    source: {
                        id: req.params.path,
                        type: 'hls'
                    },
                    ready: true,
                    readyTime: new Date().toISOString(),
                    tracks: [],
                    bytesReceived: 0,
                    bytesSent: 0,
                    readers: []
                })
            } else {
                await proxy({
                    url: `http://localhost:4000/v3/paths/get/${segment(req.params.path)}`,
                    headers: {
                        'Authorization': `Basic ${btoa(`management:${managementToken(config.SigningSecret)}`)}`,
                    },
                }, res);
            }
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.delete('/path/:path', {
        name: 'Paths List',
        group: 'MediaMTX Paths',
        description: 'Deletes a Path',
        params: Type.Object({
            path: Type.String()
        }),
    }, async (req, res) => {
        try {
            await Auth.is_auth(config, req, {
                resources: [{ access: AuthResourceAccess.MEDIA }]
            });

            await proxy({
                url: `http://localhost:4000/v3/paths/delete/${segment(req.params.path)}`,
                method: 'DELETE',
                headers: {
                    'Authorization': `Basic ${btoa(`management:${managementToken(config.SigningSecret)}`)}`,
                },
            }, res);
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.post('/path', {
        name: 'Server Config',
        group: 'MediaMTX Paths',
        description: 'Create Path Config',
        body: Type.Object({
            name: Type.String(),
            source: Type.Optional(Type.String()),
            record: Type.Boolean({
                default: false
            })
        }),
    }, async (req, res) => {
        try {
            await Auth.is_auth(config, req, {
                resources: [{ access: AuthResourceAccess.MEDIA }]
            });

            if (isHLSPath(req.body.source)) {
                res.json({
                    name: req.body.name,
                    source: req.body.source,
                    sourceOnDemand: true,
                    record: false
                })
            } else {
                await proxy({
                    url: `http://localhost:4000/v3/config/paths/add/${segment(req.body.name)}`,
                    method: 'POST',
                    headers: {
                        'Authorization': `Basic ${btoa(`management:${managementToken(config.SigningSecret)}`)}`,
                        'Content-Type': 'application/json'
                    },
                    body: {
                        name: req.body.name,
                        source: req.body.source ? req.body.source : undefined,
                        sourceOnDemand: req.body.source ? true : undefined,
                        record: req.body.record,
                        recordPath: '/opt/mediamtx/recordings/%path/%Y-%m-%d_%H-%M-%S-%f',
                        recordFormat: 'fmp4',
                        recordPartDuration: '1s',
                        recordSegmentDuration: '1h',
                        recordDeleteAfter: '7d'
                    }
                }, res);
            }
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.patch('/path/:path', {
        name: 'Server Config',
        group: 'MediaMTX Paths',
        description: 'Patch Path Config',
        params: Type.Object({
            path: Type.String()
        }),
        body: Type.Object({
            name: Type.Optional(Type.String()),
            source: Type.Optional(Type.String()),
            record: Type.Optional(Type.Boolean())
        }),
    }, async (req, res) => {
        try {
            await Auth.is_auth(config, req, {
                resources: [{ access: AuthResourceAccess.MEDIA }]
            });

            if (isHLSPath(req.body.source)) {
                res.json({
                    name: req.body.name,
                    source: req.body.source,
                    sourceOnDemand: true,
                    record: false
                })
            } else {
                await proxy({
                    url: `http://localhost:4000/v3/config/paths/patch/${segment(req.params.path)}`,
                    method: 'PATCH',
                    headers: {
                        'Authorization': `Basic ${btoa(`management:${managementToken(config.SigningSecret)}`)}`,
                        'Content-Type': 'application/json'
                    },
                    body: {
                        name: req.body.name,
                        source: req.body.source ? req.body.source : undefined,
                        sourceOnDemand: req.body.source ? true : undefined,
                        record: req.body.record,
                        recordPath: '/opt/mediamtx/recordings/%path/%Y-%m-%d_%H-%M-%S-%f',
                        recordFormat: 'fmp4',
                        recordPartDuration: '1s',
                        recordSegmentDuration: '1h',
                        recordDeleteAfter: '7d'
                    }
                }, res);
            }
        } catch (err) {
            Err.respond(err, res);
        }
    });


    await schema.get('/v3/config/global/get', {
        name: 'Global Config',
        group: 'MediaMTX',
        description: 'Returns Global Config',
    }, async (req, res) => {
        try {
            await Auth.is_auth(config, req, {
                resources: [{ access: AuthResourceAccess.MEDIA }]
            });

            await proxy({
                url: 'http://localhost:4000/v3/config/global/get',
                headers: {
                    'Authorization': `Basic ${btoa(`management:${managementToken(config.SigningSecret)}`)}`,
                },
            }, res);
        } catch (err) {
            Err.respond(err, res);
        }
    });

    await schema.get('/v3/recordings/get/:path', {
        name: 'Get Recordings',
        group: 'MediaMTX Recordings',
        description: 'Returns Recordings for a Path',
        params: Type.Object({
            path: Type.String()
        }),
    }, async (req, res) => {
        try {
            await Auth.is_auth(config, req, {
                resources: [{ access: AuthResourceAccess.MEDIA }]
            });

            await proxy({
                url: `http://localhost:4000/v3/recordings/get/${segment(req.params.path)}`,
                headers: {
                    'Authorization': `Basic ${btoa(`management:${managementToken(config.SigningSecret)}`)}`,
                },
            }, res);
        } catch (err) {
            Err.respond(err, res);
        }
    });
}
