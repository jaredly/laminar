// Characterization of requirement checking, pinned before the probe-based checker is replaced
// (docs/plans/platform-split.md, phase 1). Each row records what the checker reports today: the
// diagnostic code, the primary label and the primary source id. Phase 4 must keep these codes
// and labels; the source id for application-side mismatches is the application root.
import { describe, expect, it, spyOn } from 'bun:test';
import { CompileError } from '@/src/frontend.ts';
import { MemoryModuleHost } from '@/test/module-check.ts';
import * as modules from '@/src/modules.ts';
import { checkPlatformApplication } from '@/src/platform/check.ts';
import { platformModuleOptions } from '@/src/platform/module-options.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import { type LocalPlatform } from '@/src/platform/manifest.ts';
import { ItemCache, sessionMemos, sessionOf } from '@/src/item-cache.ts';
import { cNativeTarget } from '../boundary/helpers.ts';

const APP = '/app/main.lm';
const CLOCK = `type Clock := {}
impl Clock {
    effect Sleep
    effect Clock
    hosted pause :: (Int) ={!Sleep}> ()
    hosted tick :: (Int) ={!Clock}> ()
}
`;
const BOOM = 'type Boom := {}\n';

type Requirement = LocalPlatform['requirements'][number];
type Outcome = 'OK' | { code: string; label: string | undefined; sourceId: string | undefined }[];

function platformOf(requirements: readonly Requirement[]): LocalPlatform {
    return {
        schemaVersion: 1,
        id: 'local:matrix',
        root: '/pf',
        exposes: ['Clock'],
        requirements,
        adapters: [],
    };
}

// Checks an application root against a platform's requirements without toolchains, reporting
// each diagnostic as (code, primary label, primary source id).
function outcome(requirements: readonly Requirement[], text: string): Outcome {
    const platform = platformOf(requirements);
    const parts = platformModuleOptions(
        platform,
        'pf',
        '/app',
        new MemoryModuleHost({ '/pf/Clock.lm': CLOCK, '/pf/Boom.lm': BOOM }),
    );
    try {
        checkPlatformApplication({ id: APP, path: APP, text }, platform, {
            graph: parts.graph,
            check: {},
            authority: parts.authority,
        });
        return 'OK';
    } catch (error) {
        if (!(error instanceof CompileError)) throw error;
        return error.diagnostics.map((d) => ({
            code: d.code,
            label: d.primary?.label,
            sourceId: d.primary?.sourceId,
        }));
    }
}

const value = (signature: string, name = 'main'): Requirement => ({
    kind: 'value',
    name,
    signature,
});

const mismatch = (label: string) => [{ code: 'type-mismatch', label, sourceId: APP }];

describe('requirement shapes: value requirements against the root scope', () => {
    it('accepts a value with a matching signature', () => {
        expect(outcome([value('() => Int')], 'fn main() { 42 }')).toBe('OK');
    });

    it('reports a wrong result type as type-mismatch at the application root', () => {
        expect(outcome([value('() => Int')], 'fn main() { "x" }')).toEqual(
            mismatch('required main interface'),
        );
    });

    it('reports a wrong arity as arity-mismatch at the application root', () => {
        expect(outcome([value('() => Int')], 'fn main(a) { 42 }')).toEqual([
            { code: 'arity-mismatch', label: 'required main interface', sourceId: APP },
        ]);
    });

    it('reports an ownership-mode difference as mode-mismatch', () => {
        expect(outcome([value('(~Int) => ()')], 'fn main(x) { () }')).toEqual([
            { code: 'mode-mismatch', label: 'required main interface', sourceId: APP },
        ]);
        expect(outcome([value('(Int) => ()')], 'fn main(x) { () }')).toBe('OK');
    });

    it('accepts a polymorphic root against a concrete or polymorphic requirement', () => {
        expect(outcome([value('(a) => a')], 'fn main(x) { x }')).toBe('OK');
        expect(outcome([value('(Int) => Int')], 'fn main(x) { x }')).toBe('OK');
    });

    it('accepts an extra effect on the root, as the probe compares it today', () => {
        // Pinned as today: an effectful root passes a pure requirement. Phase 3 must match this
        // direction (actual may carry more effects than the probe required) or change it explicitly.
        expect(outcome([value('() => ()')], 'import pf.Clock\nfn main() Clock.pause(1)')).toBe(
            'OK',
        );
    });

    it('reports a narrower root effect requirement as unknown-effect when the root does not import the module', () => {
        expect(outcome([value('() ={!Clock.Sleep}> ()')], 'fn main() { () }')).toEqual([
            { code: 'unknown-effect', label: 'required main interface', sourceId: APP },
        ]);
    });

    it('accepts a narrower root effect requirement when the root imports the module', () => {
        expect(
            outcome([value('() ={!Clock.Sleep}> ()')], 'import pf.Clock\nfn main() { () }'),
        ).toBe('OK');
    });

    it('accepts a module-qualified effect that shares its module name', () => {
        expect(
            outcome([value('() ={!Clock.Clock}> ()')], 'import pf.Clock\nfn main() Clock.tick(1)'),
        ).toBe('OK');
        expect(
            outcome([value('() ={!Clock.Clock}> ()')], 'import pf.Clock\nfn main() { () }'),
        ).toBe('OK');
    });

    it('accepts an inferred extra thrown error on the root, as the probe compares it today', () => {
        expect(outcome([value('() => ()')], 'fn main() { throw Boom(1) }')).toBe('OK');
    });

    it('accepts a narrower thrown-error requirement, as the probe compares it today', () => {
        expect(outcome([value('() ={[Boom(Int)]}> ()')], 'fn main() { () }')).toBe('OK');
    });

    it('reports a missing value as platform/missing-requirement at the application root', () => {
        expect(outcome([value('() => ()')], 'fn other() { () }')).toEqual([
            { code: 'platform/missing-requirement', label: undefined, sourceId: APP },
        ]);
    });

    it('reports a missing type requirement as platform/missing-requirement', () => {
        expect(outcome([{ kind: 'type', name: 'Config' }], 'fn other() { () }')).toEqual([
            { code: 'platform/missing-requirement', label: undefined, sourceId: APP },
        ]);
    });
});

