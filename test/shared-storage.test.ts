import { executionEnabled, expectRun } from './backend/backends.ts';
import { checkedEntry, successfulValue } from './backend/checked-entry.ts';
import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    CompileError,
    buildCompiled,
    checkSource,
    compileSource,
} from './backend/checked-source.ts';
import { detectTarget } from '../src/backend/host.ts';
import { goTarget } from '../src/backend/target.ts';
import { compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { cTestTarget } from './backend/test-target.ts';
import { verifyConcreteProgram } from '../src/concrete-ir/verify-concrete.ts';
import type { ConcreteProgram } from '../src/concrete-ir/concrete-ir.ts';

const compile = (source: string, optimize = false): ConcreteProgram => {
    const p = checkSource(checkedEntry(source));
    return compileConcreteProgram(
        p,
        cTestTarget('test'),
        [{ unit: p.units.at(-1)!.id, arguments: [] }],
        { optimization: { optimize } },
    );
};
const clone = (c: ConcreteProgram): ConcreteProgram => JSON.parse(JSON.stringify(c));
type Node = Record<string, unknown>;
const visit = (v: unknown, f: (n: Node) => void): void => {
    if (Array.isArray(v)) v.forEach((x) => visit(x, f));
    else if (v && typeof v === 'object') {
        f(v as Node);
        Object.values(v).forEach((x) => visit(x, f));
    }
};
const sharedOutputs = (c: ConcreteProgram) => {
    const found: Node[] = [];
    visit(c.code, (n) => {
        const out = n.out as { type?: { mode?: string } } | undefined;
        if (out?.type?.mode === 'shared') found.push(n);
    });
    return found;
};

it('flags the read of a plain binding as a shared read', () => {
    const c = compile('{let p = (1, 2)\n (p, p)}');
    verifyConcreteProgram(clone(c));
    const reads = sharedOutputs(c).filter((n) => n.op === 'invoke');
    expect(reads.length).toBe(2);
    expect(reads.every((n) => n.share === true)).toBe(true);
});

it('canonical copy reads retain shared output modes after optimization', () => {
    const c = compile('{let p = (1, 2)\n (p, p)}', true);
    verifyConcreteProgram(clone(c));
    expect(sharedOutputs(c).filter((n) => n.op === 'copy-read')).toHaveLength(2);
});

it('does not flag an explicit dup, whose result is owned', () => {
    const c = compile('{let p = (1, 2)\n let mut m = dup(p)\n m}');
    verifyConcreteProgram(clone(c));
    const dups = sharedOutputs(c).filter((n) => n.op === 'invoke' && n.share !== true);
    expect(dups).toEqual([]);
});

/** Make a value owned everywhere it is recorded, so the program stays self-consistent. */
const makeOwned = (c: ConcreteProgram, id: string): void =>
    visit(c, (n) => {
        const out = n.out as { id?: string; type?: { mode?: string } } | undefined;
        if (out?.id === id) delete out.type?.mode;
    });

it('rejects a shared read whose result is not shared', () => {
    const c = clone(compile('{let p = (1, 2)\n (p, p)}'));
    const read = sharedOutputs(c).find((n) => n.op === 'invoke')!;
    makeOwned(c, (read.out as { id: string }).id);
    expect(() => verifyConcreteProgram(c)).toThrow('shared read must produce a shared value');
});

it('rejects an owned aggregate that holds a shared value', () => {
    const c = clone(compile('{let p = (1, 2)\n (p, p)}'));
    const holder = sharedOutputs(c).find((n) => n.op === 'tuple')!;
    makeOwned(c, (holder.out as { id: string }).id);
    expect(() => verifyConcreteProgram(c)).toThrow('aggregate holding a shared value');
});

it('rejects assigning a shared value into mut storage in the checker', () => {
    const code = (source: string) => {
        try {
            checkSource(checkedEntry(source));
        } catch (e) {
            if (e instanceof CompileError) return e.code;
            throw e;
        }
        return 'ok';
    };
    expect(code('{let p = "a"\n let mut x = "b"\n x := p\n x}')).toBe('shared-into-mut');
    expect(code('{let p = (1, 2)\n let mut x = (0, 0)\n x := dup(p)\n x}')).toBe('ok');
});

/** The go-chat README's recursive aggregate: a record payload holds a shared recursive value. */
const recursiveAggregate = `type J = [T(String), O(List(J.Member))]
impl J { type Member = {key: String, value: J} }
fn object(tag: String): J { J.O([{key: "tag", value: J.T(tag)}]) }
fn render(j: J): String {
    match j {
        J.T(text) -> "T(\${text})"
        J.O([member, ...rest]) -> "O(\${member.key}=\${render(member.value)})"
        J.O([]) -> "O()"
    }
}
`;
const aggregateDiscard = `${recursiveAggregate}{
    object("a")
    ()
}`;
const aggregateRender = `${recursiveAggregate}{
    render(object("a"))
}`;

for (const [name, target] of [
    ['C', cTestTarget('test')],
    ['Go', goTarget('test')],
] as const)
    for (const optimize of [false, true])
        it(`keeps the recursive aggregate payload shared on ${name} (optimized=${optimize})`, () => {
            const compiled = compileSource(aggregateDiscard, {
                target,
                optimization: { optimize },
            });
            const concrete = clone(compiled.concrete());
            verifyConcreteProgram(concrete);
            const payload = concrete.layouts.find(
                (layout) =>
                    layout.kind === 'record' &&
                    layout.origin.kind === 'data' &&
                    layout.origin.type.tag === 'tuple' &&
                    layout.origin.type.items.length === 2 &&
                    layout.origin.type.items[0]?.tag === 'con' &&
                    layout.origin.type.items[0].name === 'String',
            );
            expect(payload).toBeDefined();
            if (!payload) return;
            const outputs = new Map<string, { tag?: string; mode?: string }>();
            const tuples: Node[] = [];
            visit(concrete.code, (node) => {
                const out = node.out as
                    | { id?: string; type?: { tag?: string; mode?: string }; layout?: string }
                    | undefined;
                if (out?.id && out.type) outputs.set(out.id, out.type);
                if (node.op === 'tuple' && out?.layout === payload.id) tuples.push(node);
            });
            expect(tuples).toHaveLength(1);
            const tuple = tuples[0]!;
            expect(tuple.out).toMatchObject({
                type: { tag: 'plain', mode: 'shared' },
                layout: payload.id,
            });
            // The payload is the checked record pair: a plain key and the shared wrapped value.
            expect((tuple.items as string[]).map((id) => outputs.get(id)?.mode)).toEqual([
                undefined,
                'shared',
            ]);
            // The read-only parameter is lent to the function rather than copied.
            if (!optimize) {
                const second = payload.fields[1]!;
                expect(second.kind).toBe('value');
                if (second.kind !== 'value') return;
                const borrowed = concrete.abis.find(
                    (abi) => abi.result === second.layout && abi.borrowed?.includes(0),
                );
                expect(borrowed).toBeDefined();
                if (!borrowed) return;
                expect(concrete.layouts.find((l) => l.id === borrowed.arguments[0])?.kind).toBe(
                    'string',
                );
            }
        });

it('does not mark an owned nominal record payload shared', () => {
    const source = `type Box = []
impl Box { type Item = {key: String, value: String} }
fn make(): Box.Item { {key: "a", value: "b"} }
{ make() }
`;
    for (const target of [cTestTarget('test'), goTarget('test')]) {
        const compiled = compileSource(source, {
            target,
            optimization: { optimize: false },
        });
        const concrete = clone(compiled.concrete());
        verifyConcreteProgram(concrete);
        const aggregates: Node[] = [];
        visit(concrete.code, (node) => {
            const out = node.out as { type?: { tag?: string; mode?: string } } | undefined;
            if ((node.op === 'tuple' || node.op === 'construct') && out?.type?.tag === 'plain')
                aggregates.push(node);
        });
        expect(aggregates.length).toBeGreaterThan(0);
        expect(
            aggregates.some(
                (node) => (node.out as { type?: { mode?: string } }).type?.mode === 'shared',
            ),
        ).toBe(false);
    }
});

it('renders the recursive shared aggregate the same on reference, generic TS and direct Wasm', async () => {
    for (const backend of ['reference', 'ts', 'wasm'] as const)
        await expectRun(backend, aggregateRender, { expected: 'O(tag=T(a))' });
}, 60000);

for (const name of ['native', 'go'] as const)
    (executionEnabled(name) ? it : it.skip)(
        `renders the recursive shared aggregate on ${name}`,
        () => expectRun(name, aggregateRender, { expected: 'O(tag=T(a))' }),
        60000,
    );

// Building needs the toolchains; opt in with LAMINAR_EXEC=1.
const execute = (source: string, name: 'native' | 'go'): string => {
    const target = detectTarget(name);
    const compiled = compileSource(checkedEntry(source), { target });
    const directory = mkdtempSync(join(tmpdir(), 'laminar-shared-'));
    try {
        const { command, args } = buildCompiled(compiled, target, {
            directory,
            sanitize: name === 'native',
        });
        const run = spawnSync(command, args, { encoding: 'utf8' });
        if (run.status !== 0) throw new Error(run.stderr);
        return JSON.stringify(successfulValue(JSON.parse(run.stdout)));
    } finally {
        rmSync(directory, { recursive: true });
    }
};
const tree = `type Tree = [Leaf(Float), Node(Tree, Tree)]
fn sum(t) {
    match t {
        Tree.Leaf(n) -> n
        Node(l, r) -> sum(l) + sum(r)
    }
}
`;
for (const name of ['native', 'go'] as const)
    (executionEnabled(name) ? it : it.skip)(
        `shares a tree between two readers on ${name}`,
        () => {
            const out = execute(
                `${tree}{let t = Tree.Node(Node(Leaf(1), Leaf(2)), Leaf(3))\n sum(t) + sum(t)}`,
                name,
            );
            expect(out.trim()).toBe('12');
            const copy = execute(
                `${tree}{let t = Tree.Node(Leaf(1), Leaf(2))\n let mut m = dup(t)\n (sum(m), sum(t))}`,
                name,
            );
            expect(copy.trim()).toBe('[3,3]');
        },
        60000,
    );

for (const name of ['native', 'go'] as const)
    (executionEnabled(name) ? it : it.skip)(
        `balances shared strings, vectors and returned shares on ${name}`,
        () => {
            expect(execute('{let s = "ab"\n let v = [:1, 2:]\n (s, s, v, v)}', name).trim()).toBe(
                '["ab","ab",[1,2],[1,2]]',
            );
            expect(
                execute(
                    `${tree}fn id(x) {x}\n{let t = Tree.Node(Leaf(4), Leaf(5))\n sum(id(t)) + sum(id(Tree.Node(Leaf(1), Leaf(2))))}`,
                    name,
                ).trim(),
            ).toBe('12');
        },
        60000,
    );

const bump = `fn bump(mut ~xs) {
    match ~xs {
        [] -> ()
        [head, ...tail] -> {
            head = head + 1
            bump(~tail)
        }
    }
}
`;
for (const name of ['native', 'go'] as const)
    (executionEnabled(name) ? it : it.skip)(
        `updates an owned copy in place without touching the shared original on ${name}`,
        () => {
            const out = execute(
                `${bump}{let p = [1, 2, 3]\n let mut m = dup(p)\n bump(~m)\n (p, m)}`,
                name,
            );
            expect(out.trim()).toBe('[[1,2,3],[2,3,4]]');
        },
        60000,
    );

it('reads an element of a plain vector as a shared value', () => {
    const code = (source: string) => {
        try {
            checkSource(checkedEntry(source));
            return 'ok';
        } catch (error) {
            if (error instanceof CompileError) return error.code;
            throw error;
        }
    };
    const c = compile(checkedEntry('{let p = [:"a", "b":]\n (p[0], p[1])}'));
    verifyConcreteProgram(clone(c));
    expect(sharedOutputs(c).filter((n) => n.op === 'invoke' && n.share === true)).not.toEqual([]);
    expect(code('{let p = [:"a", "b":]\n let mut m = p[0]\n m}')).toBe('shared-into-mut');
    expect(code('{let p = [:"a", "b":]\n let mut m = dup(p[0])\n m}')).toBe('ok');
    expect(code('{let p = [:1, 2:]\n p[0] := 3\n p}')).toBe('plain-lens');
    expect(code('{let mut v = [:1, 2:]\n v[0]}')).toBe('index-value');
});

for (const name of ['native', 'go'] as const)
    (executionEnabled(name) ? it : it.skip)(
        `shares elements of plain vectors on ${name}`,
        () => {
            const out = execute(
                `fn first(b) {b[0]}
{
    let words = [:"a", "b":]
    let grid = [:[:1, 2:], [:3:]:]
    let i = 1
    let mut row = dup(grid[0])
    row[0] = 9
    (words[0], words[i], words[0], grid[1], grid[1], first(grid), row, grid[0])
}`,
                name,
            );
            expect(out.trim()).toBe('["a","b","a",[3],[3],[1,2],[9,2],[1,2]]');
        },
        60000,
    );
