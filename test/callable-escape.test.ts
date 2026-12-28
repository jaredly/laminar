import { describe, expect, it } from 'bun:test';
import { escapingValues } from '../src/specialize/callable-escape.ts';
import {
    irPlain,
    irUnit,
    type Instruction,
    type IRBlock,
    type ValueId,
} from '../src/typed-ir/typed-ir.ts';
import { typedProgram } from './backend/typed-program.ts';
import { cTestTarget } from './backend/test-target.ts';
import { specializeProgram } from '../src/specialize/specialize.ts';
import { inferRepresentations } from '../src/representations/infer-representations.ts';
import { verifyRepresentations } from '../src/representations/verify-representations.ts';

const value = (id: ValueId) => ({ id, type: irPlain(irUnit()) });
const block = (instructions: Instruction[], result: ValueId = 'result'): IRBlock => ({
    origin: 'test',
    instructions,
    result,
    cleanup: [],
});
/** A minimal instruction; tests read only the fields the walk cares about. */
const instruction = (fields: { op: string; [key: string]: unknown }): Instruction =>
    ({ origin: 'test', out: value('made'), ...fields }) as unknown as Instruction;

describe('escapingValues', () => {
    it('ignores definitions and call callees', () => {
        const body = block([
            instruction({ op: 'global', out: value('f'), instance: {} }),
            instruction({ op: 'call', out: value('called'), callee: 'f', args: [] }),
        ]);
        const escaping = escapingValues(body);
        expect(escaping.has('f')).toBe(false);
        expect(escaping.has('called')).toBe(false);
        expect(escaping.has('made')).toBe(false);
    });

    it('does not treat a try caught binding as a use', () => {
        const body = block([
            instruction({
                op: 'try',
                out: value('tried'),
                body: block([], 'bodyResult'),
                caught: value('caught'),
                handler: block([], 'handlerResult'),
            }),
        ]);
        const escaping = escapingValues(body);
        expect(escaping.has('caught')).toBe(false);
        expect(escaping.has('bodyResult')).toBe(true);
        expect(escaping.has('handlerResult')).toBe(true);
    });

    const operands: [string, { op: string; [key: string]: unknown }][] = [
        ['string part', { op: 'string', head: '', parts: [{ value: 'f', tail: '' }] }],
        ['tuple item', { op: 'tuple', items: ['f'] }],
        ['construct item', { op: 'construct', name: 'C', items: ['f'], instance: {} }],
        ['variant item', { op: 'variant', name: 'V', items: ['f'] }],
        ['lens-tuple item', { op: 'lens-tuple', items: ['f'] }],
        ['lens-variant item', { op: 'lens-variant', name: 'V', items: ['f'] }],
        [
            'lens-construct item',
            {
                op: 'lens-construct',
                name: 'C',
                items: ['f'],
                instance: {},
                writeInstance: {},
            },
        ],
        [
            'record field value',
            { op: 'record', parts: [{ kind: 'field', op: 'set', name: 'x', value: 'f' }] },
        ],
        [
            'record spread value',
            { op: 'record', parts: [{ kind: 'spread', source: { value: 'f' }, type: irUnit() }] },
        ],
        ['inject value', { op: 'inject', name: 'n', value: 'f', body: block([]) }],
        ['supply value', { op: 'supply', value: 'f' }],
        ['widen value', { op: 'widen', value: 'f' }],
        ['bind value', { op: 'bind', value: 'f', pattern: { kind: 'drop', type: irUnit() } }],
        ['case value', { op: 'case', value: 'f', cases: [] }],
        ['case-focus value', { op: 'case-focus', value: 'f', cases: [] }],
        ['throw value', { op: 'throw', value: 'f', unwind: [] }],
        [
            'throw unwind discard',
            {
                op: 'throw',
                value: 'other',
                unwind: [{ kind: 'discard', value: 'f' }],
            },
        ],
        [
            'aslens initial',
            { op: 'aslens', initial: 'f', backing: 'b', holds: [], cleanup: block([]) },
        ],
        ['swap lens', { op: 'swap', lens: 'f', value: 'other' }],
        ['swap value', { op: 'swap', lens: 'other', value: 'f' }],
        ['borrow lens', { op: 'borrow', loan: 'l', lens: 'f' }],
        ['call argument', { op: 'call', callee: 'other', args: ['f'] }],
        [
            'call unwind discard',
            {
                op: 'call',
                callee: 'other',
                args: [],
                unwind: [{ kind: 'discard', value: 'f' }],
            },
        ],
        ['native argument', { op: 'native', instance: {}, args: ['f'] }],
        [
            'native unwind discard',
            {
                op: 'native',
                instance: {},
                args: [],
                unwind: [{ kind: 'discard', value: 'f' }],
            },
        ],
        [
            'closure capture',
            { op: 'closure', function: 'fn', captures: [{ place: 'p', value: 'f' }] },
        ],
    ];
    for (const [name, fields] of operands)
        it(`counts a value used as a ${name}`, () => {
            expect(escapingValues(block([instruction(fields)])).has('f')).toBe(true);
        });

    it('ignores instructions with no value operands', () => {
        const body = block(
            [
                instruction({ op: 'constant', value: null }),
                instruction({ op: 'trap', diagnostic: { code: 'x', message: 'y' } }),
                instruction({ op: 'need', name: 'n' }),
                instruction({ op: 'global', instance: {} }),
                instruction({ op: 'copy-read', slot: { place: 'p', path: [] }, copy: {} }),
                instruction({ op: 'borrow-read', slot: { place: 'p', path: [] } }),
                instruction({ op: 'scalar-read', slot: { place: 'p', path: [] }, copy: {} }),
                instruction({ op: 'move', slot: { place: 'p', path: [] } }),
                instruction({ op: 'acquire', slot: { place: 'p', path: [] } }),
                instruction({ op: 'give', from: { loan: 'l' } }),
                instruction({ op: 'record', parts: [{ kind: 'field', op: 'set', name: 'x' }] }),
                instruction({
                    op: 'record',
                    parts: [
                        {
                            kind: 'spread',
                            source: { slot: { place: 'p', path: [] } },
                            type: irUnit(),
                        },
                    ],
                }),
            ],
            'done',
        );
        expect([...escapingValues(body)]).toEqual(['done']);
    });

    const nested: [string, (body: IRBlock) => Instruction][] = [
        ['scope body', (body) => instruction({ op: 'scope', body })],
        ['inject body', (body) => instruction({ op: 'inject', name: 'n', value: 'other', body })],
        [
            'aslens cleanup',
            (body) =>
                instruction({
                    op: 'aslens',
                    initial: 'other',
                    backing: 'b',
                    holds: [],
                    cleanup: body,
                }),
        ],
        [
            'case arm body',
            (body) =>
                instruction({
                    op: 'case',
                    value: 'other',
                    cases: [{ pattern: { kind: 'drop', type: irUnit() }, body }],
                }),
        ],
        [
            'case-focus arm body',
            (body) =>
                instruction({
                    op: 'case-focus',
                    value: 'other',
                    cases: [
                        {
                            pattern: { kind: 'drop', type: irUnit() },
                            written: { kind: 'drop', type: irUnit() },
                            place: 'p',
                            loan: 'l',
                            body,
                        },
                    ],
                }),
        ],
        [
            'try body',
            (body) => instruction({ op: 'try', body, caught: value('caught'), handler: block([]) }),
        ],
        [
            'try handler',
            (body) =>
                instruction({ op: 'try', body: block([]), caught: value('caught'), handler: body }),
        ],
    ];
    for (const [name, make] of nested) {
        it(`counts an instruction inside a ${name}`, () => {
            const body = block([make(block([instruction({ op: 'tuple', items: ['f'] })]))]);
            expect(escapingValues(body).has('f')).toBe(true);
        });
        it(`counts the result of a ${name}`, () => {
            const body = block([make(block([], 'f'))]);
            expect(escapingValues(body).has('f')).toBe(true);
        });
    }

    it('counts the root block result', () => {
        expect(escapingValues(block([], 'f')).has('f')).toBe(true);
    });
});

