// What a checker knows of its types is extended as they are declared, and must always be what
// solving for all of them at once finds (docs/plans/shared-published-schemes-plan.md, Phase 5).
import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { readLines } from '../parser-generator/lexer.ts';
import { checkedExamples } from '../scripts/checked-examples.ts';
import type { FlatItem, Linear, TypeDecl } from '../src/frontend/ast.ts';
import { Checker, type CheckedInterface } from '../src/frontend/check.ts';
import { comparableUnions, type Nominal } from '../src/frontend/constraints.ts';
import type { TypeDefinition } from '../src/frontend/infer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import type { Scheme } from '../src/frontend/types.ts';
import { ItemCache } from '../src/item-cache.ts';
import { analyzeProgram, MemoryModuleHost } from './module-check.ts';

type Tables = { types: Map<string, TypeDefinition>; constructors: Map<string, Scheme> };

/** The facts about every type `checker` has in scope, solved for together. */
function fromScratch(checker: Checker): Map<string, Nominal> {
    const { types, constructors } = checker as unknown as Tables;
    return comparableUnions(
        [...constructors].map(([key, scheme]) => ({
            definition: `constructor/${key}`,
            type: scheme.body,
        })),
        new Map(
            [...types].flatMap(([name, definition]) => {
                if (definition.kind !== 'abstract') return [];
                const { impossible, required, equalityImpossible, equalityRequired } =
                    definition.capabilities;
                const facts: Nominal = {
                    impossible,
                    required: new Set(required),
                    equalityImpossible: equalityImpossible ?? true,
                    equalityRequired: equalityRequired && new Set(equalityRequired),
                };
                return [[name, facts] as const];
            }),
        ),
        [...types].flatMap(([name, definition]) =>
            definition.kind === 'alias' ? [] : [{ name, ...definition }],
        ),
    );
}
/** Facts in an order of their own, apart from that of the parameters, which bounds are listed in. */
const listed = (facts: ReadonlyMap<string, Nominal>) =>
    [...facts]
        .map(([name, f]) =>
            JSON.stringify([
                name,
                f.impossible,
                [...f.required],
                f.equalityImpossible,
                [...(f.equalityRequired ?? [])],
            ]),
        )
        .sort();
const agrees = (checker: Checker) =>
    expect(listed(checker.capabilities.entries())).toEqual(listed(fromScratch(checker)));

const item = (source: string): FlatItem => {
    const parsed = grammar.parse<FlatItem>('FileItem', readLines(source).nodes[0]!);
    if (parsed.type === 'failure') throw Error(`Syntax: ${source}`);
    return parsed.value;
};
/** Declare types together. One that ends in `derive eq` has it, as its `impl` would say. */
const declare = (checker: Checker, ...sources: string[]) =>
    checker.addTypes(
        sources.map((source) => {
            const [written, derived] = source.split(' derive ');
            const node = item(written!) as TypeDecl & { type: 'nominal' };
            return derived === undefined ? node : { ...node, deriveEq: { loc: 0 } };
        }),
    );
/** Whether two values of `type` can be compared, as checking a body that does so finds. */
const comparable = (checker: Checker, type: string): boolean => {
    const fn = item('fn same(a, b) { a == b }') as Linear & { type: 'fn' };
    const signature = item(`same :: (${type}, ${type}) => Bool`);
    if (signature.type !== 'decl') throw Error('Expected a signature');
    try {
        checker.fork('unit/asked').check(fn, signature);
        return true;
    } catch (error) {
        expect((error as { code?: string }).code).toBe('not-comparable');
        return false;
    }
};
const hiding = (...types: string[]) => ({ values: new Set<string>(), types: new Set(types) });

