// An artifact is built in place, so a directory left by an unfinished build must be reusable.
import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeLibrarySourceArtifact } from '@/src/boundary/index.ts';

const roots: string[] = [];
afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function directory(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), 'laminar-destination-'));
    roots.push(root);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
    return root;
}

const build = (destination: string) =>
    writeLibrarySourceArtifact({
        destination,
        ownerId: 'test',
        adapterId: 'test',
        files: [{ path: 'library.c', bytes: new TextEncoder().encode('int x;\n') }],
    });

describe('building into the destination', () => {
    it('clears what a process that has exited left behind', () => {
        const exited = spawnSync(process.execPath, ['-e', '']).pid;
        const root = directory({
            '.laminar-incomplete': String(exited),
            'artifact.json': '{}',
            'stale.o': '',
        });
        expect(build(root).ok).toBe(true);
        expect(readdirSync(root).sort()).toEqual(['artifact.json', 'library.c']);
    });

    it('leaves a directory that a running process is building', () => {
        const root = directory({ '.laminar-incomplete': String(process.ppid), 'half.o': '' });
        expect(build(root).ok).toBe(false);
        expect(existsSync(join(root, 'half.o'))).toBe(true);
    });

    it("leaves a user's directory", () => {
        const root = directory({ 'notes.txt': 'mine' });
        expect(build(root).ok).toBe(false);
        expect(readdirSync(root)).toEqual(['notes.txt']);
    });
});
