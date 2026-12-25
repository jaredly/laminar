// A composite of the real `go-http` and `sqlite` platforms, checked against a stub adapter. The
// two platforms are used by relative path, so their own host files are never copied here.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareProject } from '@/src/platform-project.ts';
import { contractCheckTarget } from '@/src/platform-target.ts';

const fixture = join(import.meta.dir, 'web-sqlite');

/** The diagnostic codes of checking the application at `file` against the composite. */
function codes(file: string): string[] {
    const text = readFileSync(file, 'utf8');
    try {
        prepareProject({
            file,
            text,
            sourceId: file,
            target: 'native',
            typeErrors: 'strict',
            resolveTarget: contractCheckTarget,
            adapterId: 'local:web-sqlite/c-native',
        });
        return [];
    } catch (error) {
        const diagnostics = (error as { diagnostics?: { code: string }[] }).diagnostics;
        if (!diagnostics) throw error;
        return diagnostics.map((one) => one.code);
    }
}

test('an application of the composite uses Http, Db and Query and checks', () => {
    expect(codes(join(fixture, 'apps/ok/main.lm'))).toEqual([]);
});

test('the contract does not grant the open effect, so an application cannot open a database', () => {
    expect(codes(join(fixture, 'apps/open/main.lm'))).toEqual(['undeclared-effect']);
});
