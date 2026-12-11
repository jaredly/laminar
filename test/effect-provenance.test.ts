import { compatibilityEffectAliases } from '../src/compatibility-platform.ts';
import { describe, expect, it } from 'bun:test';
import { checkSourceWithItems, throwProvenancePaths } from './backend/checked-source.ts';
import { siteLabel } from '../web/throw-labels.ts';
import { inspectSource } from '../web/inspect.ts';

/** Each route of `effect` in `name`, as what the panel would say along it. */
function routes(source: string, name: string, effect: string, mode?: 'dual'): string[] {
    const { items, effectProvenance: graph } = checkSourceWithItems(source, {
        mode,
    });
    const id = items.find((item) => item.name === name)!.id!;
    const names = new Map(graph.definitions.map((d) => [d.id, d.name]));
    return throwProvenancePaths(graph, id, effect).map((path) =>
        [
            ...path.steps.map((s) => `${s.site.line}: ${siteLabel(s.owner, s.site, names)}`),
            `[${path.end.kind}]`,
        ].join(' | '),
    );
}

describe('abbreviated effects', () => {
    const item = (source: string, name: string) =>
        checkSourceWithItems(source).items.find((i) => i.name === name)!;
    const shown = (type: string, span?: [number, number]) => span && type.slice(...span);

    it('abbreviates errors and effects separately', () => {
        const f = item('fn f() { print("x")\n sleep(1)\n throw Boom }', 'f');
        expect(shown(f.type, f.throwsSpan)).toBe('[2 Exceptions]');
        expect(shown(f.type, f.effectsSpan)).toBe('[2 Effects]');
        expect(f.effects).toEqual(['Sleep', 'Stdout']);
    });

    it('keeps effect variables and leaves effect-free arrows alone', () => {
        const apply = item('fn apply(f) { print("a")\n f() }', 'apply');
        expect(apply.type).toContain('[1 Effect], !e}>');
        const pure = item('fn pure() { 1 }', 'pure');
        expect(pure.type).toContain('![]');
        expect(pure.effectsSpan).toBeUndefined();
    });
});

