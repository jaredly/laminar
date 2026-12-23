import { describe, expect, test } from 'bun:test';
import type {
    ConcreteField,
    ConcreteLayout,
    ConcreteProgram,
} from '../src/concrete-ir/concrete-ir.ts';
import {
    endpoint,
    flush,
    sumParts,
    variantPointers,
    type LensDialect,
} from '../src/backend/lens-storage.ts';
import { focusWriter, homeTracker, homogeneous, sameStorage } from '../src/backend/lens-focus.ts';
import { Storage, type Cell, type Data } from '../src/backend/storage.ts';
import { forgetGone, irrefutable, joinData, lensMapPair } from '../src/backend/lens-joins.ts';
import {
    forwardable,
    quiet,
    type ForwardDeps,
    type ForwardDialect,
    type Lens,
} from '../src/backend/lens-forward.ts';
import {
    blockCleanup,
    borrowLoan,
    countStatements,
    finishedLens,
    giveLens,
    indexOutputs,
    markReturned,
    movesArgument,
} from '../src/backend/lowering-frame.ts';
import { BackendDiagnostic } from '../src/backend/target.ts';
import type { Statement } from '../src/backend/imperative/statements.ts';
import type { ConcreteBlock } from '../src/concrete-ir/concrete-ir.ts';
import type { SemanticFlow } from '../src/frontend/elaborated.ts';
import type { IRPattern, SlotRef } from '../src/typed-ir/typed-ir.ts';

const layoutOf = (id: string, fields: ConcreteField[], kind: ConcreteLayout['kind'] = 'record') =>
    ({ id, key: id, kind, fields }) as ConcreteLayout;

// A constructor lens: a tag, then pointers for v0 and for the two fields of v1. The v1 pointers
// are listed out of index order, so sorting is what puts them in order.
const scattered = layoutOf('Lens', [
    { name: 'tag', kind: 'tag', layout: 'Tag' },
    { name: 'v0', kind: 'pointer', layout: 'P0' },
    { name: 'v1_1', kind: 'pointer', layout: 'P1b' },
    { name: 'v1_0', kind: 'pointer', layout: 'P1a' },
]);
const layouts = new Map<string, ConcreteLayout>([
    ['Lens', scattered],
    ['Plain', layoutOf('Plain', [{ name: 'item0', kind: 'value', layout: 'Int' }])],
    ['Ref', layoutOf('Ref', [{ name: 'read', kind: 'pointer', layout: 'Target' }])],
    ['Int', layoutOf('Int', [])],
    [
        'Pair',
        layoutOf('Pair', [
            { name: 'item0', kind: 'value', layout: 'Ref' },
            { name: 'item1', kind: 'value', layout: 'Int' },
        ]),
    ],
]);
const lookup = (id: string): ConcreteLayout => {
    const l = layouts.get(id);
    if (!l) throw new Error(`no layout ${id}`);
    return l;
};
const program = { abis: [], layouts: [] } as unknown as ConcreteProgram;
const fail = (message: string): never => {
    throw new Error(message);
};

