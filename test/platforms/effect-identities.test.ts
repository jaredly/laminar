import { expect, test } from 'bun:test';
import { analyzeProgram, MemoryModuleHost } from '@/test/module-check.ts';
import {
    analyzeProgram as analyzeSplitProgram,
    checkProgram as checkSplitProgram,
} from '@/src/modules.ts';
import type { CheckOptions, SplitOptions } from '@/src/check-options.ts';
import { platformModuleOptions } from '@/src/platform/module-options.ts';
import { type LocalPlatform } from '@/src/platform/manifest.ts';
import { declarationIdentity } from '@/src/frontend/identity.ts';
import { EFFECT_INTERFACE_VERSION, effectPrinter, writeEffects } from '@/src/effects.ts';
import { verifyTypedProgram } from '@/src/typed-ir/verify-ir.ts';
const split = (
    parts: ReturnType<typeof platformModuleOptions>,
    check: CheckOptions = {},
): SplitOptions => ({
    graph: parts.graph,
    check,
    authority: parts.authority,
});
const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
const declaration = `type Hidden := {}
impl Hidden { effect Secret }
type Console := {}
impl Console {
 effect Stdout
 type Output = [Stdout]
 hosted line :: (String) ={!Output}> ()
}`;
const platform: LocalPlatform = {
    schemaVersion: 1,
    id: 'local:effects',
    root: '/pf',
    exposes: ['Console'],
    requirements: [],
    adapters: [],
};
function checked(
    text = 'import pf.Console\nfn main() Console.line("hi")',
    p = platform,
    file = declaration,
    mode: 'strict' | 'defer' = 'strict',
) {
    const options = platformModuleOptions(
        p,
        'pf',
        '/app',
        new MemoryModuleHost({ [`${p.root}/Console.lm`]: file }),
    );
    return analyzeSplitProgram(root(text), split(options, { typeErrors: mode }));
}
const effect = (c: ReturnType<typeof checked>) =>
    (c.hostedDeclarations[0]!.type as any).effects.names[0] as string;

test('associated effect identities survive aliasing, import renames, package relocation and adapter changes', () => {
    const original = checked();
    const renamed = checked(
        'import pf.Console as Output\nf :: () ={!Output.Output}> ()\nfn f() Output.line("hi")',
    );
    const relocated = checked(undefined, {
        ...platform,
        root: '/cache/package',
        adapters: [{ id: 'go', profile: 'go-native', abiVersion: 1 }],
    });
    expect(effect(original)).toBe(
        declarationIdentity('package/local%3Aeffects/Console.lm', ['Console', 'Stdout']),
    );
    expect(effect(renamed)).toBe(effect(original));
    expect(effect(relocated)).toBe(effect(original));
    expect(effect(checked(undefined, { ...platform, id: 'other:effects' }))).not.toBe(
        effect(original),
    );
    expect([...original.interfaces.values()][0]!.effectInterfaceVersion).toBe(
        EFFECT_INTERFACE_VERSION,
    );
});

test('declared IDs survive higher order calls, first class values, lens cleanup, provenance and IR verification', () => {
    const text = `import pf.Console
apply :: (() ={!e}> ()) ={!e}> ()
fn apply(g) g()
fn noisy() ~{ lens v <- 1
 Console.line("cleanup") }
fn main() { let output = Console.line
 apply(fn () output("hi"))
 let c = ~noisy()
 () }`;
    const c = checked(text);
    const options = platformModuleOptions(
        platform,
        'pf',
        '/app',
        new MemoryModuleHost({ '/pf/Console.lm': declaration }),
    );
    const program = checkSplitProgram(root(text), split(options));
    expect(() => verifyTypedProgram(program)).not.toThrow();
    expect(JSON.stringify(program)).toContain(effect(c));
    const analyses = [...c.analyses.values()];
    expect(
        analyses.some((a) =>
            JSON.stringify([...a.interface.values.values()].map((v) => v.scheme)).includes(
                effect(c),
            ),
        ),
    ).toBe(true);
    expect(
        [...c.analyses.values()].some((a) =>
            [...a.effectSightings.values()].some((get) => get().body.has(effect(c))),
        ),
    ).toBe(true);
});

test('ordinary source, private effects and ambient effect names cannot gain declaration authority', () => {
    for (const typeErrors of ['strict', 'defer'] as const) {
        expect(() =>
            analyzeProgram(root('type Fake := {}\nimpl Fake { effect Stdout }'), { typeErrors }),
        ).toThrow('authority');
        expect(() =>
            checked(
                'import pf.Console\nf :: () ={!Console.Hidden.Secret}> ()\nfn f() ()',
                platform,
                declaration,
                typeErrors,
            ),
        ).toThrow();
        expect(() =>
            checked('f :: () ={!Stdout}> ()\nfn f() ()', platform, declaration, typeErrors),
        ).toThrow();
    }
});

test('equal display paths are qualified by package at presentation boundaries', () => {
    const ids = [
        effect(checked()),
        effect(checked(undefined, { ...platform, id: 'other:effects' })),
    ];
    const terms = effectPrinter([{ id: 1, names: ids, includes: [], limits: [] }], new Set())(1);
    expect(new Set(terms).size).toBe(2);
    expect(writeEffects(terms)).toBe(
        '![local:effects/Console.Stdout, other:effects/Console.Stdout]',
    );
});

test('checked effect interfaces round trip with identities and reject old formats', () => {
    const c = checked();
    const interfaces = new Map(
        [...c.interfaces]
            .filter(([unit]) => unit !== c.graph.root)
            .map(([unit, iface]) => [unit.source.id, structuredClone(iface)]),
    );
    const options = platformModuleOptions(
        platform,
        'pf',
        '/app',
        new MemoryModuleHost({ '/pf/Console.lm': declaration }),
    );
    const text = 'import pf.Console as C\nf :: () ={!C.Output}> ()\nfn f() ()';
    const withInterfaces = (splitOptions: SplitOptions): SplitOptions => ({
        ...splitOptions,
        graph: { ...splitOptions.graph, moduleInterfaces: interfaces },
    });
    expect(() => analyzeSplitProgram(root(text), withInterfaces(split(options)))).not.toThrow();
    for (const iface of interfaces.values()) iface.effectInterfaceVersion = 1;
    expect(() => analyzeSplitProgram(root(text), withInterfaces(split(options)))).toThrow(
        'effect interface version',
    );
});
