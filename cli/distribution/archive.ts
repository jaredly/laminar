// The bundle archive: a canonical, deterministic list of files.
//
// Layout (bytes, no compression, no timestamps, no permissions, no owners):
//
//   laminar-bundle 1\n
//   file <size> <path>\n<size raw bytes>\n      (repeated, sorted by the UTF-8 bytes of <path>)
//   end\n
//
// A bundle is identified by the SHA-256 of these bytes. Because the encoding of a given file set
// is unique, the hash identifies the content: the reader refuses any archive that is not exactly
// what the writer would have produced for the files it contains (unsorted entries, a size with a
// leading zero, trailing bytes), so there is one byte string per content and tampering cannot hide
// in encoding slack. Paths are checked before anything touches a filesystem.
//
// This module and the rest of `cli/distribution` are caller-side tooling. Nothing under `src/`
// imports them (tested by `phase6-distribution.test.ts`).
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

export class DistributionError extends Error {
    constructor(
        /** A stable code, always prefixed `distribution/`. */
        readonly code: string,
        message: string,
    ) {
        super(message);
        this.name = 'DistributionError';
    }
}

export type BundleLimits = {
    readonly maxEntries: number;
    readonly maxTotalBytes: number;
};
export const DEFAULT_LIMITS: BundleLimits = {
    maxEntries: 20_000,
    maxTotalBytes: 512 * 1024 * 1024,
};

export type BundleFile = { readonly path: string; readonly bytes: Uint8Array };

const MAGIC = 'laminar-bundle 1\n';
const END = 'end\n';
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/** `sha256:` and 64 lowercase hex digits. */
export const HASH_PATTERN = /^sha256:[0-9a-f]{64}$/;

