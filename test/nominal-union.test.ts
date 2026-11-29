/**
 * `type Name := [...]`, a type of its own wrapping a union: docs/plans/one-kind-of-union-plan.md.
 * Run on every selected backend (`LAMINAR_BACKENDS=reference,native,go`).
 */
import { describe, expect, it } from 'bun:test';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import { isTypeDecl, type Decl, type FileItem } from '../src/frontend/ast.ts';
import { Checker } from '../src/frontend/check.ts';
import { TypeDiagnostic, printScheme } from '../src/frontend/types.ts';
import { dualMode } from '../src/frontend/mode.ts';
import { deriveNominalLayoutDefinitions } from '../src/concrete-ir/layout-definitions.ts';
import { typedProgram } from './backend/typed-program.ts';
import { backendAvailable, expectRun, selectedBackends } from './backend/backends.ts';
import { nominalUnionSamples } from './backend/nominal-union-samples.ts';

const parseFile = (source: string): FileItem[] =>
    readLines(source).nodes.map((node) => {
        const parsed = grammar.parse<FileItem>('FileItem', node);
        if (parsed.type === 'failure') throw new Error(`Parse failed: ${source}`);
        return parsed.value;
    });
const checkAll = (source: string, checker = new Checker()) => {
    let last = '',
        declaration: Decl | undefined;
    for (const item of parseFile(source)) {
        if (item.type === 'decl') declaration = item;
        else if (isTypeDecl(item)) checker.addType(item);
        else {
            const checked = checker.check(item, declaration);
            declaration = undefined;
            last = printScheme(checked.scheme, checker.policy.linearTypes);
            if (item.type === 'fn' && item.name) checker.publish(checked);
        }
    }
    return last;
};
const typeOf = (source: string) => checkAll(source);
const dualTypeOf = (source: string) =>
    checkAll(source, new Checker(undefined, undefined, undefined, dualMode));
const failure = (source: string, check: (source: string) => unknown = typeOf) => {
    try {
        check(source);
    } catch (e) {
        if (e instanceof TypeDiagnostic) return e;
        throw e;
    }
    throw new Error(`Expected a diagnostic for\n${source}`);
};
const code = (source: string, check?: (source: string) => unknown) => failure(source, check).code;

const tree = 'type Tree := [Leaf, Node(Tree, Int, Tree)]\n';
const total = `fn total(t) {
    match t {
        Tree.Leaf -> 0
        Tree.Node(l, n, r) -> total(l) + n + total(r)
    }
}`;
const color = 'type Color := [Red, Green, Blue]\n';

describe('declaring', () => {
    it('takes a union that spans lines, with or without commas', () => {
        for (const backing of ['[\n    A,\n    B(Int),\n]', '[\n    A\n    B(Int)\n]'])
            expect(typeOf(`type T := ${backing}\nT.B(1)`)).toBe('T');
    });
    it('infers the type of a function over a recursive type from a qualified pattern', () => {
        expect(typeOf(`${tree}${total}`)).toBe('(Tree) => Int');
        expect(dualTypeOf(`${tree}${total}`)).toBe('(Tree) => mut Int');
    });
    it('keeps recursion to nominal types', () => {
        expect(code('type Loop = [End, Next(Loop)]')).toBe('unknown-type');
        expect(
            code(`fn f(x) {
    match x {
        Next(inner) -> f(inner)
        End -> 0
    }
}`),
        ).toBe('infinite-type');
    });
    it('refuses recursion that changes the parameters', () => {
        expect(code('type T(a) := [Leaf, Node(T((a, a)))]')).toBe('changing-type-recursion');
        expect(code('type T(a, b) := [Leaf, Node(T(b, a))]')).toBe('changing-type-recursion');
        expect(typeOf('type T(a) := [Leaf, Node(List(T(a)), a)]\nT.Leaf')).toBe('T(a)');
    });
    it('refuses what is open', () => {
        expect(code('type T := [A(Int), B([C, ..._])]')).toBe('unknown-type');
        expect(code('type T(r) := [A, ...r]')).toBe('open-union-in-union');
        expect(code('type T(r) := [A({x: Int, ...r})]')).toBe('open-record-in-union');
        // A parameter may stand for a whole union.
        expect(typeOf('type T(a) := [Hold(a)]\nT.Hold(Red)')).toBe('T([Red, ...a])');
    });
    it('refuses a backing type that is no union', () => {
        expect(code('type T := []')).toBe('unsupported-backing');
    });
    it('resolves an alias where the type is declared', () => {
        const source = `type Mode = [Fast, Slow]
type Job := [Run(Mode)]
`;
        expect(typeOf(`${source}Job.Run(Fast)`)).toBe('Job');
        expect(code(`${source}Job.Run(Medium)`)).toBe('type-mismatch');
    });
    it('keeps the declared order, an alias in it counting where it is named', () => {
        const p = typedProgram(`type Rest = [Zed, Alpha]
type T := [Mid, Zulu, ...Rest]
T.Mid`);
        const layout = deriveNominalLayoutDefinitions(p.imports).find((d) => d.name === 'T')!;
        expect(layout.fields.map((f) => f.name)).toEqual(['Mid', 'Zulu', 'Zed', 'Alpha']);
    });
});