describe('shared lens storage', () => {
    test('sumParts reads the tag and the variant pointers', () => {
        expect(sumParts(lookup, 'Lens')).toEqual({
            union: 'Tag',
            pointers: [
                { name: 'v0', variant: 0, index: 0, layout: 'P0' },
                { name: 'v1_1', variant: 1, index: 1, layout: 'P1b' },
                { name: 'v1_0', variant: 1, index: 0, layout: 'P1a' },
            ],
        });
    });

    test('sumParts is undefined without a tag', () => {
        expect(sumParts(lookup, 'Plain')).toBeUndefined();
    });

    test('variantPointers selects one variant, sorted by index', () => {
        const parts = sumParts(lookup, 'Lens')!;
        expect(variantPointers(parts, 0).map((p) => p.name)).toEqual(['v0']);
        expect(variantPointers(parts, 1).map((p) => p.name)).toEqual(['v1_0', 'v1_1']);
        expect(variantPointers(parts, 2)).toEqual([]);
    });

    test('endpoint of a scattered lens is its union, and of a read pointer its target', () => {
        expect(endpoint(lookup, program, fail, 'Lens', 'read')).toBe('Tag');
        expect(endpoint(lookup, program, fail, 'Ref', 'read')).toBe('Target');
    });

    test('flush stores each pointer a lens reaches, and skips one that is its own address', () => {
        type Leaf = { expression: string; layout: string; address?: string };
        const dialect: LensDialect = {
            dot: (base, name) => `${base}.${name}`,
            store: (pointer, value) => `${pointer} = ${value};`,
        };
        const storage = { parts: (d: Data<Leaf>) => d as Data<Leaf>[] };
        const read = (d: Data<Leaf>) => `read(${(d as Leaf).expression})`;
        const pair = (ref: Leaf): Data<Leaf>[] => [ref, { expression: 'n', layout: 'Int' }];

        const body: string[] = [];
        flush(
            dialect,
            lookup,
            storage,
            read,
            'lens',
            'Pair',
            pair({ expression: 'x', layout: 'Target' }),
            body,
        );
        expect(body).toEqual(['lens.item0.read = read(x);']);

        const own: string[] = [];
        flush(
            dialect,
            lookup,
            storage,
            read,
            'lens',
            'Pair',
            pair({ expression: 'x', layout: 'Target', address: 'lens.item0.read' }),
            own,
        );
        expect(own).toEqual([]);
    });

    test('homogeneous: read pointers qualify, a replacement endpoint never does', () => {
        const withReplacement = new Map(layouts);
        withReplacement.set(
            'Writable',
            layoutOf('Writable', [
                { name: 'read', kind: 'pointer', layout: 'Target' },
                { name: 'replacement', kind: 'pointer', layout: 'Target' },
            ]),
        );
        const lookupWritable = (id: string) => withReplacement.get(id)!;
        expect(homogeneous(lookup, 'Ref')).toBe(true);
        expect(homogeneous(lookup, 'Pair')).toBe(true);
        expect(homogeneous(lookupWritable, 'Writable')).toBe(false);
    });

    test('sameStorage: equal addresses of one layout, parts compared pairwise', () => {
        type Leaf = { layout: string; address?: string };
        const storage = {
            parts: (d: Data<Leaf>): Data<Leaf>[] => (Array.isArray(d) ? d : [d, d]),
        };
        const at = (address?: string): Leaf => ({ layout: 'Target', address });
        expect(sameStorage(storage, at('&x'), at('&x'))).toBe(true);
        expect(sameStorage(storage, at('&x'), at('&y'))).toBe(false);
        expect(sameStorage(storage, at(), at())).toBe(false);
        expect(sameStorage(storage, at('&x'), { layout: 'Other', address: '&x' })).toBe(false);
        expect(sameStorage(storage, [at('&x'), at('&y')], [at('&x'), at('&y')])).toBe(true);
        expect(sameStorage(storage, [at('&x'), at('&y')], [at('&x'), at('&z')])).toBe(false);
    });

    test('writeBack stores each field whose after-value no longer reads its own storage', () => {
        type Leaf = { expression: string; layout: string; address?: string };
        const split = (d: Leaf): Data<Leaf>[] => [
            { expression: `${d.expression}.item0`, layout: 'Ref', address: `${d.address}.item0` },
            { expression: `${d.expression}.item1`, layout: 'Int', address: `${d.address}.item1` },
        ];
        const storage = {
            parts: (d: Data<Leaf>): Data<Leaf>[] => (Array.isArray(d) ? d : split(d as Leaf)),
        };
        const { writeBack, settle } = focusWriter<Leaf>({
            layout: lookup,
            storage,
            read: (d) => (d as Leaf).expression,
            through: (leaf) => (leaf.address as string).replace(/^&/, ''),
            assign: (lvalue, value) => `${lvalue} = ${value}`,
        });
        const before: Leaf = { expression: 'p', layout: 'Pair', address: '&p' };
        const after: Data<Leaf>[] = [
            { expression: 'x', layout: 'Ref' },
            { expression: 'p.item1', layout: 'Int', address: '&p.item1' },
        ];
        const body: string[] = [];
        writeBack(before, after, 'Pair', body);
        expect(body).toEqual(['p.item0 = x']);

        const settled: string[] = [];
        expect(settle(before, before, settled)).toBe(before);
        // Written through its address, the answer is still the address.
        expect(settle(before, after, settled)).toBe(before);
        expect(settled).toEqual(['p.item0 = x']);
        // A value with no address of its own is simply the new value.
        const plain = { expression: 'v', layout: 'Int' };
        const next = { expression: 'w', layout: 'Int' };
        expect(settle(plain, next, settled)).toBe(next);
    });

    test('homeTracker remembers the live leaf of an in-place cell by path', () => {
        type Leaf = { layout: string; address?: string };
        const cell = { data: { layout: 'Int', address: '&x' } as Leaf };
        const inPlaceCells = new Set([cell]);
        const homes = new Map<typeof cell, Map<string, Data<Leaf>>>();
        const storage = {
            get: (view: { cell: typeof cell; path: number[] } | unknown[]) =>
                (view as { cell: typeof cell }).cell.data,
        };
        const { rememberHome, home } = homeTracker<Leaf>({
            storage: storage as never,
            inPlaceCells,
            homes,
        });
        const view = { cell, path: [] as number[] };
        expect(home(view)).toBeUndefined();
        rememberHome(view);
        expect(home(view)).toEqual({ layout: 'Int', address: '&x' });
        expect(home({ cell: { data: { layout: 'Int' } }, path: [] })).toBeUndefined();
    });

    test('forgetGone empties a lens that some path lost on every path, and keeps one all hold', () => {
        type Leaf = { layout: string };
        const storage = new Storage<Leaf>(() => []);
        const kept = storage.own({ layout: 'Int' }),
            lost = storage.own({ layout: 'Int' });
        const nothing = (): Data<Leaf> => ({ layout: 'Unit' });
        const keptLens = { view: kept },
            lostLens = { view: lost };
        const start = storage.snapshot();
        // Entering: both lenses. The second path lost `lost` on the way; the first holds both.
        const entering = [
            new Map([
                ['k', keptLens],
                ['l', lostLens],
            ]),
        ];
        const first = { state: start, lenses: [new Map(entering[0]!)] };
        const second = { state: start, lenses: [new Map([['k', keptLens]])] };
        forgetGone(storage, nothing, [first, second], entering);
        expect([...first.lenses[0]!.keys()]).toEqual(['k']);
        expect([...second.lenses[0]!.keys()]).toEqual(['k']);
        storage.reset(first.state);
        expect(storage.get(lost)).toEqual({ layout: 'Unit' });
        expect(storage.get(kept)).toEqual({ layout: 'Int' });
        storage.reset(second.state);
        expect(storage.get(lost)).toEqual({ layout: 'Unit' });
        expect(storage.get(kept)).toEqual({ layout: 'Int' });
    });

    test('lensMapPair snapshots both maps and restores them in order', () => {
        const loans = new Map([['a', 1]]),
            held = new Map([['b', 2]]);
        const pair = lensMapPair(loans, held);
        const saved = pair.snapshot();
        loans.set('c', 3);
        held.clear();
        pair.restore(saved);
        expect([...loans]).toEqual([['a', 1]]);
        expect([...held]).toEqual([['b', 2]]);
        saved[0]!.set('z', 9);
        expect(loans.has('z')).toBe(false);
    });

    test('irrefutable: binds, drops and tuples of them match every value; constructors do not', () => {
        const bind = { kind: 'bind' } as IRPattern,
            drop = { kind: 'drop' } as IRPattern;
        expect(irrefutable(bind)).toBe(true);
        expect(irrefutable(drop)).toBe(true);
        expect(irrefutable({ kind: 'tuple', items: [bind, drop] } as IRPattern)).toBe(true);
        expect(
            irrefutable({ kind: 'constructor', name: 'Some', items: [] } as unknown as IRPattern),
        ).toBe(false);
        expect(
            irrefutable({ kind: 'tuple', items: [bind, { kind: 'literal' }] } as IRPattern),
        ).toBe(false);
    });

    describe('joinData', () => {
        type Leaf = { layout: string; heap?: boolean; name?: string };
        const split = (leaf: Leaf): Data<Leaf>[] => (leaf.layout === 'Pair' ? [pair0, pair1] : []);
        const pair0: Leaf = { layout: 'Int', name: 'a' },
            pair1: Leaf = { layout: 'Int', name: 'b' };
        const run = (
            keep: 'versions' | 'scoped' | 'owner',
            before: Data<Leaf>,
            arms: Data<Leaf>[],
        ) => {
            const storage = new Storage<Leaf>(split);
            const cell: Cell<Leaf> = { data: before };
            const calls: { layout: string; inputs: Data<Leaf>[] }[] = [];
            const paths = arms.map((data) => ({
                nested: [],
                state: new Map([[cell, data]]),
            }));
            joinData(storage, paths, new Map([[cell, before]]), {
                keep,
                adapter: 'needs an adapter',
                unsupported: fail,
                phi: (layout, inputs) => {
                    calls.push({ layout, inputs: inputs.map((input) => input.data) });
                    return { layout, name: 'phi' };
                },
            });
            return { cell, calls };
        };
        const x: Leaf = { layout: 'Int', name: 'x' },
            y: Leaf = { layout: 'Int', name: 'y' };

        test('differing leaves of one layout join through the hook, in path order', () => {
            const { cell, calls } = run('versions', x, [x, y]);
            expect(calls).toEqual([{ layout: 'Int', inputs: [x, y] }]);
            expect(cell.data).toEqual({ layout: 'Int', name: 'phi' });
        });

        test('the keep rule decides whether paths that agree are joined', () => {
            // Two paths agree on something that is not what was there before.
            expect(run('versions', x, [y, y]).cell.data).toBe(y);
            expect(run('owner', x, [y, y]).cell.data).toBe(y);
            expect(run('scoped', x, [y, y]).calls).toHaveLength(1);
            // Agreeing on what was there before is kept by every rule.
            expect(run('scoped', x, [x, x]).cell.data).toBe(x);
            // One path joins unless it equals what was there before, or `owner` and live.
            expect(run('versions', x, [y]).calls).toHaveLength(1);
            expect(run('owner', x, [y]).calls).toHaveLength(1);
            const live: Leaf = { layout: 'Int', heap: true };
            expect(run('owner', x, [live]).cell.data).toBe(live);
            expect(run('versions', x, [live]).calls).toHaveLength(1);
        });

        test('tuples join part by part, each part judged on its own', () => {
            const same: Leaf = { layout: 'Pair' },
                other: Leaf = { layout: 'Pair', name: 'other' };
            const { cell, calls } = run('versions', same, [same, other]);
            // Same layout, different data: one leaf joins, without looking at the parts.
            expect(calls).toEqual([{ layout: 'Pair', inputs: [same, other] }]);
            expect(cell.data).toEqual({ layout: 'Pair', name: 'phi' });
            // Tuples: the first part agrees and is kept, the second differs and joins.
            const parts: Data<Leaf> = [x, y];
            const joined = run('versions', parts, [parts, [x, { layout: 'Int', name: 'z' }]]);
            expect(joined.calls).toEqual([
                { layout: 'Int', inputs: [y, { layout: 'Int', name: 'z' }] },
            ]);
            expect((joined.cell.data as Data<Leaf>[])[0]).toBe(x);
        });

        test('paths that differ in shape fail with the site message', () => {
            expect(() => run('versions', x, [[x, y], x])).toThrow('needs an adapter');
            expect(() => run('versions', x, [[x], [x, y]])).toThrow('needs an adapter');
        });
    });

    describe('forwardable and quiet', () => {
        type Leaf = { layout: string; address?: string; heap?: boolean; name?: string };
        const live: Leaf = { layout: 'Target', address: 'p', heap: true };
        const setup = () => {
            const storage = new Storage<Leaf>(() => []);
            const view = storage.own(live);
            const calls: string[] = [];
            const deps: ForwardDeps<Leaf> = {
                storage,
                layout: (id) => layouts.get(id)!,
                parameters: [],
                enclosingFinishes: [],
                incoming: () => view,
                count: (s) => s.length,
            };
            const dialect: ForwardDialect = {
                directLens: (id, address) => `${id}{read: ${address as string}}`,
                flushTrial: () => calls.push('flush'),
                mark: () => {
                    calls.push('mark');
                    return () => calls.push('unmark');
                },
            };
            const lens: Lens<Leaf> = { view, finish: () => {} };
            return { storage, view, calls, deps, dialect, lens };
        };

        test('a lens over live storage that restores nothing becomes a direct struct', () => {
            const { deps, dialect, lens, calls } = setup();
            const plan = forwardable(deps, dialect, lens, {}, 'Ref');
            expect(plan?.kind).toBe('struct');
            expect(plan?.expression).toBe('Ref{read: p}');
            expect(calls).toEqual(['mark', 'flush', 'unmark']);
        });

        test('a forwarded lens is returned as it is when nothing is left to run', () => {
            const { deps, dialect, lens } = setup();
            const forwarded = { ...lens, forwarded: { expression: 'existing', rest: () => {} } };
            expect(forwardable(deps, dialect, forwarded, {}, 'Ref')?.expression).toBe('existing');
        });

        test('anything to restore makes a closure, and storage is put back', () => {
            const { deps, dialect, lens, storage, view } = setup();
            const other: Leaf = { layout: 'Target', name: 'other' };
            const busy: Lens<Leaf> = {
                view,
                finish: (body: Statement[]) => {
                    storage.put(view, other);
                    body.push('restore();');
                },
            };
            const plan = forwardable(deps, dialect, busy, {}, 'Ref');
            expect(plan?.kind).toBe('closure');
            expect(plan?.after.get((view as { cell: Cell<Leaf> }).cell)).toBe(other);
            expect(storage.get(view)).toBe(live);
            expect(forwardable(deps, dialect, lens, { restored: [1] }, 'Ref')).toBeUndefined();
        });

        test('a replacement endpoint, or a layout with a replacement, is not a struct', () => {
            const { deps, dialect, lens } = setup();
            layouts.set(
                'Swap',
                layoutOf('Swap', [
                    { name: 'read', kind: 'pointer', layout: 'Target' },
                    { name: 'replacement', kind: 'pointer', layout: 'Target' },
                ]),
            );
            expect(forwardable(deps, dialect, lens, {}, 'Swap')?.kind).toBe('closure');
            const params = [{ expression: 'a', layout: 'Swap', view: lens.view }];
            expect(
                forwardable({ ...deps, parameters: params }, dialect, lens, {}, 'Ref'),
            ).toBeUndefined();
        });

        test('a diagnostic during the trial means no plan; the mark is still put back', () => {
            const { deps, dialect, lens, calls, storage, view } = setup();
            const failing: Lens<Leaf> = {
                view,
                finish: () => {
                    storage.put(view, { layout: 'Target' });
                    throw new BackendDiagnostic('unsupported-test', 'too early');
                },
            };
            expect(forwardable(deps, dialect, failing, {}, 'Ref')).toBeUndefined();
            expect(calls).toEqual(['mark', 'unmark']);
            expect(storage.get(view)).toBe(live);
            const boom = {
                ...lens,
                finish: () => {
                    throw new Error('bug');
                },
            };
            expect(() => forwardable(deps, dialect, boom, {}, 'Ref')).toThrow('bug');
        });

        test('quiet is true only when the rest and the flush emit nothing', () => {
            const { deps, dialect, calls, storage, view } = setup();
            expect(quiet(deps, dialect, () => {})).toBe(true);
            expect(calls).toEqual(['mark', 'flush', 'unmark']);
            expect(quiet(deps, dialect, (body) => body.push('x;'))).toBe(false);
            const out = quiet(deps, dialect, () => {
                storage.put(view, { layout: 'Target' });
                throw new BackendDiagnostic('unsupported-test', 'too early');
            });
            expect(out).toBe(false);
            expect(storage.get(view)).toBe(live);
        });
    });

    describe('lowering frame helpers (shared by both block walks)', () => {
        const block = (
            instructions: unknown[],
            result: string,
            cleanup: unknown[] = [],
        ): ConcreteBlock =>
            ({
                origin: 'b',
                instructions,
                result,
                layout: 'L',
                cleanup,
            }) as unknown as ConcreteBlock;
        const flow = (owned: boolean): SemanticFlow =>
            ({
                tag: 'plain',
                value: {
                    tag: 'fn',
                    args: [{ tag: 'flow', ...(owned ? { lensMode: 'own' } : {}) }],
                },
            }) as unknown as SemanticFlow;

        test('markReturned follows a returned scope and the arms of a returned case', () => {
            const arm = block([], 'u');
            const inner = block([{ op: 'case', out: { id: 'c' }, cases: [{ body: arm }] }], 'c');
            const outer = block([{ op: 'scope', out: { id: 's' }, body: inner }], 's');
            const returned = new Set<string>();
            markReturned(returned, outer, 's');
            expect([...returned].sort()).toEqual(['c', 's', 'u']);
        });

        test('movesArgument reads the owned flag of the callee type at that position', () => {
            const types = new Map<string, SemanticFlow>([['f', flow(true)]]);
            expect(movesArgument(types, 'f', 0)).toBe(true);
            expect(movesArgument(types, 'f', 1)).toBe(false);
            expect(movesArgument(types, 'missing', 0)).toBe(false);
        });

        test('countStatements counts leaves through nested lists', () => {
            expect(countStatements(['a', ['b', ['c']], 'd'] as never)).toBe(4);
        });

        test('indexOutputs records layouts, reports every defined value, and keeps trap out of the maps', () => {
            const ty = flow(false);
            const inner = block(
                [{ op: 'constant', out: { id: 'b', layout: 'LB', type: ty } }],
                'b',
            );
            const outer = block(
                [
                    { op: 'constant', out: { id: 'a', layout: 'LA', type: ty } },
                    { op: 'scope', origin: 'x', body: inner },
                    { op: 'trap', out: { id: 't', type: ty } },
                ],
                'a',
            );
            const layouts = new Map<string, string>();
            const types = new Map<string, SemanticFlow>();
            const seen: string[] = [];
            indexOutputs(outer, layouts, types, (out) => seen.push(out.id));
            expect([...layouts]).toEqual([
                ['a', 'LA'],
                ['b', 'LB'],
            ]);
            expect([...types.keys()]).toEqual(['a', 'b']);
            expect(seen).toEqual(['a', 'b', 't']);
        });

        test('borrowLoan places a loan with owners at its lens view and always records the loan', () => {
            const fail = (message: string): never => {
                throw new Error(message);
            };
            const loans = new Map<string, { view: string }>();
            const places = new Map<string, string>();
            const unitLoans = [
                { id: 'owned', place: 'p', owners: [] },
                { id: 'sub', place: 'q' },
            ];
            borrowLoan({ loans, places }, unitLoans, 'owned', { view: 'v1' }, fail);
            borrowLoan({ loans, places }, unitLoans, 'sub', { view: 'v2' }, fail);
            expect([...places]).toEqual([['p', 'v1']]);
            expect([...loans.keys()]).toEqual(['owned', 'sub']);
            expect(() =>
                borrowLoan({ loans, places }, unitLoans, 'nope', { view: 'v' }, fail),
            ).toThrow('Missing loan');
        });

        test('giveLens moves a lens out of its loan or owned place', () => {
            const fail = (message: string): never => {
                throw new Error(message);
            };
            const lenses = new Map<string, string>();
            const loans = new Map([['l', 'L']]);
            const held = new Map([['h', 'H']]);
            giveLens({ lenses, loans, held }, 'o1', { loan: 'l' }, fail);
            giveLens({ lenses, loans, held }, 'o2', { place: 'h' }, fail);
            expect([...lenses]).toEqual([
                ['o1', 'L'],
                ['o2', 'H'],
            ]);
            expect(loans.size + held.size).toBe(0);
            expect(() => giveLens({ lenses, loans, held }, 'o3', { place: 'h' }, fail)).toThrow(
                'Missing owned lens',
            );
        });

        test('finishedLens runs the lens restoration then the block cleanup, unless a join ran it', () => {
            const ran: string[] = [];
            const lens = {
                view: 'v' as never,
                finish: (body: Statement[]) => {
                    ran.push('lens');
                    body.push('x' as never);
                },
                forwarded: {
                    expression: 'e',
                    rest: (body: Statement[]) => {
                        ran.push('forwarded');
                        body.push('y' as never);
                    },
                },
            };
            const finish = (body: Statement[]) => {
                ran.push('block');
                body.push('z' as never);
            };
            const consumed = new Set<(body: Statement[]) => void>();
            const wrapped = finishedLens(lens, finish, consumed);
            const body: Statement[] = [];
            wrapped.finish(body);
            wrapped.forwarded!.rest(body);
            expect(ran).toEqual(['lens', 'block', 'forwarded', 'block']);
            expect(body).toEqual(['x', 'z', 'y', 'z']);
            ran.length = 0;
            consumed.add(finish);
            finishedLens(lens, finish, consumed).finish([]);
            expect(ran).toEqual(['lens']);
        });

        test('blockCleanup ends releases and owned lenses, and hands each dropped place to dropPlace', () => {
            const ended: string[] = [];
            const loans = new Map([['loan', { finish: () => ended.push('loan') }]]);
            const held = new Map([['place', { finish: () => ended.push('held') }]]);
            const dropped: string[] = [];
            const b = block([], 'r', [
                { kind: 'release', loan: 'loan' },
                { kind: 'end', slot: { place: 'place', path: [] } },
                { kind: 'drop-place', slot: { place: 'gone', path: [] } },
                { kind: 'restored', slot: { place: 'x', path: [] }, type: {} },
            ]);
            const fail = (message: string): never => {
                throw new Error(message);
            };
            const finish = blockCleanup(
                b,
                { loans, held },
                (slot: SlotRef) => dropped.push(slot.place),
                fail,
            );
            finish([]);
            expect(ended).toEqual(['loan', 'held']);
            expect(dropped).toEqual(['gone']);
        });
    });
});
