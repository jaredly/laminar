// Fetching bundle bytes and the content-addressed blob cache. This is the only distribution
// module that touches the network. Whatever it returns is untrusted until `install` has compared
// its hash with the lockfile, so nothing here interprets the bytes.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DistributionError, hashBytes } from './archive.ts';

export type FetchOptions = {
    /** Refuse anything larger. Checked while streaming, not after. */
    readonly maxBytes?: number;
    readonly timeoutMs?: number;
};

export const DEFAULT_MAX_BUNDLE_BYTES = 256 * 1024 * 1024;

const isUrl = (source: string): boolean => /^[a-z][a-z0-9+.-]*:\/\//i.test(source);

/** A source as the lockfile records it: a URL stays a URL, a path becomes relative to `base`. */
export function normalizeSource(source: string, base: string): string {
    if (isUrl(source) && !source.startsWith('file://')) return source;
    const path = source.startsWith('file://') ? fileURLToPath(source) : resolve(base, source);
    return path;
}

/** Bytes from an http(s) URL or a local file. The caller verifies the hash. */
export async function fetchBytes(source: string, options: FetchOptions = {}): Promise<Uint8Array> {
    const limit = options.maxBytes ?? DEFAULT_MAX_BUNDLE_BYTES;
    if (!isUrl(source)) {
        try {
            const bytes = readFileSync(source);
            if (bytes.length > limit)
                throw new DistributionError(
                    'distribution/too-large',
                    `${source} exceeds ${limit} bytes`,
                );
            return bytes;
        } catch (error) {
            if (error instanceof DistributionError) throw error;
            throw new DistributionError('distribution/fetch-failed', `cannot read ${source}`);
        }
    }
    const url = new URL(source);
    if (url.protocol !== 'http:' && url.protocol !== 'https:')
        throw new DistributionError(
            'distribution/fetch-failed',
            `unsupported URL scheme ${url.protocol}`,
        );
    let response: Response;
    try {
        response = await fetch(url, { signal: AbortSignal.timeout(options.timeoutMs ?? 30_000) });
    } catch (error) {
        throw new DistributionError(
            'distribution/fetch-failed',
            `cannot fetch ${source}: ${(error as Error).message}`,
        );
    }
    if (!response.ok)
        throw new DistributionError(
            'distribution/fetch-failed',
            `cannot fetch ${source}: HTTP ${response.status}`,
        );
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = response.body?.getReader();
    if (reader)
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.length;
            if (total > limit) {
                await reader.cancel();
                throw new DistributionError(
                    'distribution/too-large',
                    `${source} exceeds ${limit} bytes`,
                );
            }
            chunks.push(value);
        }
    const out = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
        out.set(chunk, at);
        at += chunk.length;
    }
    return out;
}

/** Bundles by content hash, so an offline rebuild needs no source at all. */
export class BlobCache {
    readonly directory: string;
    constructor(directory: string) {
        this.directory = isAbsolute(directory) ? directory : resolve(directory);
    }
    pathOf(hash: string): string {
        return join(this.directory, `${hash.replace(':', '-')}.lmb`);
    }
    has(hash: string): boolean {
        return existsSync(this.pathOf(hash));
    }
    /**
     * The cached bytes, verified against the name they were stored under. A damaged entry is an
     * error rather than a silent miss: someone should know the cache was altered.
     */
    get(hash: string): Uint8Array | undefined {
        const path = this.pathOf(hash);
        if (!existsSync(path)) return undefined;
        const bytes = readFileSync(path);
        const actual = hashBytes(bytes);
        if (actual !== hash)
            throw new DistributionError(
                'distribution/hash-mismatch',
                `cache entry ${path} holds ${actual}, not ${hash}; remove it and install again`,
            );
        return bytes;
    }
    /** Store verified bytes under their own hash (atomically). */
    put(bytes: Uint8Array): string {
        const hash = hashBytes(bytes);
        const path = this.pathOf(hash);
        mkdirSync(dirname(path), { recursive: true });
        const temporary = `${path}.${process.pid}.tmp`;
        writeFileSync(temporary, bytes);
        try {
            renameSync(temporary, path);
        } catch (error) {
            rmSync(temporary, { force: true });
            throw error;
        }
        return hash;
    }
}