describe('over every example', () => {
    /** How often each step was compared, and how often with imported and with abstract types. */
    const seen = { addTypes: 0, restore: 0, fork: 0, checkGroup: 0, imported: 0, abstract: 0 };
    const spies: { mockRestore(): void }[] = [];
    beforeAll(() => {
        const compare = (checker: Checker) => {
            const { types } = checker as unknown as Tables;
            if ([...types.keys()].some((name) => name.startsWith('@'))) seen.imported++;
            if ([...types.values()].some((type) => type.kind === 'abstract')) seen.abstract++;
            agrees(checker);
        };
        for (const step of ['addTypes', 'restore', 'fork', 'checkGroup'] as const) {
            const original = Checker.prototype[step] as (...args: unknown[]) => unknown;
            spies.push(
                spyOn(Checker.prototype, step).mockImplementation(function (
                    this: Checker,
                    ...args: unknown[]
                ) {
                    const result = original.apply(this, args);
                    seen[step]++;
                    compare(result instanceof Checker ? result : this);
                    return result;
                } as never),
            );
        }
    });
    afterAll(() => spies.forEach((spy) => spy.mockRestore()));

    it('extends to what solving for every type at once finds, cold and restored', () => {
        const cache = new ItemCache();
        for (const _ of ['cold', 'restored'])
            expect([...checkedExamples(cache)].filter((e) => e.checked).length).toBeGreaterThan(50);
        for (const [step, count] of Object.entries(seen))
            expect([step, count > 20]).toEqual([step, true]);
    }, 120_000);
});

describe('declaring types one group at a time', () => {
    it('agrees for groups, parameters, functions, opaque, linear and uninhabited types', () => {
        const checker = new Checker();
        const groups = [
            ['type Never := []'],
            ['type Holds(a) := {never: Never, a: a}'],
            ['type Phantom(a, b) := [Only(b)]'],
            ['type Fn(a) := (a) ={![]}> a'],
            [
                'type Even(a, b) := [End, Next(a, Odd(a, b))]',
                'type Odd(a, b) := [More(b, Even(a, b))]',
            ],
            [
                'type Bad(a) := [Stop(a), Go(Worse(a))]',
                'type Worse(a) := [Call(Fn(a)), Back(Bad(a))]',
            ],
            ['type opaque Hidden := {n: Int}'],
            ['type opaque Shown(a) := {a: a} derive eq'],
            ['type linear Token := Int'],
            ['type linear Kept(a) := {token: Token, a: a}'],
            ['type Uses(a) := [One(Shown(a)), Two(Even(a, Int)), Three(Phantom(Fn(Int), a))]'],
            ['type Private := [Of(Hidden)]'],
            ['type Listed(a) := [All(List(Option(a)))]'],
        ];
        for (const group of groups) {
            const before = new Map(checker.capabilities.entries());
            declare(checker, ...group);
            agrees(checker);
            // What was known is kept as it was, not solved for again.
            for (const [name, facts] of before) expect(checker.capabilities.get(name)).toBe(facts);
        }
        const facts = (name: string) => {
            const f = checker.capabilities.get(name)!;
            return [f.impossible, f.equalityImpossible, [...f.equalityRequired!].sort()];
        };
        expect(facts('Never')).toEqual([false, false, []]);
        expect(facts('Holds')).toEqual([false, false, [0]]);
        expect(facts('Phantom')).toEqual([false, false, [1]]);
        expect(facts('Even')).toEqual([false, false, [0, 1]]);
        expect(facts('Odd')).toEqual([false, false, [0, 1]]);
        expect(facts('Bad').slice(0, 2)).toEqual([true, true]);
        expect(facts('Hidden').slice(0, 2)).toEqual([false, true]);
        expect(facts('Shown')).toEqual([false, false, [0]]);
        expect(facts('Private').slice(0, 2)).toEqual([false, true]);
        expect(facts('Kept')).toEqual([false, false, [0]]);
        expect(facts('Uses')).toEqual([false, false, [0]]);
        expect(facts('Listed')).toEqual([false, false, [0]]);
    });

    it('leaves what is known as it was when a declaration is refused', () => {
        const checker = new Checker();
        declare(checker, 'type A := [One(Int)]');
        const before = checker.capabilities;
        expect(() => declare(checker, 'type B := [Two((Int) ={![]}> Int)] derive eq')).toThrow(
            'derive eq',
        );
        expect(checker.capabilities).toBe(before);
    });
});

