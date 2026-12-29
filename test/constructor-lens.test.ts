import { isTypeDecl } from '../src/frontend/ast.ts';
import { describe, expect, it } from 'bun:test';
import { readLines } from '../parser-generator/lexer.ts';
import { grammar } from '../src/frontend/laminar-parser.ts';
import type { Decl, FlatItem } from '../src/frontend/ast.ts';
import { Checker } from '../src/frontend/check.ts';
import { TypeDiagnostic, printType } from '../src/frontend/types.ts';

// Step 3 of docs/done/scattered-constructor-lenses.md: constructor lenses are typed, and a
// constructor of lenses over a multi-constructor type is not replaceable as a whole.
// These tests check types and diagnostics only; lowering and execution are step 4.

const typeOf = (source: string): string => {
    const checker = new Checker();
    let last = '',
        declaration: Decl | undefined;
    for (const node of readLines(source).nodes) {
        const parsed = grammar.parse<FlatItem>('FileItem', node);
        if (parsed.type === 'failure') throw new Error(`Parse failed: ${source}`);
        const item = parsed.value;
        if (item.type === 'decl') declaration = item;
        else if (isTypeDecl(item)) checker.addType(item);
        else {
            const checked = checker.check(item, declaration);
            declaration = undefined;
            last = printType(checked.type);
            if (item.type === 'fn' && item.name) checker.publish(checked);
        }
    }
    return last;
};
const code = (source: string): string => {
    try {
        typeOf(source);
    } catch (e) {
        if (e instanceof TypeDiagnostic) return e.code;
        throw e;
    }
    throw new Error('Expected a diagnostic');
};

const find = `fn find(mut needle, mut ~lst) ~{
    match ~lst {
        [x, ...rest] -> {
            match (dup(~x) == dup(~needle)) {
                true -> {
                    Some(x)
                }
                false -> {
                    find(needle, ~rest)
                }
            }
        }
        [] -> {
            None
        }
    }
}
`;
const using = (body: string) => `${find}{
    let mut x = [1, 2, 3]
${body}
    x
}`;

describe('constructor lens types', () => {
    it('types a constructor of lenses as a non-replaceable lens', () => {
        expect(typeOf('fn pick(mut ~a) ~{Some(a)}')).toBe(
            '(arg1: mut a/b) => mut Option(a)/=Option(b) borrows [arg1]',
        );
    });
    it('types a nullary constructor with independent endpoints', () => {
        expect(typeOf('fn pick(mut ~a) ~{None}')).toBe(
            '(arg1: mut ~a) => mut Option(b)/=Option(c) borrows [arg1]',
        );
    });
    it('infers the recursive search through branches and a self-call', () => {
        expect(typeOf(find)).toBe(
            '(mut a, arg2: mut ~List(a)) => mut =Option(a) borrows [arg2]', // `==` compares any type
        );
    });
    it('leaves a single-constructor type replaceable', () => {
        const box = 'type Box(a) = [Box(a)]\nfn bx(mut ~a) ~{Box.Box(a)}\n';
        expect(typeOf(box)).toBe('(arg1: mut a/b) => mut Box(a)/Box(b) borrows [arg1]');
        expect(typeOf(`${box}{\n    let mut x = 1\n    bx(~x) := Box.Box(5)\n    x\n}`)).toBe(
            'Int',
        );
    });
    it('leaves ordinary lens functions unchanged', () => {
        expect(typeOf('fn id(mut ~x) ~x')).toBe('(arg1: mut a/b) => mut a/b borrows [arg1]');
    });
});

describe('matching a constructor lens', () => {
    it('accepts the motivating example and restores the list type', () => {
        expect(
            typeOf(
                using(`    match ~find(2, ~x) {
        Some(y) -> {
            y = 20
            ()
        }
        None -> ()
    }`),
            ),
        ).toBe('List(Int)');
    });
    it('rejects writing a different type through the field lens', () => {
        expect(
            code(
                using(`    match ~find(2, ~x) {
        Some(y) -> {
            y = "s"
            ()
        }
        None -> ()
    }`),
            ),
        ).toBe('type-mismatch');
    });
    it('keeps the owner borrowed while the field lens is live', () => {
        expect(
            code(
                using(`    match ~find(2, ~x) {
        Some(y) -> {
            x = []
            y = 1
            ()
        }
        None -> ()
    }`),
            ),
        ).toBe('use-while-borrowed');
    });
});

