import { expect, it } from 'bun:test';
import { checkSource } from './backend/checked-source.ts';
import { rootDefinition } from './root-identity.ts';
import {
    executeTypedProgram,
    startTypedProgram,
    type Execution,
    type LiveTracker,
    type ReferenceValue,
} from '../src/eval-typed.ts';
import type { TypedProgram } from '../src/typed-ir/typed-ir.ts';
import { DefinitionTable } from '../src/runtime/definition-table.ts';
import {
    collectTypeFingerprints,
    programDefinitionFingerprints,
    readableSignature,
    schemeFingerprint,
    typeFingerprint,
    unitSchemeFingerprint,
} from '../src/runtime/fingerprint.ts';

/** The one definition unit's identity and scheme fingerprint. */
function definition(program: TypedProgram): { id: string; fingerprint: string } {
    const unit = program.units.find((u) => u.definition)!;
    return { id: unit.definition!, fingerprint: unitSchemeFingerprint(unit) };
}

/** Run a generator, counting the hot safe points it asks the host for. */
function drain(execution: Execution): { value: ReferenceValue; polls: number } {
    let step = execution.next();
    let polls = 0;
    while (!step.done) {
        if (step.value.op !== 'poll') throw new Error(`Unexpected request ${step.value.op}`);
        polls++;
        step = execution.next(undefined);
    }
    return { value: step.value, polls };
}

function load(program: TypedProgram, table: DefinitionTable, live?: LiveTracker) {
    return drain(startTypedProgram(program, { link: { table, definitionsOnly: true, live } }));
}

function evaluate(program: TypedProgram, table: DefinitionTable, live?: LiveTracker) {
    return drain(
        startTypedProgram(program, {
            link: { table, definitions: new Set(), live },
        }),
    );
}

const DOUBLE = 'fn double(n) { n * 2 }';
const DOUBLE_CALL = 'fn double(n) { n * 2 }\ndouble(21)';

it('fingerprints a scheme structurally, alpha-normalised by quantified position', () => {
    const type = { tag: 'con' as const, name: 'Int', args: [] };
    const scheme = {
        tag: 'fn' as const,
        args: [
            { tag: 'plain' as const, value: { tag: 'variable' as const, id: 'x', rigid: false } },
        ],
        result: {
            tag: 'plain' as const,
            value: { tag: 'variable' as const, id: 'x', rigid: false },
        },
    };
    const renamed = {
        tag: 'fn' as const,
        args: [
            { tag: 'plain' as const, value: { tag: 'variable' as const, id: 'y', rigid: false } },
        ],
        result: {
            tag: 'plain' as const,
            value: { tag: 'variable' as const, id: 'y', rigid: false },
        },
    };
    expect(schemeFingerprint({ quantified: ['x'], type: scheme })).toBe(
        schemeFingerprint({ quantified: ['y'], type: renamed }),
    );
    expect(schemeFingerprint({ quantified: [], type: type })).not.toBe(
        schemeFingerprint({ quantified: [], type: { tag: 'con', name: 'Float', args: [] } }),
    );
    expect(readableSignature({ quantified: ['x'], type: scheme })).toBe('(a) -> a');
});

it('reports the type universe of a unit without origins', () => {
    const unit = checkSource(DOUBLE).units.find((u) => u.definition)!;
    const first = collectTypeFingerprints(unit);
    expect(first).toContain(typeFingerprint(unit.signature.type));
    const copy = collectTypeFingerprints(unit);
    expect([...copy].sort()).toEqual([...first].sort());
});

it('layers a child table above a parent', () => {
    const parent = new DefinitionTable();
    parent.register('unit/definition/f', 'old', 1);
    const child = parent.overlay();
    expect(child.resolve('unit/definition/f', 'old')?.value).toBe(1);
    child.register('unit/definition/f', 'new', 2);
    expect(child.resolve('unit/definition/f', 'new')?.value).toBe(2);
    expect(child.entries()).toHaveLength(1);
    expect(parent.entries()).toHaveLength(1);
});