export function hashBytes(bytes: Uint8Array): string {
    return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

/** Why a path may not appear in a bundle, or undefined when it is acceptable. */
export function badBundlePath(path: string): string | undefined {
    if (path === '') return 'empty path';
    if (encoder.encode(path).length > 240) return 'path longer than 240 bytes';
    if (/[\u0000-\u001f\u007f\\]/u.test(path)) return 'control character or backslash';
    if (path.startsWith('/')) return 'absolute path';
    for (const part of path.split('/')) {
        if (part === '') return 'empty path component';
        if (part === '.' || part === '..') return 'relative navigation component';
        if (part.endsWith('.') || part.endsWith(' ')) return 'component ends with a dot or space';
        if (part.includes(':')) return 'component contains a colon';
    }
    return undefined;
}

const compareUtf8 = (a: string, b: string): number =>
    Buffer.compare(Buffer.from(encoder.encode(a)), Buffer.from(encoder.encode(b)));

/** Reject duplicates, case-insensitive collisions and a file that is also a directory. */
function checkPathSet(paths: readonly string[]): void {
    const folded = new Map<string, string>();
    const directories = new Set<string>();
    for (const path of paths) {
        const key = path.toLowerCase();
        const previous = folded.get(key);
        if (previous !== undefined)
            throw new DistributionError(
                'distribution/bad-archive',
                previous === path
                    ? `duplicate entry ${JSON.stringify(path)}`
                    : `entries ${JSON.stringify(previous)} and ${JSON.stringify(path)} differ only by case`,
            );
        folded.set(key, path);
        const parts = path.split('/');
        for (let i = 1; i < parts.length; i++)
            directories.add(parts.slice(0, i).join('/').toLowerCase());
    }
    for (const path of paths)
        if (directories.has(path.toLowerCase()))
            throw new DistributionError(
                'distribution/bad-archive',
                `entry ${JSON.stringify(path)} is both a file and a directory`,
            );
}

/** The canonical archive of a file set. The order of `files` does not matter. */
export function packBundle(files: readonly BundleFile[]): Uint8Array {
    for (const file of files) {
        const bad = badBundlePath(file.path);
        if (bad)
            throw new DistributionError(
                'distribution/bad-archive',
                `cannot bundle ${JSON.stringify(file.path)}: ${bad}`,
            );
    }
    checkPathSet(files.map((file) => file.path));
    const sorted = [...files].sort((a, b) => compareUtf8(a.path, b.path));
    const parts: Uint8Array[] = [encoder.encode(MAGIC)];
    for (const file of sorted) {
        parts.push(encoder.encode(`file ${file.bytes.length} ${file.path}\n`));
        parts.push(file.bytes);
        parts.push(encoder.encode('\n'));
    }
    parts.push(encoder.encode(END));
    const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out;
}

const fail = (message: string): never => {
    throw new DistributionError('distribution/bad-archive', message);
};

/**
 * Read an archive. Anything that is not the exact canonical encoding of its own contents is
 * refused. Callers verify the hash first; this is the second line of defence.
 */
export function unpackBundle(
    bytes: Uint8Array,
    limits: BundleLimits = DEFAULT_LIMITS,
): BundleFile[] {
    const text = (from: number, to: number) => {
        try {
            return decoder.decode(bytes.subarray(from, to));
        } catch {
            return fail('header is not valid UTF-8');
        }
    };
    const lineEnd = (from: number): number => {
        const found = bytes.indexOf(10, from);
        return found < 0 ? fail('truncated archive') : found;
    };
    let at = 0;
    const magicEnd = lineEnd(0);
    if (text(0, magicEnd + 1) !== MAGIC) fail('not a laminar bundle (bad magic line)');
    at = magicEnd + 1;
    const files: BundleFile[] = [];
    let total = 0;
    for (;;) {
        const end = lineEnd(at);
        const line = text(at, end + 1);
        if (line === END) {
            at = end + 1;
            break;
        }
        const match = /^file (0|[1-9][0-9]{0,15}) (.+)\n$/u.exec(line);
        if (!match) return fail(`malformed entry header at byte ${at}`);
        const size = Number(match[1]);
        const path = match[2]!;
        const bad = badBundlePath(path);
        if (bad) fail(`entry ${JSON.stringify(path)}: ${bad}`);
        if (files.length >= limits.maxEntries) fail(`more than ${limits.maxEntries} entries`);
        total += size;
        if (total > limits.maxTotalBytes) fail(`contents exceed ${limits.maxTotalBytes} bytes`);
        const start = end + 1;
        if (start + size + 1 > bytes.length) fail('truncated archive');
        if (bytes[start + size] !== 10) fail(`entry ${JSON.stringify(path)}: missing terminator`);
        const previous = files.at(-1);
        if (previous && compareUtf8(previous.path, path) >= 0)
            fail(`entries are not strictly sorted at ${JSON.stringify(path)}`);
        files.push({ path, bytes: bytes.subarray(start, start + size) });
        at = start + size + 1;
    }
    if (at !== bytes.length) fail('trailing bytes after the end marker');
    checkPathSet(files.map((file) => file.path));
    return files;
}

/** Every regular file under `directory`, as bundle entries. Symlinks and special files fail. */
export function readDirectory(
    directory: string,
    exclude: (path: string) => boolean = () => false,
): BundleFile[] {
    const files: BundleFile[] = [];
    const walk = (relative: string) => {
        const here = relative ? join(directory, relative) : directory;
        for (const name of readdirSync(here).sort()) {
            const path = relative ? `${relative}/${name}` : name;
            if (exclude(path)) continue;
            const stat = lstatSync(join(directory, path));
            // A previous build's in-source mirror (e.g. host/go/laminar_generated) is derived
            // output at any depth, never bundle content; it is not read or walked at all. A
            // symlink or other non-directory of that name keeps the regular handling below.
            if (name === 'laminar_generated' && stat.isDirectory()) continue;
            if (stat.isDirectory()) walk(path);
            else if (stat.isFile())
                files.push({ path, bytes: readFileSync(join(directory, path)) });
            else
                throw new DistributionError(
                    'distribution/bad-archive',
                    `cannot bundle ${JSON.stringify(path)}: not a regular file or directory`,
                );
        }
    };
    walk('');
    return files;
}

/** Pack a directory tree. */
export function packDirectory(directory: string, exclude?: (path: string) => boolean): Uint8Array {
    return packBundle(readDirectory(directory, exclude));
}

/** Write the files below `destination`, which is created and must not already exist. */
export function extractFiles(files: readonly BundleFile[], destination: string): void {
    const root = resolve(destination);
    mkdirSync(root, { recursive: true });
    for (const file of files) {
        const target = resolve(root, file.path);
        // Paths were validated; this guards the join itself.
        if (!target.startsWith(root + sep))
            throw new DistributionError(
                'distribution/bad-archive',
                `entry ${JSON.stringify(file.path)} escapes the extraction directory`,
            );
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, file.bytes, { mode: 0o644 });
    }
}

export const removeTree = (path: string): void => rmSync(path, { recursive: true, force: true });