describe('types that are hidden or not there', () => {
    const source = () => {
        const checker = new Checker();
        declare(checker, 'type T := [A(Int)]');
        declare(checker, 'type U := {t: T}');
        declare(checker, 'type V := {u: U}');
        return checker;
    };

    it('shares what is known with a fork, and works it out again if one hides a type', () => {
        const checker = source();
        expect(checker.fork('unit/fork').capabilities).toBe(checker.capabilities);
        const fork = checker.fork('unit/hidden', hiding('T'));
        agrees(fork);
        expect(fork.capabilities.get('T')).toBeUndefined();
        expect(comparable(fork, 'V')).toBe(false);
        const nested = fork.fork('unit/hidden/nested');
        agrees(nested);
        expect(comparable(nested, 'V')).toBe(false);
        // The fork changed nothing for the checker it came from.
        expect(comparable(checker, 'V')).toBe(true);
        agrees(checker);
    });

    it('counts a type declared again in a fork, in what already held the hidden one', () => {
        const same = source().fork('unit/hidden', hiding('T')).fork('unit/hidden/nested');
        declare(same, 'type T := [B(Bool)]');
        agrees(same);
        expect(comparable(same, 'V')).toBe(true);
        const other = source().fork('unit/hidden', hiding('T'));
        declare(other, 'type T := [B((Int) ={![]}> Int)]');
        agrees(other);
        expect(comparable(other, 'V')).toBe(false);
    });

    it('solves for a cycle that goes back through a hidden type', () => {
        const fork = source().fork('unit/hidden', hiding('T'));
        declare(fork, 'type T := [Leaf, Node(V)] derive eq');
        agrees(fork);
        expect(comparable(fork, 'U')).toBe(true);
    });
});

describe('imported types', () => {
    /** The interface of a unit that declares `groups`, without the types and cases of `without`. */
    const interfaceOf = (groups: string[][], without: string[] = []): CheckedInterface => {
        const source = new Checker(undefined, 'source');
        for (const group of groups) declare(source, ...group);
        const { values, types, constructors } = source.checkedInterface;
        return {
            values,
            types: new Map([...types].filter(([name]) => !without.includes(name))),
            constructors: new Map(
                [...constructors].filter(([key]) => !without.includes(key.split('/')[0]!)),
            ),
        };
    };
    const inner = 'type Inner(a) := [In(a)]',
        outer = 'type Outer(a) := {inner: Inner(a)}';

    it('does not depend on the order of the interfaces, even if one comes late', () => {
        const [first, second] = [
            interfaceOf([[inner]]),
            interfaceOf([[inner], [outer]], ['Inner']),
        ];
        for (const [a, b] of [
            [first, second],
            [second, first],
        ] as const) {
            const checker = new Checker();
            checker.importInterface(a);
            checker.importInterface(b);
            agrees(checker);
            expect(comparable(checker, 'Outer(Int)')).toBe(true);
            const late = new Checker();
            late.importInterface(a);
            agrees(late);
            late.importInterface(b);
            agrees(late);
            expect(comparable(late, 'Outer(Int)')).toBe(true);
        }
    });

    it('solves for a cycle that goes back through an imported interface', () => {
        const cycle = [
            ['type Here(a) := [Stop(a), On(There(a))]', 'type There(a) := [Back(Here(a))]'],
        ];
        for (const [here, code] of [
            ['type Here(a) := [Stop(a), On(There(a))] derive eq', undefined],
            ['type Here(a) := [Stop((a) ={![]}> a), On(There(a))] derive eq', 'impossible-derive'],
        ] as const) {
            const checker = new Checker();
            checker.importInterface(interfaceOf(cycle, ['Here']));
            // Nothing here says what `Here` is, so nothing that holds one can be compared.
            agrees(checker);
            expect(checker.capabilities.get('There')!.equalityImpossible).toBe(true);
            let found: string | undefined;
            try {
                declare(checker, here);
            } catch (error) {
                found = (error as { code?: string }).code;
            }
            expect(found).toBe(code);
            agrees(checker);
            if (!code) expect(comparable(checker, 'There(Int)')).toBe(true);
        }
    });

    it('takes the newer of two definitions of a type', () => {
        const checker = new Checker();
        checker.importInterface(interfaceOf([[inner], [outer]]));
        agrees(checker);
        checker.importInterface(interfaceOf([['type Inner(a) := [In((a) ={![]}> a)]']]));
        agrees(checker);
        expect(comparable(checker, 'Outer(Int)')).toBe(false);
    });

    it('restores a group to what checking it found', () => {
        const checker = new Checker(),
            restored = new Checker();
        for (const group of [
            [inner],
            [outer],
            ['type Even(a) := [End, Next(a, Odd(a))]', 'type Odd(a) := [More(Even(a))]'],
        ])
            expect(restored.restore(declare(checker, ...group))).toBe(true);
        agrees(restored);
        expect(listed(restored.capabilities.entries())).toEqual(
            listed(checker.capabilities.entries()),
        );
    });
});

