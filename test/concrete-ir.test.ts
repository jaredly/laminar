import { expect, it, spyOn } from 'bun:test';
import { typedProgram } from './backend/typed-program.ts';
import { checkSource } from './backend/checked-source.ts';
import { moduleOptions } from './backend/module-fixtures.ts';
import { backendCorpus } from './backend/corpus.ts';
import { specializeProgram } from '../src/specialize/specialize.ts';
import { lowerConcreteProgram, compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { verifyConcreteProgram } from '../src/concrete-ir/verify-concrete.ts';
import { BackendDiagnostic } from '../src/backend/target.ts';
import { cTestTarget } from './backend/test-target.ts';
import { inferRepresentations } from '../src/representations/infer-representations.ts';
import { ConcreteLayoutTable } from '../src/concrete-ir/concrete-layouts.ts';
import { mapLayoutDefinition, setLayoutDefinition } from '../src/concrete-ir/layout-definitions.ts';
import type {
    ConcreteProgram,
    ConcreteBlock,
    ConcreteInstruction,
} from '../src/concrete-ir/concrete-ir.ts';
const target = cTestTarget('test');
function compile(text: string, specializeLenses?: readonly string[]) {
    const p = typedProgram(text);
    const semantic = specializeProgram(p, target, [{ unit: p.units.at(-1)!.id, arguments: [] }]);
    return lowerConcreteProgram(semantic, inferRepresentations(semantic, { specializeLenses }));
}
function instructions(b: ConcreteBlock): ConcreteInstruction[] {
    return b.instructions.flatMap((i) => [
        i,
        ...(i.op === 'scope'
            ? instructions(i.body)
            : i.op === 'case'
              ? i.cases.flatMap((c) => instructions(c.body))
              : []),
    ]);
}
for (const sample of backendCorpus.filter((s) => s.phase <= 6))
    it(`produces verified concrete IR: ${sample.name}`, () => {
        const p = compile(sample.source);
        expect(() => verifyConcreteProgram(JSON.parse(JSON.stringify(p)))).not.toThrow();
        expect(
            p.code.every(
                (c) =>
                    !!c.abi && instructions(c.body).every((i) => !('out' in i) || !!i.out.layout),
            ),
        ).toBe(true);
        expect(Object.isFrozen(p)).toBe(true);
    });
it('emits wrappers for first-class and higher-order function values', () => {
    const p = compile('fn apply(mut f, mut x) f(x)\nfn id(mut x) x\napply(id, 1)');
    expect(p.wrappers.filter((w) => w.kind === 'invoke')).toHaveLength(2);
    const ops = p.code.flatMap((c) => instructions(c.body));
    expect(ops.some((i) => i.op === 'make-callable')).toBe(true);
    const invokes = ops.filter((i) => i.op === 'invoke');
    // `apply(id, 1)` calls known code directly; `f(x)` goes through f's type record.
    expect(invokes.some((i) => i.op === 'invoke' && !i.field)).toBe(true);
    expect(invokes.some((i) => i.op === 'invoke' && !!i.field)).toBe(true);
});
it('gives identical semantic types distinct thin/scattered call ABIs', () => {
    const p = compile(
        'fn inc(mut ~(x, y)) {x = x + 1}\n{let mut pair = (1, 2)\n let mut a = 1\n let mut b = 2\n inc(~pair)\n inc(~(a, b))\n (pair, a, b)}',
        ['inc'],
    );
    const invokes = p.wrappers.filter((w) => w.kind === 'invoke');
    expect(invokes).toHaveLength(2);
    expect(invokes[0]!.abi).not.toBe(invokes[1]!.abi);
});
it('uses disposal-only callable storage when invocation is unreachable', () => {
    const p = compile('{let mut x = 1\n let mut f = fn (()) x\n 2}');
    // The closure's type record and its member record, neither invoked.
    expect(p.callables).toHaveLength(2);
    expect(p.callables.every((c) => c.entries.length === 0)).toBe(true);
    expect(p.wrappers.every((w) => w.kind === 'dispose')).toBe(true);
    expect(p.code).toHaveLength(1);
});
it('resolves recursive code and all forward declarations', () => {
    const p = compile(backendCorpus.find((s) => s.name === 'recursion')!.source);
    const variants = p.code.filter((c) => c.function);
    expect(variants).toHaveLength(1);
    expect(
        instructions(variants[0]!.body).some(
            (i) =>
                i.op === 'invoke' &&
                p.wrappers.some(
                    (w) => w.id === i.wrapper && w.kind === 'invoke' && w.code === variants[0]!.id,
                ),
        ),
    ).toBe(true);
    expect(p.forward.code).toEqual(p.code.map((c) => c.id).sort());
});
function reject(name: string, mutate: (p: ConcreteProgram) => void) {
    it(`rejects concrete corruption: ${name}`, () => {
        const p = structuredClone(compile('fn id(mut x) x\n(id(1), id(true))'));
        mutate(p);
        try {
            verifyConcreteProgram(p);
            throw Error('Accepted corrupt concrete IR');
        } catch (e) {
            expect(e).toBeInstanceOf(BackendDiagnostic);
            expect((e as BackendDiagnostic).code).toBe('invalid-concrete-ir');
        }
    });
}
reject('missing ABI', (p) => {
    p.abis.pop();
});
reject('missing wrapper', (p) => {
    p.wrappers.pop();
});
reject('missing code', (p) => {
    p.code.pop();
});
reject('missing layout', (p) => {
    p.layouts.pop();
});
reject('duplicate code', (p) => {
    p.code.push(p.code[0]!);
});
reject('bad ownership', (p) => {
    (p.wrappers.find((w) => w.kind === 'invoke') as any).ownership = 'no-environment';
});
reject('missing forward name', (p) => {
    p.forward.code.pop();
});
reject('changed output layout', (p) => {
    const op = p.code.flatMap((c) => instructions(c.body)).find((i) => 'out' in i)!;
    if ('out' in op) op.out.layout = 'missing';
});
reject('wrong wrapper invocation', (p) => {
    const op = p.code.flatMap((c) => instructions(c.body)).find((i) => i.op === 'invoke')!;
    if (op.op === 'invoke') op.wrapper = p.wrappers.find((w) => w.kind === 'dispose')!.id;
});
reject('changed body operation', (p) => {
    const op = p.code.flatMap((c) => instructions(c.body)).find((i) => i.op === 'constant')!;
    if (op.op === 'constant') op.value = 1234;
});
reject('changed capture environment', (p) => {
    p.callables[0]!.environment = 'missing';
});
reject('layout origin that does not match its key', (p) => {
    const data = p.layouts.find((l) => l.origin.kind === 'data')!;
    data.origin = { kind: 'data', type: { tag: 'con', name: 'Float', args: [] } };
});
reject('synthetic layout origin', (p) => {
    p.layouts[0]!.origin = { kind: 'synthetic' };
});
reject('changed physical target', (p) => {
    p.target = { ...p.target, toolchain: { ...p.target.toolchain, version: 'other' } };
});
const variable = { tag: 'variable' as const, id: 'T', rigid: false };
it('declares pointer-recursive generic data and dependencies', () => {
    const t = new ConcreteLayoutTable(target, [
        {
            name: 'Node',
            parameters: ['T'],
            kind: 'record',
            fields: [
                { name: 'value', type: variable },
                {
                    name: 'next',
                    type: { tag: 'con', name: 'Node', args: [variable] },
                    indirect: true,
                },
            ],
        },
    ]);
    const id = t.data({
        tag: 'con',
        name: 'Node',
        args: [{ tag: 'con', name: 'Float', args: [] }],
    });
    const p = t.finish();
    expect(p.forward).toContain(id);
    expect(p.layouts.find((l) => l.id === id)!.fields[1]).toEqual({
        name: 'next',
        kind: 'pointer',
        layout: id,
    });
});
it('rejects infinitely sized by-value recursive data', () => {
    const t = new ConcreteLayoutTable(target, [
        {
            name: 'Bad',
            parameters: [],
            kind: 'record',
            fields: [{ name: 'self', type: { tag: 'con', name: 'Bad', args: [] } }],
        },
    ]);
    t.data({ tag: 'con', name: 'Bad', args: [] });
    expect(() => t.finish()).toThrow('Infinitely sized');
});
it('accepts recursion across an earlier indirect edge', () => {
    const t = new ConcreteLayoutTable(target, [
        {
            name: 'A',
            parameters: [],
            kind: 'record',
            fields: [{ name: 'b', type: { tag: 'con', name: 'B', args: [] }, indirect: true }],
        },
        {
            name: 'B',
            parameters: [],
            kind: 'record',
            fields: [{ name: 'a', type: { tag: 'con', name: 'A', args: [] } }],
        },
    ]);
    t.data({ tag: 'con', name: 'A', args: [] });
    expect(() => t.finish()).not.toThrow();
});
it('diagnoses unbounded generic layout expansion', () => {
    const t = new ConcreteLayoutTable(
        target,
        [
            {
                name: 'Grow',
                parameters: ['T'],
                kind: 'record',
                fields: [
                    {
                        name: 'tail',
                        type: {
                            tag: 'con',
                            name: 'Grow',
                            args: [{ tag: 'tuple', items: [variable, variable] }],
                        },
                        indirect: true,
                    },
                ],
            },
        ],
        8,
    );
    expect(() =>
        t.data({ tag: 'con', name: 'Grow', args: [{ tag: 'con', name: 'Float', args: [] }] }),
    ).toThrow('Unbounded layout expansion');
});
it('compiles explicit generic function entries with concrete incoming lens topology', () => {
    const generic = typedProgram('fn inc(mut ~(x, y)) {x = x + 1}');
    const semantic = specializeProgram(generic, target, [
        {
            unit: generic.units[0]!.id,
            arguments: generic.units[0]!.signature.quantified.map((_, i) => ({
                tag: 'con' as const,
                name: i === 0 ? 'Float' : '$replaceable',
                args: [],
            })),
        },
    ]);
    const shapes = [
        { kind: 'thin' as const },
        { kind: 'tuple' as const, items: [{ kind: 'thin' as const }, { kind: 'thin' as const }] },
    ];
    const programs = shapes.map((topology) => {
        const analysis = inferRepresentations(semantic, {
            entryArguments: [{ unit: semantic.roots[0]!, arguments: [{ kind: 'lens', topology }] }],
        });
        return lowerConcreteProgram(semantic, analysis);
    });
    programs.forEach((p) => expect(p.entries[0]).toBe(p.code[0]!.id));
    expect(programs[0]!.code[0]!.abi).not.toBe(programs[1]!.code[0]!.abi);
});
it('compiles an explicit generic scalar function entry', () => {
    const generic = typedProgram('fn id(mut x) x');
    const semantic = specializeProgram(generic, target, [
        { unit: generic.units[0]!.id, arguments: [{ tag: 'con', name: 'Float', args: [] }] },
    ]);
    const analysis = inferRepresentations(semantic, {
        entryArguments: [{ unit: semantic.roots[0]!, arguments: [{ kind: 'data' }] }],
    });
    const p = lowerConcreteProgram(semantic, analysis);
    expect(p.code).toHaveLength(1);
    expect(p.code[0]!.parameters).toHaveLength(1);
});
it('gives returned closures typed wrappers and environment layouts', () => {
    const p = compile('fn make(mut x) {fn (mut y) {x + y}}\n{let mut f = make(1)\n f(2)}');
    // The returned closure is a member of its type, with one entry for `f(2)`.
    expect(
        p.callables.filter((c) => c.descriptor.kind === 'closure' && c.entries.length === 1),
    ).toHaveLength(1);
    expect(p.wrappers.filter((w) => w.kind === 'invoke')).toHaveLength(2);
    expect(p.code.some((c) => c.captures.length === 1)).toBe(true);
});
const listSchemas: import('../src/concrete-ir/layout-definitions.ts').NominalLayoutDefinition[] = [
    {
        name: 'List',
        parameters: ['T'],
        kind: 'union',
        fields: [
            { name: 'nil', type: { tag: 'tuple', items: [] } },
            {
                name: 'cons',
                type: {
                    tag: 'tuple',
                    items: [variable, { tag: 'con', name: 'List', args: [variable] }],
                },
                indirect: true,
            },
        ],
    },
];
it('carries registered recursive container layouts through concrete IR without executing a runtime', () => {
    const generic = typedProgram('[1,2]'),
        s = specializeProgram(generic, target, [{ unit: generic.units[0]!.id, arguments: [] }]);
    const a = inferRepresentations(s, { layoutDefinitions: listSchemas }),
        p = lowerConcreteProgram(s, a);
    expect(p.layouts.some((l) => l.kind === 'union')).toBe(true);
    expect(() => verifyConcreteProgram(JSON.parse(JSON.stringify(p)))).not.toThrow();
    expect(
        p.code.flatMap((c) => instructions(c.body)).filter((i) => i.op === 'construct'),
    ).toHaveLength(3);
});
it('rejects registered layout schemas inconsistent with constructor signatures', () => {
    const generic = typedProgram('[1]'),
        s = specializeProgram(generic, target, [{ unit: generic.units[0]!.id, arguments: [] }]);
    const wrong = structuredClone(listSchemas);
    wrong[0]!.fields[1]!.type = { tag: 'con', name: 'Bool', args: [] };
    expect(() => inferRepresentations(s, { layoutDefinitions: wrong })).toThrow(
        'semantic type mismatch',
    );
});
it('layout cache identities include normalized schema definitions', () => {
    const a = new ConcreteLayoutTable(target, listSchemas),
        changed = structuredClone(listSchemas);
    changed[0]!.fields[1]!.indirect = false;
    const b = new ConcreteLayoutTable(target, changed),
        type = {
            tag: 'con' as const,
            name: 'List',
            args: [{ tag: 'con' as const, name: 'Float', args: [] }],
        };
    expect(a.data(type)).not.toBe(b.data(type));
    const renamed = structuredClone(listSchemas);
    renamed[0]!.parameters = ['X'];
    const rename = (
        t: import('../src/frontend/elaborated.ts').SemanticType,
    ): import('../src/frontend/elaborated.ts').SemanticType =>
        t.tag === 'variable'
            ? { ...t, id: 'X' }
            : t.tag === 'con'
              ? { ...t, args: t.args.map(rename) }
              : t.tag === 'tuple'
                ? { ...t, items: t.items.map(rename) }
                : t;
    renamed[0]!.fields.forEach((f) => (f.type = rename(f.type)));
    expect(new ConcreteLayoutTable(target, renamed).data(type)).toBe(a.data(type));
});
it('keeps concrete native and wasm layouts, wrappers, and ABIs separate', () => {
    const generic = typedProgram('fn id(mut x) x\nid(1)'),
        roots = [{ unit: generic.units.at(-1)!.id, arguments: [] }];
    const native = {
        ...target,
        triple: 'x86_64-unknown-linux-gnu',
        pointerBits: 64 as const,
        runtime: 'native' as const,
        toolchain: { compiler: 'clang' as const, version: 'test' },
    };
    const a = lowerConcreteProgram(specializeProgram(generic, target, roots)),
        b = lowerConcreteProgram(specializeProgram(generic, native, roots));
    expect(a.layouts.some((x) => b.layouts.some((y) => x.id === y.id))).toBe(false);
    expect(a.abis.some((x) => b.abis.some((y) => x.id === y.id))).toBe(false);
    expect(a.wrappers.some((x) => b.wrappers.some((y) => x.id === y.id))).toBe(false);
});

it('includes hash table key and value storage in the concrete layout identity', () => {
    const layouts = new ConcreteLayoutTable(target, [mapLayoutDefinition, setLayoutDefinition]);
    const int = { tag: 'con' as const, name: 'Int', args: [] };
    const text = { tag: 'con' as const, name: 'String', args: [] };
    const set = { tag: 'con' as const, name: 'Set', args: [text] };
    const map = { tag: 'con' as const, name: 'Map', args: [int, set] };
    const mapId = layouts.data(map);
    const setId = layouts.data(set);
    expect(layouts.layouts.get(mapId)?.fields).toEqual([
        { name: 'key', kind: 'pointer', layout: layouts.data(int) },
        { name: 'value', kind: 'pointer', layout: setId },
    ]);
    expect(layouts.layouts.get(setId)?.fields).toEqual([
        { name: 'key', kind: 'pointer', layout: layouts.data(text) },
    ]);
    expect(layouts.data({ ...map, args: [text, set] })).not.toBe(mapId);
    expect(layouts.data({ ...map, args: [int, int] })).not.toBe(mapId);
});
it('lays out a string builder as a kind of its own, which holds no other layout', () => {
    const p = compile('{let mut b = StringBuilder.empty()\n StringBuilder.append(~b, 1)\n b}');
    const layout = p.layouts.find((l) => l.kind === 'string_builder')!;
    expect(layout).toMatchObject({
        origin: { kind: 'data', type: { tag: 'con', name: 'StringBuilder', args: [] } },
        fields: [],
    });
    verifyConcreteProgram(p);
    for (const change of [
        { kind: 'vector' as const },
        { fields: [{ name: 'bytes', kind: 'pointer' as const }] },
    ])
        expect(() =>
            verifyConcreteProgram({
                ...p,
                layouts: p.layouts.map((l) => (l === layout ? { ...l, ...change } : l)),
            }),
        ).toThrow(/storage/);
});
it('canonicalizes concrete callable keys independently of property order', () => {
    const p = compile('fn apply(mut f, mut x) f(x)\nfn id(mut x) x\napply(id, 1)');
    const reorder = (v: any): any =>
        Array.isArray(v)
            ? v.map(reorder)
            : v && typeof v === 'object'
              ? Object.fromEntries(
                    Object.entries(v)
                        .reverse()
                        .map(([k, x]) => [k, reorder(x)]),
                )
              : v;
    const r = lowerConcreteProgram(reorder(p.semantic), reorder(p.analysis));
    expect(r).toEqual(p);
});
it('keeps cache identities independent of source-local place IDs', () => {
    const generic = typedProgram('fn inc(mut ~x) {x = x + 1}\n{let mut a = 1\n inc(~a)\n a}');
    const rename = (v: any): any =>
        Array.isArray(v)
            ? v.map(rename)
            : v && typeof v === 'object'
              ? Object.fromEntries(
                    Object.entries(v).map(([k, x]) => [
                        k,
                        (k === 'place' || k === 'lensPlace') && typeof x === 'string'
                            ? `renamed:${x}`
                            : rename(x),
                    ]),
                )
              : v;
    const roots = [{ unit: generic.units.at(-1)!.id, arguments: [] }];
    const a = lowerConcreteProgram(specializeProgram(generic, target, roots)),
        b = lowerConcreteProgram(specializeProgram(rename(generic), target, roots));
    expect(a.layouts).toEqual(b.layouts);
    expect(a.abis).toEqual(b.abis);
    expect(a.wrappers).toEqual(b.wrappers);
    expect(a.code.map((c) => c.id)).toEqual(b.code.map((c) => c.id));
});
it('shares a single concrete specialization across repeated calls', () => {
    const p = compile('fn id(mut x) x\n(id(1), id(2))');
    expect(p.code.filter((c) => c.function)).toHaveLength(1);
    expect(p.wrappers.filter((w) => w.kind === 'invoke')).toHaveLength(1);
});
it('omits unused generic definitions from concrete code', () => {
    const p = compile('fn unused(mut x) x\n1');
    expect(p.code).toHaveLength(1);
    expect(p.callables).toHaveLength(0);
    expect(p.semantic.generic.units).toHaveLength(2);
});
it('propagates returned lens representation contracts into concrete call results', () => {
    const p = compile(
        'fn first(mut ~(x, y)) ~x\n{let mut pair = ((1, 2), 3)\n first(~pair) := true\n pair}',
    );
    const c = p.code.find((c) => c.function)!;
    const abi = p.abis.find((a) => a.id === c.abi)!;
    expect(p.layouts.find((l) => l.id === abi.result)!.fields.map((f) => f.name)).toEqual([
        'read',
        'replacement',
        'restore',
        'context',
    ]);
});
it('keeps semantic and dynamic result diagnostics in the concrete API', () => {
    // A generic entry expression is instantiated at unit, leaving a callable root.
    expect(() => compile('fn id(mut x) x\nid')).toThrow('Callable entry roots');
    expect(() =>
        compile(
            '{let mut f = match true {true -> fn () {fn (mut x) x}; false -> fn () {fn (mut x) x}}\n let mut g = f()\n g(1)}',
        ),
    ).not.toThrow();
});

it('compiles two explicit shape variants of the same generic function entry', () => {
    const generic = typedProgram('fn inc(mut ~(x, y)) {x = x + 1}');
    const base = {
        unit: generic.units[0]!.id,
        arguments: generic.units[0]!.signature.quantified.map((_, i) => ({
            tag: 'con' as const,
            name: i === 0 ? 'Float' : '$replaceable',
            args: [],
        })),
    };
    const p = compileConcreteProgram(generic, target, [
        { ...base, parameters: [{ kind: 'lens', topology: { kind: 'thin' } }] },
        {
            ...base,
            parameters: [
                {
                    kind: 'lens',
                    topology: { kind: 'tuple', items: [{ kind: 'thin' }, { kind: 'thin' }] },
                },
            ],
        },
    ]);
    expect(p.entries).toHaveLength(2);
    expect(new Set(p.entries).size).toBe(2);
    expect(p.code).toHaveLength(2);
    expect(p.semantic.generic.units).toHaveLength(1);
});
it('diagnoses infinite semantic layouts before producing a concrete artifact', () => {
    const generic = typedProgram('[1]'),
        s = specializeProgram(generic, target, [{ unit: generic.units[0]!.id, arguments: [] }]);
    const defs = structuredClone(listSchemas);
    defs[0]!.fields[1]!.indirect = false;
    expect(() => inferRepresentations(s, { layoutDefinitions: defs })).toThrow(
        'Infinitely sized by-value',
    );
});
it('requires a positive physical layout expansion budget', () => {
    expect(() => new ConcreteLayoutTable(target, [], 0)).toThrow('positive integer');
});
it('does not leave partial layout cache records after a failed expansion', () => {
    const t = new ConcreteLayoutTable(target);
    expect(() =>
        t.data({
            tag: 'tuple',
            items: [
                { tag: 'con', name: 'Float', args: [] },
                { tag: 'con', name: 'Missing', args: [] },
            ],
        }),
    ).toThrow('Missing concrete layout schema');
    expect(t.finish().layouts).toHaveLength(0);
    expect(() => t.data({ tag: 'con', name: 'Float', args: [] })).not.toThrow();
});
it('preserves specialization and representation budgets through the whole phase-3 API', () => {
    const generic = typedProgram('fn id(mut x) x\n(id(1), id(true))'),
        roots = [{ unit: generic.units.at(-1)!.id, arguments: [] }];
    expect(() => compileConcreteProgram(generic, target, roots, { maxInstances: 1 })).toThrow(
        'Specialization budget',
    );
    expect(() => compileConcreteProgram(generic, target, roots, { maxVariants: 1 })).toThrow(
        'Representation resource limit',
    );
});

it('directly invokes a locally bound captured closure', () => {
    const c = compile('{let mut x = 3\n let mut f = fn () x\n f()}');
    const calls = c.code.flatMap((c) => instructions(c.body)).filter((i) => i.op === 'invoke');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.op === 'invoke' && calls[0]!.field).toBeUndefined();
    expect(calls[0]!.op === 'invoke' && calls[0]!.wrapper).toBeString();
});
it('directly invokes a closure returned through a lexical scope', () => {
    const c = compile('{let mut f = {let mut x = 3\n fn () x}\n f()}');
    const calls = c.code.flatMap((c) => instructions(c.body)).filter((i) => i.op === 'invoke');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.op === 'invoke' && calls[0]!.field).toBeUndefined();
});
it('forgets known local code when its storage is borrowed and replaced', () => {
    const c = compile('{let mut x = 3\n let mut f = fn () x\n f := fn () 9\n f()}');
    const call = c.code.flatMap((c) => instructions(c.body)).find((i) => i.op === 'invoke');
    expect(call?.op === 'invoke' && call.field).toBeString();
});
it('independently rejects forged local known-callee provenance', () => {
    const c = structuredClone(compile('{let mut x = 3\n let mut f = fn () x\n f()}'));
    const call = c.analysis.entries
        .flatMap((e) => e.calls)
        .find((c) => c.callee?.kind === 'closure')!;
    if (call.callee?.kind !== 'closure') throw Error('Missing known closure');
    call.callee = { ...call.callee, function: 'forged' };
    expect(() => verifyConcreteProgram(c)).toThrow('Call callee provenance changed');
});

