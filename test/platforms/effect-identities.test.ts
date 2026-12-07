import { expect, test } from 'bun:test';
import { analyzeProgram, checkProgram, MemoryModuleHost } from '../../src/modules.ts';
import { platformModuleOptions, type LocalPlatform } from '../../src/platform.ts';
import { declarationIdentity } from '../../src/frontend/identity.ts';
import { EFFECT_INTERFACE_VERSION, effectPrinter, writeEffects } from '../../src/effects.ts';
import { verifyTypedProgram } from '../../src/typed-ir/verify-ir.ts';
import {
    compatibilityPlatform,
    compatibilityDeclarationSources,
    compatibilityEffectAliases,
} from '../../src/compatibility-platform.ts';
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
    return analyzeProgram(root(text), { ...options, typeErrors: mode, mode: 'dual' });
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
    const program = checkProgram(root(text), { ...options, mode: 'dual' });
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
    expect(writeEffects(terms)).toContain('package/');
});

test('bundled declarations and legacy aliases use the ordinary package identity model', () => {
    const options = platformModuleOptions(
        compatibilityPlatform,
        'pf',
        '/app',
        new MemoryModuleHost(compatibilityDeclarationSources),
    );
    const c = analyzeProgram(
        root('import pf.Console\nf :: () ={!Console.Stdout}> ()\nfn f() ()'),
        options,
    );
    const iface = [...c.interfaces.values()][0]!;
    const effect = [...iface.checked.types.values()].find((d) => d.kind === 'alias' && d.effectId);
    expect(effect?.kind === 'alias' && effect.effectId).toBe(
        compatibilityEffectAliases.get('Stdout'),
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
    expect(() =>
        analyzeProgram(root(text), { ...options, moduleInterfaces: interfaces }),
    ).not.toThrow();
    for (const iface of interfaces.values()) iface.effectInterfaceVersion = 1;
    expect(() => analyzeProgram(root(text), { ...options, moduleInterfaces: interfaces })).toThrow(
        'effect interface version',
    );
});