it('knows the opaque and private types of other modules by what they state', () => {
    const files = {
        'Box.lm': `type opaque Box(a) := {a: a}
impl Box {
    derive eq
    fn make(a) { Box.{a: a} }
}
`,
        'Shut.lm': `type opaque Shut := {n: Int}
impl Shut {
    fn make(n) { Shut.{n: n} }
}
`,
        'Crate.lm': `import Box
type Crate := {box: Box(Int), more: [More(Crate), Empty]}
impl Crate {
    fn make(n) { Crate.{box: Box.make(n), more: Empty} }
}
`,
        'Sealed.lm': `import Shut
type Sealed := {shut: Shut}
impl Sealed {
    fn make(n) { Sealed.{shut: Shut.make(n)} }
}
`,
    };
    const codes = (body: string) => {
        try {
            return analyzeProgram(
                {
                    id: 'main.lm',
                    path: 'main.lm',
                    text: `import Crate
import Sealed
fn main() { ${body} }
`,
                },
                { host: new MemoryModuleHost(files) },
            ).diagnostics.map((d) => d.code);
        } catch (error) {
            return (error as { diagnostics: { code: string }[] }).diagnostics.map((d) => d.code);
        }
    };
    expect(codes('Crate.make(1) == Crate.make(2)')).toEqual([]);
    expect(codes('Sealed.make(1) == Sealed.make(2)')).toEqual(['not-comparable']);
});

it('imports a constructor into the typed IR once for each way its type is declared', () => {
    const checker = new Checker(undefined, 'owner');
    declare(checker, 'type opaque Shut := {n: Int}');
    declare(checker, 'type linear Token := Int');
    const constructors = (of: Checker) =>
        new Map(of.imports.map((entry) => [entry.definition, entry] as const));
    const owned = constructors(checker);
    expect(owned.get('constructor/Shut/Shut')).toMatchObject({ opaqueResult: true });
    expect(owned.get('constructor/Token/Token')).toMatchObject({ linearResult: true });
    for (const again of [checker, checker.fork('owner/fork')])
        for (const key of ['constructor/Shut/Shut', 'constructor/Token/Token'])
            expect(constructors(again).get(key)).toBe(owned.get(key)!);
    // One constructor beside a definition that says something else is another import.
    const { types, constructors: schemes } = checker.checkedInterface;
    const { linear, ...plain } = types.get('Token') as TypeDefinition & { linear?: boolean };
    const other = new Checker(undefined, 'other');
    other.importInterface({
        values: new Map(),
        types: new Map([['Token', plain as TypeDefinition]]),
        constructors: schemes,
    });
    expect(linear).toBe(true);
    expect(constructors(other).get('constructor/Token/Token')!.linearResult).toBeUndefined();
    expect(constructors(checker).get('constructor/Token/Token')!.linearResult).toBe(true);
});
