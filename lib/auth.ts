import type { Request } from 'express';
import Err from '@openaddresses/batch-error';
import jwt from 'jsonwebtoken';
import type { Config } from './config.js';

type AuthRequestLike = Pick<Request, 'headers' | 'header'> & {
    query?: unknown;
};

export type AuthResourceAccepted = {
    access: AuthResourceAccess;
    id?: string | number | undefined;
}

export enum AuthResourceAccess {
    MEDIA = 'media',
    LEASE = 'lease',
}

export function managementToken(token: string): string {
    return jwt.sign(
        {
            access: AuthResourceAccess.MEDIA,
            internal: true
        },
        token,
        {
            // 120 Seconds
            expiresIn: 120
        }
    )
}

export function leaseToken(token: string): string {
    return jwt.sign(
        {
            access: AuthResourceAccess.LEASE,
            id: 'any',
            internal: true
        },
        token,
        {
            expiresIn: 120
        }
    )
}

function castResourceAccessEnum(str: string): AuthResourceAccess | undefined {
  const value = AuthResourceAccess[str.toUpperCase() as keyof typeof AuthResourceAccess];
  return value;
}

export class AuthResource {
    id: number | string | undefined;
    access: AuthResourceAccess;
    token: string;
    internal: boolean;

    constructor(
        token: string,
        access: AuthResourceAccess,
        id: number | string | undefined,
        internal: boolean
    ) {
        this.token = token;
        this.internal = internal;
        this.access = access;
        this.id = id;
    }
}

/**
 * @class
 */
export default class Auth {
    /**
     * Is the requester authenticated - can be either a Resource or User auth
     *
     * @param config    - Server Config
     * @param req       - Express Request
     * @param opts.token        - Should URL query tokens be allowed (usually only for downloads)
     * @param opts.anyResources - Any Resource token can use this endpoint
     * @param resources         - Array of resource types that can use this endpoint
     */
    static async is_auth(
        config: Config,
        req: AuthRequestLike,
        opts: {
            token?: boolean;
            anyResources?: boolean;
            resources?: Array<AuthResourceAccepted>;
        } = {}
    ): Promise<AuthResource> {
        opts.token ??= false;
        opts.resources ??= [];
        opts.anyResources ??= false;

        const auth = await auth_request(config, req, { token: opts.token });

        if (!auth.access) {
            throw new Err(403, null, 'Authentication Required');
        }

        if (opts.anyResources && opts.resources.length > 0) {
            throw new Err(403, null, 'Server cannot specify defined resource access and any resource access together');
        } else if (!opts.anyResources && opts.resources.length === 0) {
            throw new Err(403, null, 'Resource token cannot access resource');
        }

        if (!auth.internal) {
            throw new Err(403, null, 'Only Internal Tokens can access MediaServer');
        }

        if (!opts.anyResources && !opts.resources.some((r) => {
            if (r.id !== undefined && r.id !== '' && r.id !== 0) {
                return r.access === auth.access && r.id === auth.id;
            }

            return r.access === auth.access;
        })) {
            throw new Err(403, null, 'Resource token cannot access this resource');
        }

        return auth;
    }
}

async function auth_request(
    config: Config,
    req: AuthRequestLike,
    opts?: {
        token: boolean
    }
): Promise<AuthResource> {
    try {
        if (req.header('authorization')) {
            const authorization = (req.header('authorization') || '').split(' ');

            if (authorization[0].toLowerCase() !== 'bearer') {
                throw new Err(401, null, 'Only "Bearer" authorization header is allowed')
            }

            if (!authorization[1]) {
                throw new Err(401, null, 'No bearer token present');
            }

            return await tokenParser(config, authorization[1], config.SigningSecret);
        }

        if (
            opts
            && opts.token
            && typeof req.query === 'object'
            && req.query !== null
            && 'token' in req.query
            && typeof req.query.token === 'string'
        ) {
            return await tokenParser(config, req.query.token, config.SigningSecret);
        }

        throw new Err(401, null, 'No Auth Present')
    } catch (err) {
        if (err instanceof Error && err.name === 'PublicError') {
            throw err;
        } else {
            throw new Err(401, new Error(String(err)), 'Invalid Token')
        }
    }
}

export async function tokenParser(
    config: Config,
    token: string,
    secret: string
): Promise<AuthResource> {
    token = token.replace(/^etl\./, '');

    const decoded = jwt.verify(token, secret);
    if (typeof decoded === 'string') throw new Err(400, null, 'Decoded JWT Should be Object');

    const claims: Record<string, unknown> = decoded;

    if (typeof claims.access !== 'string' || claims.access === '') throw new Err(401, null, 'Invalid Token');

    const internal = claims.internal === true;
    const id = typeof claims.id === 'string' || typeof claims.id === 'number' ? claims.id : undefined;

    if (!internal && (id === undefined || id === '' || id === 0)) throw new Err(401, null, 'Invalid Token');

    const access = castResourceAccessEnum(claims.access);
    if (access === undefined) throw new Err(400, null, 'Invalid Resource Access Value');

    return new AuthResource(`etl.${token}`, access, id, internal);
}