describe('requirement shapes: type requirements with derivations', () => {
    const CONTRACT = '/app/pf/platform.lm';

    it('reports a derived type requirement with no application type as platform/missing-type in the contract', () => {
        let caught: CompileError | undefined;
        try {
            preparePlatformProject({
                root: {
                    id: APP,
                    path: APP,
                    text: 'app { pf: platform "./pf" }\nfn platformRun() { 0 }\n',
                },
                contract: {
                    id: CONTRACT,
                    path: CONTRACT,
                    text: `platform "local:matrix"\nrequires {\n    type Config derives schema\n}\nexposes []\n`,
                },
                config: {
                    id: '/app/pf/platform.json',
                    path: '/app/pf/platform.json',
                    text: JSON.stringify({
                        schemaVersion: 1,
                        id: 'local:matrix',
                        root: '.',
                        adapters: [
                            {
                                id: 'local:matrix/c-native',
                                profile: 'c-native',
                                abiVersion: 1,
                                exports: { platformRun: 'platformRun' },
                            },
                        ],
                    }),
                },
                host: new MemoryModuleHost({}),
                modules: [],
                exports: ['platformRun'],
                profile: 'c-native',
                target: cNativeTarget,
                mode: 'dual',
                typeErrors: 'strict',
            });
        } catch (error) {
            if (error instanceof CompileError) caught = error;
            else throw error;
        }
        expect(caught).toBeDefined();
        expect(
            caught!.diagnostics.map((d) => ({
                code: d.code,
                label: d.primary?.label,
                sourceId: d.primary?.sourceId,
            })),
        ).toEqual([{ code: 'platform/missing-type', label: undefined, sourceId: CONTRACT }]);
    });
});

describe('analyzeProgram invocations per platform check', () => {
    it('runs the graph once, however many value requirements there are', () => {
        const spy = spyOn(modules, 'analyzeProgram');
        try {
            const result = outcome(
                [
                    value('() => Int', 'main'),
                    value('() => ()', 'helper'),
                    value('() => ()', 'extra'),
                ],
                'fn main() { 42 }\nfn helper() { () }\nfn extra() { () }',
            );
            expect(result).toBe('OK');
            // Requirements are a query on the checked program, not a probe per requirement.
            expect(spy.mock.calls.length).toBe(1);
        } finally {
            spy.mockRestore();
        }
    });
});

describe('requirement checking on a unit restored from the group cache', () => {
    // The second check restores every group of the root from the cache, so nothing of the root
    // is checked again; its requirements must still be elaborated and compared.
    const checkWith = (cache: ItemCache, requirements: readonly Requirement[], text: string) => {
        const platform = platformOf(requirements);
        const parts = platformModuleOptions(
            platform,
            'pf',
            '/app',
            new MemoryModuleHost({ '/pf/Clock.lm': CLOCK, '/pf/Boom.lm': BOOM }),
        );
        return checkPlatformApplication({ id: APP, path: APP, text }, platform, {
            graph: parts.graph,
            check: {},
            authority: parts.authority,
            ...sessionMemos(sessionOf(cache)),
        });
    };
    const text = 'import pf.Clock\ntype Box := {n: Int}\nfn main(b: Box) { Clock.pause(b.n) }';

    it('compares a restored root against signatures that name its own types and effects', () => {
        const cache = new ItemCache();
        const requirement = value('(Box) ={!Clock.Sleep}> ()');
        checkWith(cache, [requirement], text);
        const stores = cache.stats.stores;
        expect(stores).toBeGreaterThan(0);
        checkWith(cache, [requirement], text);
        expect(cache.stats.hits).toBeGreaterThan(0);
        expect(cache.stats.stores).toBe(stores);
        expect(() => checkWith(cache, [value('(Box) => String')], text)).toThrow(
            /required main interface|differ|must be/,
        );
    });
});
