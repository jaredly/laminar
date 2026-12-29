import { expect, test } from 'bun:test';
import { compileLeanSource, MemoryModuleHost } from '../src/compiler-core.ts';
import { emitLean } from '../src/backends/lean/emit.ts';
import { declarationIdentity, definitionIdentity } from '../src/frontend/identity.ts';
import type { LinearProgram, LinearType } from '../src/linear-ir/linear-ir.ts';

test('Lean extracts a recursive shared-input checker without a runnable entry', async () => {
    const checker = await Bun.file(
        new URL('../examples/lean-checker/checker.lm', import.meta.url),
    ).text();
    const source = checker + '\nfn count(): Int { 1 }';
    const code = compileLeanSource(source, 'infer');
    expect(code).toContain('inductive «Expr» where');
    expect(code).toContain('def «addTypes»');
    expect(code).toContain('def «infer»');
    expect(code.match(/Generated\.«infer» v\d+/g)).toHaveLength(2);
    expect(code).not.toContain('count');
    expect(compileLeanSource(source, 'infer')).toBe(code);
});

test('Lean extraction rejects unsupported types in reachable code at the Laminar source', () => {
    const source = 'fn count(): Int { 1 }\nfn check(): Bool {\n    let _ = count()\n    true\n}';
    try {
        compileLeanSource(source, 'check');
    } catch (error) {
        expect(error).toMatchObject({ code: 'unsupported-lean', location: { line: 3 } });
        return;
    }
    throw new Error('Expected Lean extraction to fail on the integer result');
});

test('Lean extraction always rejects Laminar type errors', () => {
    expect(() =>
        compileLeanSource('fn check(): Bool { 1 }', 'check', { typeErrors: 'defer' }),
    ).toThrow();
});

test('Lean only schedules definitions reached from the selected root', () => {
    const source = 'const unused = true\nfn select(value: Bool): Bool { value }';
    const code = compileLeanSource(source, 'select');
    expect(code).toContain('def «select»');
    expect(code).not.toContain('«unused»');
});

test('Lean retains imported module identities and dependencies passed as function values', () => {
    const source = `import Left
import Right
fn invoke(f: (Bool) => Bool, value: Bool): Bool { f(value) }
fn select(value: Bool): (Bool, Bool) { (invoke(Left.same, value), invoke(Right.same, value)) }`;
    const host = new MemoryModuleHost({
        '/app~lean/Left.lm':
            'type Left = [Tag]\nimpl Left { fn same(value: Bool): Bool { value } }',
        '/app~lean/Right.lm':
            'type Right = [Tag]\nimpl Right { fn same(value: Bool): Bool { false } }',
    });
    const code = compileLeanSource(source, 'select', {
        host,
        source: { id: '/app~lean/main.lm', path: '/app~lean/main.lm' },
    });
    expect(code).toMatch(/def Imports\.M[0-9a-f_]+\.«Left»\.«same»/);
    expect(code).toMatch(/def Imports\.M[0-9a-f_]+\.«Right»\.«same»/);
    expect(code).toMatch(/Generated\.«invoke» Generated\.Imports\.M[0-9a-f_]+\.«Left»\.«same»/);
    expect(code).toMatch(/Generated\.«invoke» Generated\.Imports\.M[0-9a-f_]+\.«Right»\.«same»/);
});

test.each([
    ['native `==`', 'fn check(value: Bool): Bool {\n    value == true\n}', 2],
    ['native `panic`', 'fn check(): Bool {\n    panic("stop")\n}', 2],
])('Lean rejects reachable %s at the Laminar source', (message, source, line) => {
    expect(() => compileLeanSource(source, 'check')).toThrow(
        expect.objectContaining({
            code: 'unsupported-lean',
            message: expect.stringContaining(message),
            location: expect.objectContaining({ line }),
        }),
    );
});

test('Lean rejects a reachable Linear IR trap at its origin', () => {
    const type: LinearType = { tag: 'con', name: 'Bool', args: [] };
    const result = { id: 'result', hint: 'result', type };
    const program: LinearProgram = {
        functions: [
            {
                name: 'check',
                definition: definitionIdentity('unit', declarationIdentity('source', ['check'])),
                origin: 'function-node',
                params: [],
                signature: { tag: 'fn', args: [], result: type },
                body: {
                    statements: [
                        {
                            op: 'let',
                            origin: 'trap-node',
                            pattern: { kind: 'bind', var: result },
                            value: {
                                op: 'trap',
                                type,
                                diagnostic: { code: 'test', message: 'trap' },
                            },
                        },
                    ],
                    result,
                },
            },
        ],
        units: [],
    };
    expect(() => emitLean(program, 'source', 'check', 'function-node')).toThrow(
        expect.objectContaining({ code: 'unsupported-lean', node: 'trap-node' }),
    );
});