describe('what a constructor lens cannot do', () => {
    it('cannot be replaced as a whole', () => {
        expect(code(using('    find(1, ~x) := None'))).toBe('not-replaceable');
        expect(code(using('    find(1, ~x) := Some(3)'))).toBe('not-replaceable');
    });
    it('cannot be replaced as a whole through a tuple-pattern parameter', () => {
        expect(
            code('fn pair(mut ~(a, b)) ~{Some(a)}\n{ let mut p = (1, 2)\n pair(~p) := None\n p }'),
        ).toBe('not-replaceable');
    });
    it('can be bound by name, but the binding keeps the restriction', () => {
        const scoped = (inner: string) =>
            using(`    {
        let r = ~find(2, ~x)
${inner}
    }`);
        expect(typeOf(scoped('        ()'))).toBe('List(Int)');
        expect(code(scoped('        r := None'))).toBe('not-replaceable');
        expect(code(scoped('        let y = r\n        ()'))).toBe('not-replaceable');
        expect(typeOf(scoped('        dup(~r)'))).toBe('List(Int)');
        // An alias of the binding is restricted too.
        expect(code(scoped('        let q = ~r\n        q := None'))).toBe('not-replaceable');
    });
    it('can be matched through a binding', () => {
        expect(
            typeOf(
                using(`    {
        let r = ~find(2, ~x)
        match ~r {
            Some(y) -> {
                y = 20
                ()
            }
            None -> ()
        }
    }`),
            ),
        ).toBe('List(Int)');
    });
    it('keeps the owner borrowed while the binding is live', () => {
        expect(code(using('    let r = ~find(2, ~x)'))).toBe('use-while-borrowed');
    });
    it('can be read and forwarded through permission-polymorphic functions', () => {
        expect(typeOf('fn pick(mut ~a) ~{Some(a)}\n{\n let mut x = 1\n dup(~pick(~x))\n}')).toBe(
            'Option(Int)',
        );
        expect(
            typeOf(
                'fn pick(mut ~a) ~{Some(a)}\nfn id2(mut ~b) ~b\n{\n let mut x = 1\n {let r = ~id2(~pick(~x))\n ()}\n x\n}',
            ),
        ).toBe('Int');
        expect(
            code(
                'fn pick(mut ~a) ~{Some(a)}\nfn replace(mut ~b) {b := None}\n{let mut x = 1\n replace(~pick(~x))}',
            ),
        ).toBe('replaceable-mismatch');
    });
    it('cannot be a tuple item or a constructor field', () => {
        expect(code('fn f(mut ~a) ~{Some(Some(a))}')).toBe('not-replaceable');
        expect(code('fn f(mut ~a) ~(Some(a), None)')).toBe('not-replaceable');
    });
    it('joins a stored lens and a constructor lens with a fixed result', () => {
        expect(() =>
            typeOf(`fn mix(mut c, mut ~o) ~{
    match c {
        true -> {
            None
        }
        false -> {
            o
        }
    }
}`),
        ).not.toThrow();
    });
    it('joins two constructor lenses', () => {
        expect(
            typeOf(`fn mix(mut c, mut ~a) ~{
    match c {
        true -> {
            Some(a)
        }
        false -> {
            None
        }
    }
}`),
        ).toBe('(mut Bool, arg2: mut ~a) => mut =Option(a) borrows [arg2]');
    });
});

describe('non-replaceable lens annotations', () => {
    it('rejects a result annotated as non-replaceable when the body is a stored lens', () => {
        expect(code('r :: (mut ~Int) => mut =Int\nfn r(mut ~x) ~x')).toBe('replaceable-mismatch');
    });
    it('rejects a result annotated as replaceable when the body is a constructor lens', () => {
        expect(code('r :: (mut a/b) => mut c/d\nfn r(mut ~x) ~{Some(x)}')).toBe('type-mismatch');
    });
});
