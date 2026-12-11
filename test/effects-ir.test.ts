import { legacyEffectAliases as compatibilityEffectAliases } from './platforms/test-host.ts';
import { describe, expect, it } from 'bun:test';
import { wasm32Emscripten } from '../src/backend/target.ts';
import { checkProgram, MemoryModuleHost } from '../src/modules.ts';
import { specializeProgram } from '../src/specialize/specialize.ts';
import type { SemanticType } from '../src/frontend/elaborated.ts';
import type { TypedProgram } from '../src/typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { legacyTaskSelection, needsLegacyTaskBindings } from './platforms/test-host.ts';

const check = (text: string, mode: 'pure' | 'dual' = 'pure', files: Record<string, string> = {}) =>
    checkProgram(
        { id: '/app/main.lm', path: '/app/main.lm', text },
        {
            host: new MemoryModuleHost(files),
            mode,
            ...(needsLegacyTaskBindings(text) || Object.values(files).some(needsLegacyTaskBindings)
                ? { platformSelection: legacyTaskSelection(mode === 'dual') }
                : {}),
        },
    );
/** The published type of the definition whose source name ends in `name`. */
const signature = (program: TypedProgram, name: string): SemanticType & { tag: 'fn' } => {
    const unit = program.units.find((u) =>
        u.bindings.some((b) => b.definition === u.definition && b.name.endsWith(name)),
    )!;
    return unit.signature.type as SemanticType & { tag: 'fn' };
};
const effectKeys = (value: unknown): number =>
    JSON.stringify(value, (key, child) => (key === 'runtimeAuthority' ? undefined : child)).split(
        '"includes":',
    ).length - 1;

const lenses = `fn noisy() ~{
    lens v <- 1
    sleep(1)
}
fn peek(~c) { let _ = dup(~c)
    () }
fn end(mut ~c) { peek(~c) }
fn boom() { throw Boom }
`;

describe('effects in typed IR', () => {
    it('says what each definition performs, and nothing for a pure one', () => {
        const program = check('fn f() sleep(1)\nfn g() 1\n{ f()\n g() }');
        expect(signature(program, 'f').effects?.names).toEqual([
            compatibilityEffectAliases.get('Sleep')!,
        ]);
        expect(signature(program, 'g').effects).toBeUndefined();
    });
    it('keeps a limit on a parameter', () => {
        const program = check('quiet :: (() ={![]}> ()) => ()\nfn quiet(g) g()\n1');
        const [arg] = signature(program, 'quiet').args;
        expect(arg?.tag === 'plain' && arg.value.tag === 'fn' && arg.value.effects?.limits).toEqual(
            [{ names: [], vars: [] }],
        );
    });
    it('writes the same program the same way twice', () => {
        const source = 'fn apply(g) g()\nfn h() apply(fn () sleep(1))\nh()';
        expect(JSON.stringify(check(source))).toBe(JSON.stringify(check(source)));
    });
    it.each([
        'fn apply(g) g()\nfn h() apply(fn () sleep(1))\n{ h()\n apply(fn () 1) }',
        'fn later(g) { fn () g() }\nlater(fn () sleep(1))()',
        'fn a(n, g) { if !n == 0 then g() else b(n - 1, g) }\nfn b(n, g) a(n, g)\na(1, fn () sleep(1))',
        'fn f() { spawn(fn () sleep(1)) }\nf()',
        'fn f() { let s = sleep\n s(1) }\nf()',
        'type T := [A(() ={!Sleep}> ())]\nfn y(t) { match t { T.A(f) -> f() } }\ny(T.A(fn () sleep(1)))',
        'fn f() { try { sleep(1)\n throw Boom } catch {_ -> sleep(2)} }\nf()',
    ])('verifies %s', (source) => {
        expect(() => verifyTypedProgram(check(source))).not.toThrow();
    });
    it.each([
        '{ let c = ~noisy()\n peek(~c) }',
        '{ let c = ~noisy()\n end(~c) }',
        'end(~noisy())',
        '{ noisy() := 2\n () }',
        'fn defer(mut ~c) { fn () end(~c) }\n{ let mut g = defer(~noisy())\n g() }',
        'fn pass(mut ~c) ~c\n{ let c = ~pass(~noisy())\n () }',
        'fn held() ~{\n let c = ~noisy()\n c\n }\nend(~held())',
        'fn k(mut ~c, x) end(~c)\ntry k(~noisy(), boom()) catch {_ -> ()}',
        'fn f(b) ~{ match b { true -> noisy()\n false -> noisy() } }\nend(~f(true))',
    ])('verifies lens ends in %s', (source) => {
        expect(() => verifyTypedProgram(check(lenses + source, 'dual'))).not.toThrow();
    });
});

