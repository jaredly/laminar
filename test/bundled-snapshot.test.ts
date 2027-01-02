// The checked bundled libraries are a generated file (docs/done/check-performance.md, Phase 2).
// It must be what checking them now produces, byte for byte, and must restore to schemes that
// behave like freshly checked ones.
import { expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderBundledSnapshot } from '../src/bundled-library-check.ts';
import { freshEffect } from '../src/core/semantic.ts';

const snapshot = () =>
    readFileSync(join(import.meta.dirname, '../src/frontend/bundled-snapshot.ts'), 'utf8');

// In a new process, because any earlier test may already have decoded the snapshot.
const EFFECT_IDS = `
    import { bundledMembers } from './src/bundled-members.ts';
    import { freshEffect } from './src/core/semantic.ts';
    const before = freshEffect();
    const ids = [...bundledMembers().bindings.values()].flatMap(
        ({ scheme }) => scheme.effects?.map((entry) => entry.id) ?? [],
    );
    console.log(JSON.stringify({ before, ids, after: freshEffect() }));
`;

it('gives the restored schemes effect variables of their own', () => {
    const child = Bun.spawnSync([process.execPath, '-e', EFFECT_IDS], {
        cwd: join(import.meta.dirname, '..'),
    });
    expect(child.stderr.toString()).toBe('');
    const { before, ids, after } = JSON.parse(child.stdout.toString()) as {
        before: number;
        ids: number[];
        after: number;
    };
    expect(ids.length).toBeGreaterThan(0);
    // Allocated when the snapshot was decoded, so no later variable is one of them.
    for (const id of ids) expect(id > before && id < after).toBe(true);
});

it('matches a fresh check of the bundled libraries (else: bun run bundled-members)', () => {
    const first = renderBundledSnapshot();
    expect(snapshot() === first).toBe(true);
    // Again, with the process-wide effect counter elsewhere.
    for (let i = 0; i < 1000; i++) freshEffect();
    expect(renderBundledSnapshot() === first).toBe(true);
});