describe('building and matching', () => {
    it('gives each type its own tags', () => {
        const two = 'type A := [Leaf(Int)]\ntype B := [Leaf(Bool)]\n';
        expect(typeOf(`${two}(A.Leaf(1), B.Leaf(true), Leaf("x"))`)).toBe(
            '(A, B, [Leaf(String), ...a])',
        );
    });
    it('keeps a bare tag structural', () => {
        expect(typeOf(`${color}Red`)).toBe('[Red, ...a]');
    });
    it('says which tags a type has', () => {
        const error = failure(`${color}Color.Gren`);
        expect(error.code).toBe('unknown-constructor');
        expect(error.message).toBe(
            'Color has no case Gren; it has Red, Green, Blue. Did you mean Green?',
        );
        expect(code(`${color}Colour.Red`)).toBe('unknown-type');
    });
    it('checks what a case holds', () => {
        expect(code(`${tree}Tree.Node(Tree.Leaf, true, Tree.Leaf)`)).toBe('type-mismatch');
        expect(code(`${tree}Tree.Node(Tree.Leaf)`)).toBe('arity-mismatch');
    });
    it('cannot be thrown', () => {
        expect(code(`${color}fn f() { throw Color.Red }`)).toBe('throw-not-union');
    });
    it('compares and prints as itself', () => {
        expect(typeOf(`${color}Color.Red == Color.Green`)).toBe('Bool');
        expect(code('type F := [F(() => Int)]\nF.F(fn () 1) == F.F(fn () 2)')).toBe(
            'not-comparable',
        );
        // Deep in a recursive type too.
        expect(
            code(`type F := [Done, Step(F, () => Int)]
F.Done == F.Done`),
        ).toBe('not-comparable');
    });
});

describe('exhaustiveness', () => {
    it('needs every case', () => {
        const error = failure(`${color}fn f(c) {
    match c {
        Color.Red -> 1
        Color.Green -> 2
    }
}`);
        expect(error.code).toBe('non-exhaustive-match');
        expect(error.message).toContain('does not handle Blue of Color');
    });
    it('judges each position on its own', () => {
        expect(
            code(`${color}type Box := [Box(Color)]
fn f(b) {
    match b {
        Box.Box(Color.Red) -> 1
    }
}`),
        ).toBe('non-exhaustive-match');
    });
    it('needs it of a `let` too', () => {
        expect(code(`${color}fn f(c) {\n    let Color.Red = c\n    1\n}`)).toBe(
            'non-exhaustive-match',
        );
    });
    it('keeps the type under a plain catch-all', () => {
        expect(
            typeOf(`${color}fn f(c) {
    match c {
        Color.Red -> Color.Green
        other -> other
    }
}`),
        ).toBe('(Color) => Color');
    });
});

describe('lenses', () => {
    const wrap = 'type W := [W(Int)]\n';
    const two = 'type W := [W(Int), Other]\n';
    const reset = `fn reset(~w) {
    w := W.W(0)
}
fn go(n) {
    let a = n
    reset(~W.W(a))
    a
}`;
    it('replaces the whole value only where there is one case', () => {
        expect(typeOf(`${wrap}${reset}`)).toBe('(Int) => Int');
        expect(code(`${two}${reset}`)).toBe('replaceable-mismatch');
    });
    it('changes a payload type through a borrowed match only through a parameter', () => {
        const source = `fn set(~c) {
    match ~c {
        C.Full(v) -> v := "x"
        C.Void(n) -> ()
    }
}`;
        expect(() => typeOf(`type C(a) := [Full(a), Void(Int)]\n${source}`)).not.toThrow();
        expect(code(`type C := [Full(Int), Void(Int)]\n${source}`)).toBe('type-mismatch');
    });
});

describe('linear', () => {
    const conn = 'type linear Conn := [Conn(Int)]\n';
    it('is declared on the type', () => {
        expect(code(`${conn}type Pool := [Empty, Held(Conn, Pool)]`, dualTypeOf)).toBe(
            'linear-field',
        );
        expect(() =>
            dualTypeOf(`${conn}type linear Pool := [Empty, Held(Conn, Pool)]`),
        ).not.toThrow();
    });
    it('may not be dropped or copied, however deep it is', () => {
        const pool = 'type linear Pool := [Empty, Held(Int, Pool)]\n';
        const f = (body: string) => `${pool}f :: (mut Pool) => mut Int\nfn f(mut p) {\n    ${body}\n}`;
        expect(code(f('0'), dualTypeOf)).toBe('linear-unconsumed');
        expect(code(f('let mut q = dup(~p)\n    0'), dualTypeOf)).toBe('dup-linear');
    });
});

describe('IR identity', () => {
    it('names a constructor by its type and tag', () => {
        const p = typedProgram('type A := [Leaf]\ntype B := [Leaf]\n(A.Leaf, B.Leaf)');
        expect(p.imports.map((i) => i.definition).filter((d) => d.endsWith('/Leaf'))).toEqual([
            'constructor/A/Leaf',
            'constructor/B/Leaf',
        ]);
    });
});

for (const backend of selectedBackends())
    describe.skipIf(!backendAvailable(backend))(`nominal unions on ${backend}`, () => {
        for (const sample of nominalUnionSamples)
            it(sample.name, () => expectRun(backend, sample.source, sample), 120_000);
    });