describe('callable escapes in representation analysis', () => {
    const analyze = (source: string) => {
        const program = typedProgram(source);
        const semantic = specializeProgram(program, cTestTarget('test'), [
            { unit: program.units.at(-1)!.id, arguments: [] },
        ]);
        const analysis = inferRepresentations(semantic);
        verifyRepresentations(semantic, JSON.parse(JSON.stringify(analysis)));
        return analysis;
    };
    it('leaves a callable called directly out of member sets', () => {
        expect(analyze('fn id(mut x) x\nid(1)').callables).toEqual([]);
    });
    it('adds members when a callable is returned from a block', () => {
        const analysis = analyze(
            'fn choose(mut b) {let mut x = 1\n let mut y = 2\n match b {true -> fn () x; false -> fn () y}}\n{let mut f = choose(true)\n f()}',
        );
        expect(analysis.callables).toHaveLength(1);
        expect(analysis.callables[0]!.members).toHaveLength(2);
    });
    it('adds members when a callable is passed as an argument', () => {
        const analysis = analyze('fn apply(mut f, mut x) f(x)\nfn id(mut x) x\napply(id, 1)');
        expect(analysis.callables).toHaveLength(1);
        expect(analysis.callables[0]!.members).toHaveLength(1);
    });
    it('adds members when a callable is stored in a tuple or record', () => {
        for (const source of [
            '{let mut x = 3\n let mut pair = (fn () x, 4)\n let mut (f, y) = pair\n f() + y}',
            '{let mut x = 3\n let mut r = {f: fn () x, y: 4}\n let mut f = r.f\n f() + r.y}',
        ]) {
            const analysis = analyze(source);
            expect(analysis.callables.flatMap((c) => c.members).length).toBeGreaterThan(0);
        }
    });
    it('adds members when a callable is a nested block result', () => {
        const analysis = analyze(
            'fn make(mut x) {let mut f = fn () x\n f}\n{let mut g = make(3)\n g()}',
        );
        expect(analysis.callables.flatMap((c) => c.members).length).toBeGreaterThan(0);
    });
    it('adds members when a callable is captured by another closure', () => {
        const analysis = analyze('{let mut f = fn () 1\n let mut g = fn () f()\n g()}');
        expect(analysis.callables.flatMap((c) => c.members).length).toBeGreaterThan(0);
    });
});