test('Lean distinguishes a closed error row from same-named source constructors', () => {
    const source = `type Outcome = [Ok(Bool), Raised]
fn choose(fail: Bool, first: Bool): Outcome {
    if fail {
        if first { throw First(true) } else { throw Second }
    } else { Outcome.Ok(false) }
}
fn detect(fail: Bool, first: Bool): Outcome {
    try { choose(fail, first) } catch {
        First(value) -> Outcome.Ok(value)
        Second -> Outcome.Raised
    }
}`;
    const code = compileLeanSource(source, 'detect');
    expect(code).toContain('Generated.«Outcome».«Ok»');
    expect(code).toContain('Generated.«Outcome».«Raised»');
    expect(code).toContain('Generated.«$Outcome».ok');
    expect(code).toContain('Generated.«$Outcome».raised');
    expect(code).toContain('«First»');
    expect(code).toContain('«Second»');
});

test('Lean extracts the todo edit with strings, Option and nominal record destructuring', async () => {
    const item = await Bun.file(new URL('../examples/state/Item.lm', import.meta.url)).text();
    const code = compileLeanSource(item, 'Item.Edit.apply');
    expect(code).toContain('def «Item».«Edit».«apply»');
    expect(code).toContain('_root_.String');
    expect(code).toContain('_root_.BEq.beq');
    expect(code).toContain('_root_.Option.some');
    expect(code).toContain('_root_.Option.none');
    expect(code).toContain('Generated.«Item».«mk»');
});

const loops = await Bun.file(new URL('../examples/lean-checker/loops.lm', import.meta.url)).text();
/** The body of one definition in emitted Lean. */
const definition = (code: string, name: string): string =>
    code.split('\n\n').find((part) => part.startsWith(`def ${name} `)) ??
    `no definition of ${name}`;

test('Lean makes a loop over a list a function that recurses on its tail', () => {
    const code = compileLeanSource(loops, 'anyInList');
    expect(definition(code, '«anyInList$loop1»')).toBe(
        `def «anyInList$loop1» (v0 : (_root_.List _root_.Bool)) (v1 : _root_.Bool) : _root_.Bool :=
  match v0 with
  | _root_.List.nil =>
    v1
  | (_root_.List.cons v2 v3) =>
    match v2 with
    | true =>
      Generated.«anyInList$loop1» v3 true
    | false =>
      Generated.«anyInList$loop1» v3 v1`,
    );
    expect(definition(code, '«anyInList»')).toContain('Generated.«anyInList$loop1» v0 v1');
    expect(code).not.toContain('partial_fixpoint');
});

test('a loop that takes a list apart, moves out of it or writes to it still recurses on its tail', () => {
    const owned = `fn last(mut values: List((Bool, String))): String {
    let mut kept = ""
    for mut (use, text) in values { if use { kept = text } else { () } }
    kept
}`;
    expect(definition(compileLeanSource(owned, 'last'), '«last$loop1»')).toContain(
        `  | (_root_.List.cons (v3, v4) v5) =>
    match v3 with
    | true =>
      Generated.«last$loop1» v4 v5
    | false =>
      Generated.«last$loop1» v0 v5`,
    );
    const written = `fn negate(mut values: List(Bool)): List(Bool) {
    for mut ~value in ~values { value = if value { false } else { true } }
    values
}`;
    expect(definition(compileLeanSource(written, 'negate'), '«negate$loop1»')).toContain(
        `      let v3 : (_root_.List _root_.Bool) := Generated.«negate$loop1» v2
      _root_.List.cons false v3`,
    );
});

test('a loop that throws gives back the element it had and the ones it did not reach', () => {
    const source = `fn check(mut ~values: mut ~List(Bool)) {
    for mut ~value in ~values {
        if dup(~value) { throw Found } else { value = true }
    }
}
fn checked(mut values: List(Bool)): List(Bool) {
    try { check(~values) } catch { Found -> () }
    values
}`;
    const code = definition(compileLeanSource(source, 'checked'), '«check$loop1»');
    expect(code).toMatch(/\.raised \((v\d+), _root_\.List\.cons v\d+ v2\)$/m);
    // Without the parentheses Lean reads the constructor and its two parts as three arguments.
    expect(code).toMatch(/\.ok \(_root_\.List\.cons v\d+ v\d+\)$/m);
    expect(code).not.toMatch(/\.(ok|raised) _root_\.List\.cons/);
});

