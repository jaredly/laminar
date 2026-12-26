import { expect, it } from 'bun:test';
import { compileSource } from '../backend/checked-source.ts';
import { goTarget } from '@/src/backend/target.ts';
import { whereAsync } from '../backend/backends.ts';
import { net } from '../backend/owned-lens-samples.ts';

it('keeps the restore with the lens in emitted Go', async () => {
    const emit = (use: string) =>
        compileSource(`${net}{let conn = ~connection(1)\n ${use}\n sleep(1)}`, {
            target: goTarget('test'),
        }).code;
    expect(emit('let mut job = fn () { handle("a", ~conn) }\n job()')).toContain(
        '.restore = func(',
    );
    await whereAsync('go', () => {
        const code = emit('Task.detach(~async handle("a", ~conn))');
        expect(code).toContain('go func()');
        expect(code).toContain('.restore = func(');
    });
});
