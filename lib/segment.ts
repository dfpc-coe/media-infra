import Err from '@openaddresses/batch-error';

export function isSegment(value: string): boolean {
    return !!value && value !== '.' && value !== '..' && !/[/\\?#%]/.test(value);
}

/**
 * Encode a value as a single URL path segment
 */
export function segment(value: string): string {
    if (!isSegment(value)) throw new Err(400, null, 'Invalid path name');

    return encodeURIComponent(value);
}