test('a loop over a type that is a variable has the type parameters it names, and no others', () => {
    const source = `fn has(values: List(a), wanted: a, other: b): (Bool, b) {
    let mut found = false
    for value in values { found = found || value == wanted }
    (found, other)
}`;
    const code = compileLeanSource(source, 'has');
    expect(code).toContain('def «has$loop1» {T0 : Type} [_root_.BEq T0] (');
    expect(code).toContain('def «has» {T0 T1 : Type} [_root_.BEq T0] (');
    // The walker is generic in its errors too, which Lean could not tell from a call.
    expect(compileLeanSource(loops, 'anyInTree')).toContain(
        'def «Tree».«walkShared» {T0 T2 T3 : Type} (',
    );
});

test('a walker that recurses on what it matched is a plain Lean definition', () => {
    const code = compileLeanSource(loops, 'anyInTree');
    expect(code).not.toContain('Option');
    expect(code).not.toContain('partial_fixpoint');
});

test('a walker that Lean cannot see to end gives an `Option`, and so does what calls it', () => {
    const code = compileLeanSource(loops, 'anyOnStack');
    const walker = definition(code, '«Stack».«walkShared»');
    expect(walker).toContain(': (_root_.Option (_root_.Prod _root_.Unit (_root_.Prod T0 T2))) :=');
    expect(walker).toMatch(/\(Generated\.«Stack»\.«walkShared» v15 v12 v13 v3\) >>= fun \(/);
    expect(walker).toEndWith('\npartial_fixpoint');
    const caller = definition(code, '«anyOnStack»');
    expect(caller).toContain(': (_root_.Option _root_.Bool) :=');
    expect(caller).not.toContain('partial_fixpoint');

    // A loop in turn, whose own passes are plain to see.
    const each = compileLeanSource(
        `${loops}
fn anyOf(stacks: List(Stack)): Bool {
    let mut found = false
    for stack in stacks { if anyOnStack(stack) { found = true } else { () } }
    found
}`,
        'anyOf',
    );
    const helper = definition(each, '«anyOf$loop1»');
    expect(helper).toContain(': (_root_.Option _root_.Bool) :=');
    expect(helper).toContain('_root_.Option.some v1');
    expect(helper).not.toContain('partial_fixpoint');
});

test('a walker that loops over the parts below it is mutual with the helper of that loop', () => {
    const rose = `type Rose = [Rose(Bool, List(Rose))]
impl Rose {
    fn walkShared(rose: Rose, mut ~env, ~view, visit) {
        let Rose.Rose(value, below) = rose
        visit(value, ~env, ~view)
        for part in below { walkShared(part, ~env, ~view, visit) }
    }
}
fn any(rose: Rose): Bool {
    let mut found = false
    for value in rose { found = found || value }
    found
}`;
    const code = compileLeanSource(rose, 'any');
    expect(code).toMatch(
        /\nmutual\n\ndef «Rose»\.«walkShared\$loop1» [^]*\n\ndef «Rose»\.«walkShared» [^]*\n\nend\n/,
    );
    expect(definition(code, '«Rose».«walkShared»')).toContain(
        'let (Generated.«Rose».«Rose» v4 v5) := v0',
    );
    expect(code).not.toContain('partial_fixpoint');
});

test('Lean refuses a function value whose call it cannot see to end', () => {
    const source = `${loops}
fn both(stack: Stack, other: Stack): Bool {
    let mut found = false
    for value in stack { found = anyOnStack(other) }
    found
}`;
    expect(() => compileLeanSource(source, 'both')).toThrow(
        expect.objectContaining({
            code: 'unsupported-lean',
            message: expect.stringContaining('a function value whose call Lean cannot see to end'),
        }),
    );
});

test.each([
    [
        'Int',
        `fn count(): Bool {
    let mut some = false
    for i in 0..3 { some = true }
    some
}`,
        3,
    ],
    [
        'Vector',
        `fn count(values: Vector(Bool)): Bool {
    let mut some = false
    for value in values { some = value }
    some
}`,
        1,
    ],
])('Lean rejects a loop by its type, `%s`, which it does not have', (type, source, line) => {
    expect(() => compileLeanSource(source, 'count')).toThrow(
        expect.objectContaining({
            code: 'unsupported-lean',
            message: expect.stringContaining(`the value type \`${type}\``),
            location: expect.objectContaining({ line }),
        }),
    );
});
