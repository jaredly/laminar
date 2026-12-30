import { expect, test } from 'bun:test';
import { CompileError } from '@/src/core/errors.ts';
import {
    playgroundMainPath,
    prepareBundledPlatform,
    registerBundledPlatform,
} from '@/src/project-files.ts';

function entrySymbols(project: ReturnType<typeof prepareBundledPlatform>): string[] {
    const bindings = project.spec.bindings;
    if (bindings?.kind !== 'parsed') throw Error('expected derived bindings');
    return bindings.file.exports.map((entry) => entry.symbol);
}

const platformFiles = (adapters: object, entries = 'fn platformRun() { main() }\n') => ({
    'platform.json': JSON.stringify({
        schemaVersion: 2,
        id: 'local:adapter-entries-fixture',
        modules: ['Driver'],
        entries: ['platformRun'],
        adapters,
    }),
    'platform.lm':
        'platform "local:adapter-entries-fixture"\nrequires { main :: () => Int }\nexposes [Driver]\n',
    'Driver.lm': 'type Driver = {}\n',
    'entry.lm': entries,
});

registerBundledPlatform(
    'adapter-entries-fixture',
    platformFiles(
        {
            'ts-node': { entries: ['platformAlternate'] },
            'wasm-direct-node': {},
        },
        'fn platformRun() { main() }\nfn platformAlternate() { main() }\n',
    ),
);

registerBundledPlatform(
    'adapter-entries-missing-fixture',
    platformFiles({ 'wasm-direct-node': { entries: ['platformMissing'] } }),
);

const source = {
    id: playgroundMainPath,
    path: playgroundMainPath,
    text: 'app { pf: platform "./platforms/adapter-entries-fixture" }\nfn main(): Int { 7 }\n',
};

test('an adapter entries override changes only the selected profile entries', () => {
    const ts = prepareBundledPlatform(source, 'adapter-entries-fixture');
    expect(ts.adapter.profile).toBe('ts-node');
    expect(ts.entry).toBe(true);
    expect(ts.root.text.endsWith('platformAlternate()\n')).toBe(true);
    expect(entrySymbols(ts)).toEqual(['platformAlternate']);

    const wasm = prepareBundledPlatform(source, 'adapter-entries-fixture', {
        profile: 'wasm-direct-node',
    });
    expect(wasm.adapter.profile).toBe('wasm-direct-node');
    expect(wasm.entry).toBe(false);
    expect(entrySymbols(wasm)).toEqual(['platformRun']);
});

test('an adapter entry that is not declared is a diagnostic', () => {
    try {
        prepareBundledPlatform(
            {
                ...source,
                text: source.text.replace(
                    './platforms/adapter-entries-fixture',
                    './platforms/adapter-entries-missing-fixture',
                ),
            },
            'adapter-entries-missing-fixture',
            { profile: 'wasm-direct-node' },
        );
        throw Error('expected the missing entry to fail preparation');
    } catch (error) {
        expect(error).toBeInstanceOf(CompileError);
        const diagnostic = (error as CompileError).diagnostics[0]!;
        expect(diagnostic.code).toBe('platform/missing-entry');
        expect(diagnostic.message).toContain('platformMissing');
    }
});