it('hashes in proportion to the number of modules', () => {
    /** The number of characters `run` hashes. All hashing encodes its text first. */
    const hashedBy = <T>(run: () => T): { value: T; length: number } => {
        let length = 0;
        const encode = TextEncoder.prototype.encode;
        const spy = spyOn(TextEncoder.prototype, 'encode').mockImplementation(function (
            this: TextEncoder,
            text?: string,
        ) {
            length += text?.length ?? 0;
            return encode.call(this, text);
        });
        try {
            return { value: run(), length };
        } finally {
            spy.mockRestore();
        }
    };
    const work = (n: number) => {
        // Names of one width keep every module the same size.
        const names = Array.from({ length: n }, (_, k) => `M${k + 10}`);
        const files = Object.fromEntries(
            names.map((name) => [
                `/app/${name}.lm`,
                `type ${name} = [Leaf(Int), Node(${name}, ${name})]
impl ${name} {
    fn apply(f, x) { f(x) }
    fn sum(t) { match t {
        ${name}.Leaf(v) -> ${name}.apply(fn (y) { y + 1 }, v)
        ${name}.Node(l, r) -> ${name}.sum(l) + ${name}.sum(r)
    } }
}`,
            ]),
        );
        const program = checkSource(
            [
                ...names.map((name) => `import ${name}`),
                names.map((name) => `${name}.sum(${name}.Leaf(1))`).join(' + '),
            ].join('\n'),
            moduleOptions(files),
        );
        const semantic = specializeProgram(program, target, [
            { unit: program.units.at(-1)!.id, arguments: [] },
        ]);
        const analysis = inferRepresentations(semantic);
        const lowered = hashedBy(() => lowerConcreteProgram(semantic, analysis));
        const verified = hashedBy(() => verifyConcreteProgram(lowered.value));
        // Under `LAMINAR_VERIFY_IR` lowering also verifies its output, which `lower` includes.
        return { lower: lowered.length, verify: verified.length, code: lowered.value.code.length };
    };
    const small = work(8),
        large = work(16);
    // The program itself doubles: the entry is the one piece of code no module adds.
    expect(large.code - 1).toBe(2 * (small.code - 1));
    for (const stage of ['lower', 'verify'] as const) {
        expect(small[stage]).toBeGreaterThan(0);
        expect(large[stage] / small[stage]).toBeLessThan(2.2);
    }
});

it('independently rejects the graph key of another program', () => {
    const p = JSON.parse(JSON.stringify(compile('1'))) as ConcreteProgram;
    p.graphKey = compile('fn id(mut x) x\nid(1)').graphKey;
    expect(() => verifyConcreteProgram(p)).toThrow('Concrete graph cache identity mismatch');
});
