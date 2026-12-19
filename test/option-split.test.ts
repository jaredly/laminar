// Guard for docs/done/option-bag-consolidation.md: a platform selection and effect aliases
// passed to any public source-compiling entry must reach the checker, so an ungranted host
// service reports a platform gap. The selection's spelling (`platform` vs `platformSelection`)
// is resolved by the entry; both spellings are covered where the bag documents them.
import { expect, test } from 'bun:test';
import {
    checkSource,
    checkSourceWithItems,
    checkTests,
    CompileError,
    programSource,
} from '@/src/frontend.ts';
import { checkProgram, MemoryModuleHost } from '@/src/modules.ts';
import { splitOptions } from '@/src/check-options.ts';
import { compileSource } from '@/src/compiler-core.ts';
import { tsTarget } from '@/src/backend/target.ts';
import { checkPlatformApplication } from '@/src/platform/check.ts';
import { type LocalPlatform } from '@/src/platform/manifest.ts';
import { testPlatformSelection } from './platforms/test-platform.ts';

/** The test platform does not grant `print`; a bare `print` is an ungranted host service. */
const source = 'print("x")';

/** A selection and an alias pair the checker must see; neither is granted by the platform. */
const selection = testPlatformSelection();
const effectAliases = new Map([['Print', 'io.print']]);

const gap = (fn: () => unknown) => {
    try {
        fn();
    } catch (error) {
        expect(error).toBeInstanceOf(CompileError);
        const found = error as CompileError;
        expect(found.code).toBe('platform/unauthorized-operation');
        expect(found.render()).toContain('Selected platform does not grant print');
        return;
    }
    throw Error('the platform selection did not reach the checker');
};

test('checkSource passes the selection and aliases to the checker', () => {
    gap(() => checkSource(source, { platform: selection, effectAliases }));
    gap(() => checkSource(source, { platformSelection: selection, effectAliases }));
});

test('checkSourceWithItems passes the selection and aliases to the checker', () => {
    gap(() => checkSourceWithItems(source, { platform: selection, effectAliases }));
});

test('checkTests passes the selection and aliases to the checker', () => {
    gap(() => checkTests(`test "gap" { ${source} }`, { platform: selection, effectAliases }));
});

test('checkProgram passes the selection and aliases to the checker', () => {
    gap(() =>
        checkProgram(
            programSource(source, {}),
            splitOptions({
                platformSelection: selection,
                effectAliases,
            }),
        ),
    );
});

test('compileSource passes the selection and aliases to the checker', () => {
    gap(() =>
        compileSource(source, {
            target: tsTarget('option-split'),
            platform: selection,
            effectAliases,
        }),
    );
});

test('checkPlatformApplication passes the selection and aliases to the checker', () => {
    const platform: LocalPlatform = {
        schemaVersion: 1,
        id: 'local:cli',
        root: '/pf',
        exposes: ['Console'],
        requirements: [{ kind: 'value', name: 'main', signature: '() => Int' }],
        adapters: [{ id: 'c', profile: 'c-native', abiVersion: 1 }],
    };
    const root = {
        id: '/app/main.lm',
        path: '/app/main.lm',
        text: `fn main() { ${source}\n 1 }`,
    };
    gap(() =>
        checkPlatformApplication(
            root,
            platform,
            splitOptions({
                platformSelection: selection,
                effectAliases,
                host: new MemoryModuleHost({ '/pf/Console.lm': 'type Console := {}' }),
            }),
        ),
    );
});