describe('effect provenance', () => {
    const operation = (line: number, at: string, name: string) =>
        `${line}: \`${at}\` calls imported \`${name}\` | [imported]`;

    it('follows calls to a platform operation, and stops at recursion', () => {
        const source = 'fn a() { print("x") }\nfn b() { a() }\nfn c() { c()\n b() }';
        expect(routes(source, 'b', 'Stdout')).toEqual([
            `2: \`b\` calls \`a\` | ${operation(1, 'a', 'print')}`,
        ]);
        expect(routes(source, 'c', 'Stdout')[0]).toBe('3: `c` calls `c` | [cycle]');
    });

    const calls = `fn loud() { sleep(1) }
fn apply(f) { f() }
fn named() { apply(loud) }
fn inline() { apply(fn () sleep(3)) }
fn local() { let g = fn () sleep(2)
 g() }
fn spawned() { spawn(loud) }
fn asks() { #log(1) }
fn pause(n) sleep(n)
fn gives() {
 inject log = pause
 asks()
 }
param :: (() ={!Sleep}> ()) => ()
fn param(f) { f() }
declared :: () ={!Network}> ()
fn declared() { () }`;
    it.each([
        [
            'named',
            'Sleep',
            `3: \`named\` passes \`loud\` to \`apply\` | ${operation(1, 'loud', 'sleep')}`,
        ],
        [
            'inline',
            'Sleep',
            `4: \`inline\` passes a closure to \`apply\` | ${operation(4, 'inline', 'sleep')}`,
        ],
        ['local', 'Sleep', `6: \`local\` calls a closure | ${operation(5, 'local', 'sleep')}`],
        [
            'spawned',
            'Sleep',
            `7: \`spawned\` passes \`loud\` to \`spawn\` | ${operation(1, 'loud', 'sleep')}`,
        ],
        ['spawned', 'Spawn', operation(7, 'spawned', 'spawn')],
        [
            'gives',
            'Sleep',
            `12: \`gives\` calls \`asks\` with \`pause\` injected as \`log\` | ${operation(
                9,
                'pause',
                'sleep',
            )}`,
        ],
        ['declared', 'Network', '[declared]'],
    ])('explains %s performing %s', (name, effect, route) => {
        expect(routes(calls, name, effect)).toEqual([route]);
    });

    it('ends at a parameter that is only limited', () => {
        expect(routes(calls, 'param', 'Sleep')).toEqual(['15: `param` calls `f` | [unknown]']);
    });

    it('routes `spawn` through the selected operation in dual mode', () => {
        expect(routes(calls, 'spawned', 'Spawn', 'dual')).toEqual([
            operation(7, 'spawned', 'spawn'),
        ]);
        expect(routes(calls, 'spawned', 'Sleep', 'dual')).toEqual([
            `7: \`spawned\` passes \`loud\` to \`spawn\` | ${operation(1, 'loud', 'sleep')}`,
        ]);
    });

    it('says where two function types were made one', () => {
        const source = `fn loud() { sleep(1) }
fn pick(b) {
 let q = fn () ()
 let f = if b { q } else { loud }
 q() }`;
        expect(routes(source, 'pick', 'Sleep', 'dual')).toContain(
            '4: `pick` makes two function types one here | [merge]',
        );
    });

    const lenses = `fn noisy() ~{
 lens v <- 1
 sleep(2)
}
fn use() { let x = ~noisy()
 () }
take :: (mut ~Int) => ()
fn take(mut ~c) ()
fn give() take(~noisy())
fn outer(mut ~c) ~{
 lens v <- dup(~c)
 c := v
 heapsize()
}
fn nested() { let x = ~outer(~noisy())
 () }`;
    const cleanup = `3: \`cleanup of noisy\` calls imported \`sleep\` | [imported]`;
    it.each([
        ['use', 'Sleep', `5: \`use\` ends the lens from \`noisy\` | ${cleanup}`],
        ['give', 'Sleep', `9: \`give\` hands a call the lens from \`noisy\` | ${cleanup}`],
        ['nested', 'Sleep', `15: \`nested\` ends the lens from \`noisy\` | ${cleanup}`],
        [
            'nested',
            'Heap',
            '15: `nested` ends the lens from `outer` | 13: `cleanup of outer` calls imported `heapsize` | [imported]',
        ],
    ])('follows the lens %s ends to the cleanup performing %s', (name, effect, route) => {
        expect(routes(lenses, name, effect, 'dual')).toEqual([route]);
    });

    it('ends at a lens parameter', () => {
        const source = `quiet :: (mut ~Int!Sleep) => ()
fn quiet(mut ~c) ()`;
        expect(routes(source, 'quiet', 'Sleep', 'dual')).toEqual([
            '2: `quiet` ends the lens parameter `c` | [parameter]',
        ]);
    });
});

it('follows a recursion group, and puts effects in the inspection', () => {
    // `heapsize` is the remaining ambient effectful operation, so the public inspector (which
    // has no test wrapper) can check this without a platform.
    const source = `fn a(n) { if !n == 0 then heapsize() else b(n - 1) }
fn b(n) { a(n) }
b(1)`;
    expect(routes(source, 'b', 'Heap').sort()).toEqual([
        '2: `b` calls `a` | 1: `a` calls `b` | [cycle]',
        '2: `b` calls `a` | 1: `a` calls imported `heapsize` | [imported]',
    ]);
    const inspected = inspectSource(source, 'ts');
    expect(inspected.items.find((i) => i.name === 'a')!.effects).toEqual(['Heap']);
    expect(structuredClone(inspected.effectProvenance).definitions.length).toBe(2);
});

it('retains canonical effect identity independently of the inspection spelling', () => {
    const { items, effectProvenance } = checkSourceWithItems('fn pause() sleep(1)');
    const definition = effectProvenance.definitions.find((d) => d.name === 'pause')!;
    const effect = definition.cases[0]!;
    expect(effect.name).toBe('Sleep');
    expect(effect.identity).toBe(compatibilityEffectAliases.get('Sleep'));
    expect(throwProvenancePaths(effectProvenance, items[0]!.id!, effect.identity!)).toEqual(
        throwProvenancePaths(effectProvenance, items[0]!.id!, effect.name).map((p) => ({
            ...p,
            case: effect.identity!,
        })),
    );
});