it('shares an entry for an unchanged signature and retains a changed one', () => {
    const table = new DefinitionTable();
    const v1 = checkSource(`${DOUBLE}\n0`);
    const { id, fingerprint } = definition(v1);
    load(v1, table);
    expect(table.entries()).toEqual([{ definition: id, fingerprint, value: expect.anything() }]);

    // The same signature replaces the entry, so old call sites run the new body.
    const v2 = checkSource('fn double(n) { n * 2 + 1 }\n0');
    expect(definition(v2).fingerprint).toBe(fingerprint);
    load(v2, table);
    expect(table.entries()).toHaveLength(1);
    expect(evaluate(checkSource(DOUBLE_CALL), table).value).toBe(43);

    // A changed signature adds an entry rather than replacing the old one.
    const v3 = checkSource('fn double(n) { n * 2.0 + 100.0 }\n0.0');
    const changed = definition(v3);
    expect(changed.id).toBe(id);
    expect(changed.fingerprint).not.toBe(fingerprint);
    load(v3, table);
    expect(table.entries()).toHaveLength(2);
    expect(table.resolve(id, fingerprint)).toBeDefined();
    expect(table.resolve(id, changed.fingerprint)).toBeDefined();
    expect(
        evaluate(checkSource('fn double(n) { n * 2.0 + 100.0 }\ndouble(21.0)'), table).value,
    ).toBe(142);
    // Code compiled against the old signature still resolves the old entry.
    expect(evaluate(checkSource(DOUBLE_CALL), table).value).toBe(43);
});

it('runs an expression against definitions loaded by an earlier program', () => {
    const table = new DefinitionTable();
    load(checkSource(DOUBLE), table);
    expect(evaluate(checkSource(DOUBLE_CALL), table).value).toBe(42);
    // Without the earlier load, the same program has nothing to resolve.
    expect(() => evaluate(checkSource(DOUBLE_CALL), new DefinitionTable())).toThrow(
        'Unavailable definition',
    );
});

it('keeps old code resolving the entry it was compiled against', () => {
    const table = new DefinitionTable();
    const v1 = checkSource('fn f(n) { n + 1 }');
    const old = definition(v1);
    load(v1, table);
    const oldEntry = table.resolve(old.id, old.fingerprint)!;

    const v2 = checkSource('fn f(n) { n + 100.0 }');
    const changed = definition(v2);
    load(v2, table);
    expect(changed.fingerprint).not.toBe(old.fingerprint);
    expect(table.resolve(old.id, old.fingerprint)).toBe(oldEntry);

    expect(evaluate(checkSource('fn f(n) { n + 1 }\nf(41)'), table).value).toBe(42);
    expect(evaluate(checkSource('fn f(n) { n + 100.0 }\nf(41.0)'), table).value).toBe(141);
});

it('yields poll requests without counting them as language steps', () => {
    const program = checkSource('1' + ' + 1'.repeat(50));
    let instructions = 0;
    expect(executeTypedProgram(program, { onStep: () => instructions++ })).toBe(51);
    expect(instructions).toBeGreaterThan(10);

    const polled = drain(startTypedProgram(program, { pollEvery: 2 }));
    expect(polled.value).toBe(51);
    expect(polled.polls).toBe(Math.floor(instructions / 2));

    // Polls are not language steps: the same budget succeeds either way.
    expect(executeTypedProgram(program, { pollEvery: 2, maxSteps: instructions })).toBe(51);
    expect(() =>
        executeTypedProgram(program, { pollEvery: 2, maxSteps: instructions - 1 }),
    ).toThrow('step limit');
});

it('reports live frames, closures and produced types', () => {
    const table = new DefinitionTable();
    const events: string[] = [];
    const live: LiveTracker = {
        enter: (d) => events.push(`enter ${d}`),
        leave: (d) => events.push(`leave ${d}`),
        closure: (d) => events.push(`closure ${d}`),
        type: (scope) => events.push(`type ${scope}`),
    };
    load(checkSource(DOUBLE), table, live);
    expect(events).toContain(`closure ${rootDefinition('double')}`);

    events.length = 0;
    expect(evaluate(checkSource(DOUBLE_CALL), table, live).value).toBe(42);
    const enters = events.filter((e) => e.startsWith('enter '));
    const leaves = events.filter((e) => e.startsWith('leave '));
    expect(enters).toEqual([`enter ${rootDefinition('double')}`]);
    // Balanced, in the order the frames were left.
    expect(leaves.map((e) => e.slice('leave '.length))).toEqual(
        enters.map((e) => e.slice('enter '.length)),
    );
    expect(events).toContain(`type ${rootDefinition('double')}`);
});