describe('the effect verifier', () => {
    /** `program` with the effects of one definition's own types taken away. */
    const silence = (program: TypedProgram, name: string, part: 'signature' | 'functions') => {
        const broken = structuredClone(program);
        const unit = broken.units.find((u) =>
            u.bindings.some((b) => b.definition === u.definition && b.name.endsWith(name)),
        )!;
        if (part === 'signature') delete (unit.signature.type as { effects?: unknown }).effects;
        else for (const f of unit.functions) delete f.type.effects;
        return broken;
    };
    const program = () => check('fn f() sleep(1)\nf()');
    it('refuses a body that performs more than its function lists', () => {
        expect(() => verifyTypedProgram(silence(program(), 'f', 'functions'))).toThrow('listed');
    });
    it('refuses a signature that says less than the body', () => {
        expect(() => verifyTypedProgram(silence(program(), 'f', 'signature'))).toThrow('effects');
    });
    it('puts a cleanup on whoever ends the lens', () => {
        const checked = check(`${lenses}fn f() { let c = ~noisy()\n () }\n1`, 'dual');
        // The producer's own arrow does not list what its cleanup does.
        expect(signature(checked, 'noisy').effects).toBeUndefined();
        expect(() => verifyTypedProgram(silence(checked, 'f', 'functions'))).toThrow('listed');
    });
    it('refuses a selected operation import that leaves out its effect', () => {
        const broken = structuredClone(program());
        const sleepDefinition = legacyTaskSelection().bindings.get('sleep')!.definition;
        const sleep = broken.imports.find((i) => i.definition === sleepDefinition)!;
        delete (sleep.type as { effects?: unknown }).effects;
        expect(() => verifyTypedProgram(broken)).toThrow('checked signature');
    });
});

describe('effects across modules', () => {
    const files = {
        '/app/Lib.lm': `type Lib := Int
impl Lib {
 quiet :: (() ={![]}> ()) => ()
 fn quiet(g) g()
 fn noisy() sleep(1)
 type Box := [Quiet(() ={![]}> ())]
}`,
    };
    it('carries sets and limits into the importer’s IR', () => {
        const program = check('import Lib\n{ Lib.noisy()\n Lib.quiet(fn () ()) }', 'pure', files);
        expect(() => verifyTypedProgram(program)).not.toThrow();
        expect(signature(program, 'noisy').effects?.names).toEqual([
            compatibilityEffectAliases.get('Sleep')!,
        ]);
        const [arg] = signature(program, 'quiet').args;
        expect(arg?.tag === 'plain' && arg.value.tag === 'fn' && arg.value.effects?.limits).toEqual(
            [{ names: [], vars: [] }],
        );
    });
    it('keeps the limit of an imported declared type', () => {
        expect(() => check('import Lib\nLib.Box.Quiet(fn () sleep(1))', 'pure', files)).toThrow(
            'Sleep',
        );
    });
});

describe('specialization', () => {
    const specialize = (source: string) => {
        const program = check(source);
        return specializeProgram(program, wasm32Emscripten('test'), [
            { unit: program.units.at(-1)!.id, arguments: [] },
        ]);
    };
    it('makes one instance for types that differ only in effects, and keeps none', () => {
        const result = specialize(
            'fn id(x) x\n{ let a = id(fn () sleep(1))\n let b = id(fn () ())\n a()\n b() }',
        );
        expect(result.instances.filter((i) => i.source.endsWith('40id'))).toHaveLength(1);
        expect(effectKeys(result.program)).toBe(0);
        expect(effectKeys(result.instances)).toBe(0);
    });
});
