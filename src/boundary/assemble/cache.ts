// Complete, content-verified assembly cache. Cache corruption is always a miss.
import { createHash } from 'node:crypto';
import {
    chmodSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    renameSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { canonicalJson } from '../fingerprint.ts';
import {
    ARTIFACT_FILE_NAME,
    parseArtifactDescription,
    serializeArtifactDescription,
    type ArtifactDescriptionV1,
} from './artifact.ts';

const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const entryPath = (directory: string, key: string) => join(directory, key.slice('sha256:'.length));

function regularPath(root: string, path: string): string {
    let current = root;
    if (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink())
        throw Error('invalid cache root');
    for (const part of path.split('/')) {
        current = join(current, part);
        if (lstatSync(current).isSymbolicLink()) throw Error('symlink in cache');
    }
    if (!lstatSync(current).isFile()) throw Error('non-file in cache');
    return current;
}

/** Copies verified bytes to the caller's fresh sibling stage; never publishes itself. */
export function restoreAssemblyCache(
    directory: string,
    key: string,
    stage: string,
): ArtifactDescriptionV1 | undefined {
    try {
        const root = entryPath(directory, key);
        const metadata = JSON.parse(readFileSync(regularPath(root, 'entry.json'), 'utf8'));
        if (metadata.schemaVersion !== 1 || metadata.key !== key) return undefined;
        const raw = readFileSync(regularPath(root, ARTIFACT_FILE_NAME), 'utf8');
        const parsed = parseArtifactDescription(JSON.parse(raw));
        if (!parsed.ok || digest(canonicalJson(parsed.value)) !== metadata.inventoryDigest)
            return undefined;
        // Verify everything before writing any files into staging.
        const files = parsed.value.files.map((file) => {
            const source = regularPath(root, file.path);
            if (
                process.platform !== 'win32' &&
                ((lstatSync(source).mode & 0o111) !== 0) !== file.executable
            )
                throw Error('permission mismatch');
            const bytes = readFileSync(source);
            if (digest(bytes) !== file.sha256) throw Error('hash mismatch');
            return { file, bytes };
        });
        for (const { file, bytes } of files) {
            const target = join(stage, file.path);
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, bytes);
            chmodSync(target, file.executable ? 0o755 : 0o644);
        }
        writeFileSync(join(stage, ARTIFACT_FILE_NAME), serializeArtifactDescription(parsed.value));
        return parsed.value;
    } catch {
        return undefined;
    }
}

/** Cache writes are best effort and atomic. A failed cache write cannot fail a build. */
export function storeAssemblyCache(
    directory: string,
    key: string,
    root: string,
    description: ArtifactDescriptionV1,
): void {
    let stage: string | undefined;
    try {
        mkdirSync(directory, { recursive: true });
        stage = mkdtempSync(join(directory, '.assembly-'));
        for (const file of description.files) {
            const bytes = readFileSync(regularPath(root, file.path));
            if (digest(bytes) !== file.sha256) throw Error('artifact changed during cache storage');
            const target = join(stage, file.path);
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, bytes);
            chmodSync(target, file.executable ? 0o755 : 0o644);
        }
        writeFileSync(join(stage, ARTIFACT_FILE_NAME), serializeArtifactDescription(description));
        writeFileSync(
            join(stage, 'entry.json'),
            canonicalJson({
                schemaVersion: 1,
                key,
                inventoryDigest: digest(canonicalJson(description)),
            }),
        );
        // Replace a corrupt prior entry so subsequent builds can recover.
        rmSync(entryPath(directory, key), { recursive: true, force: true });
        renameSync(stage, entryPath(directory, key));
        stage = undefined;
    } catch {
        /* optional cache storage */
    } finally {
        if (stage) rmSync(stage, { recursive: true, force: true });
    }
}