it('records each generation so an earlier unit keeps its own fingerprints', () => {
    const table = new DefinitionTable();
    const generations = new WeakMap<TypedProgram['units'][number], ReadonlyMap<string, string>>();
    const v1 = checkSource('fn f(n) { n + 1 }');
    const v2 = checkSource('fn f(n) { n + 100.0 }');
    const oldFingerprint = unitSchemeFingerprint(v1.units.find((u) => u.definition)!);
    const newFingerprint = unitSchemeFingerprint(v2.units.find((u) => u.definition)!);
    expect(oldFingerprint).not.toBe(newFingerprint);

    for (const program of [v1, v2])
        drain(
            startTypedProgram(program, {
                link: { table, definitionsOnly: true, unitFingerprints: generations },
            }),
        );
    // The evaluator freezes a clone of each program; the values it registers carry those units,
    // and a frame or closure compiled in the first generation still resolves its own signature.
    const oldUnit = (
        table.resolve(rootDefinition('f'), oldFingerprint)!.value as {
            unit: TypedProgram['units'][number];
        }
    ).unit;
    const newUnit = (
        table.resolve(rootDefinition('f'), newFingerprint)!.value as {
            unit: TypedProgram['units'][number];
        }
    ).unit;
    expect(generations.get(oldUnit)?.get(rootDefinition('f'))).toBe(oldFingerprint);
    expect(generations.get(newUnit)?.get(rootDefinition('f'))).toBe(newFingerprint);
});

it('tells a live tracker which generation an old frame runs', () => {
    const table = new DefinitionTable();
    const generations = new WeakMap<TypedProgram['units'][number], ReadonlyMap<string, string>>();
    const v1 = checkSource('fn f(n) { n + 1 }');
    const v2 = checkSource('fn f(n) { n + 100.0 }');
    const oldFingerprint = unitSchemeFingerprint(v1.units.find((u) => u.definition)!);
    const newFingerprint = unitSchemeFingerprint(v2.units.find((u) => u.definition)!);
    for (const program of [v1, v2])
        drain(
            startTypedProgram(program, {
                link: { table, definitionsOnly: true, unitFingerprints: generations },
            }),
        );

    const seen: {
        unit?: TypedProgram['units'][number];
        generation?: ReadonlyMap<string, string>;
    }[] = [];
    // v1's expression calls the v1 entry registered above, even though v2 is the live program.
    drain(
        startTypedProgram(checkSource('fn f(n) { n + 1 }\nf(1)'), {
            link: {
                table,
                definitions: new Set(),
                unitFingerprints: generations,
                live: {
                    enter: (_definition, unit, generation) => seen.push({ unit, generation }),
                    leave: () => {},
                    closure: () => {},
                    type: () => {},
                },
            },
        }),
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]!.generation?.get(rootDefinition('f'))).toBe(oldFingerprint);
    expect(seen[0]!.generation?.get(rootDefinition('f'))).not.toBe(newFingerprint);
});

it('registers only the definitions a link selects', () => {
    const table = new DefinitionTable();
    const program = checkSource('fn f(n) { n + 1 }\nfn g(n) { n + 2 }\n0');
    load(program, table);
    expect([...programDefinitionFingerprints(program).keys()]).toEqual([
        rootDefinition('f'),
        rootDefinition('g'),
    ]);
    expect(table.entries()).toHaveLength(2);

    const narrow = new DefinitionTable();
    const only = checkSource('fn f(n) { n * 3 }\n0');
    drain(
        startTypedProgram(only, {
            link: {
                table: narrow,
                definitionsOnly: true,
                definitions: new Set([rootDefinition('f')]),
            },
        }),
    );
    expect(narrow.entries().map((e) => e.definition)).toEqual([rootDefinition('f')]);
});
