/**
 * Constructor lenses in C (docs/done/scattered-constructor-lenses.md). A constructor lens is
 * a thin lens over a temporary that holds the value built from its field lenses; the
 * restoration callback checks the tag and writes each payload field back. Execution
 * cases run natively (ASan/UBSan at -O0, and -O2) when LAMINAR_EXEC is set.
 */
import { expect, it } from 'bun:test';
import { compileSource } from '../backend/checked-source.ts';
import { goTarget } from '@/src/backend/target.ts';
import { cTestTarget } from '@/test/backend/test-target.ts';
import { expectRun, executionEnabled } from '../backend/backends.ts';

const compile = (source: string) => compileSource(source, { target: cTestTarget('test') }).code;
const execute = executionEnabled('native') ? it : it.skip;
const body = (code: string, name: string) => {
    const start = code.search(new RegExp(`^\\S+ ${name}\\(void \\*environment[^;]*\\{$`, 'm'));
    return code.slice(start, code.indexOf('\n}\n', start));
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
const update = (list: string, needle: number, to: number) =>
    `${find}{
    let mut x = ${list}
    match ~find(${needle}, ~x) {
        Some(y) -> {
            y := ${to}
            ()
        }
        None -> ()
    }
    x
}`;
const pick = (body: string) => `fn pick(mut ~a) ~{Some(a)}
{
    let mut x = 1
${body}
    x
}`;

it('returns a constructor lens as a tag and field pointers', () => {
    const code = compile(
        pick('    match ~pick(~x) {\n        Some(y) -> ()\n        None -> ()\n    }'),
    );
    expect(code).toMatch(/struct Fields_Option_Int \{ uint32_t tag; int64_t \*v0;/);
    // The callee returns the tag and the address of the field: no temporary, no callback.
    const callee = body(code, 'pick');
    expect(callee).toMatch(/return \(Fields_Option_Int\)\{\.tag=Option_Int_Some, \.v0=a\.read\};/);
    expect(callee).not.toMatch(/allocate_context|restore/);
    // The caller matches the lens where it is: a field its arm leaves alone is not written,
    // and only a lens that carries its own callback has it called afterwards.
    const entry = body(code, 'entry');
    expect(entry).toMatch(/if \(\w+\.restore\)/);
    expect(entry).not.toMatch(/\*\w+\.v0 = /);
    expect(entry).not.toMatch(/\.as\.v0;\s*\}\s*\}/);
});
it('writes through the pointer of a constructor lens in the arm that matched', () => {
    const code = compile(
        pick(
            '    match ~pick(~x) {\n        Some(y) -> {\n            y := 5\n            ()\n        }\n        None -> ()\n    }',
        ),
    );
    expect(body(code, 'entry')).toMatch(/\*\w+\.v0 = [\s\S]*if \(\w+\.restore\)/);
});
it('compiles the recursive search to pointers into the list', () => {
    const code = compile(update('[1, 2, 3]', 2, 20));
    const find = body(code, 'find');
    expect(find).toMatch(/\.tag=Option_Int_Some, \.v0=&\(\*v\d+\)\.item0/);
    // The next cell is the next pass of a loop, still a pointer into the list.
    expect(find).toMatch(/lst = v\d+;\s*continue;/);
    const cons = find.slice(
        find.indexOf('case List_Float_cons'),
        find.indexOf('case List_Float_nil'),
    );
    expect(cons).not.toMatch(/allocate_context|restore|Backing/);
});

execute('runs a constructor lens natively', async () => {
    await expectRun(
        'native',
        pick(
            '    match ~pick(~x) {\n        Some(y) -> {\n            y := 5\n            ()\n        }\n        None -> ()\n    }',
        ),
        {
            expected: 5,
        },
    );
});
execute('updates the found element in place', async () => {
    await expectRun('native', update('[1, 2, 3]', 2, 20), { expected: [1, 20, 3] });
});
execute('finds the first and the last element', async () => {
    await expectRun('native', update('[1, 2, 3]', 1, 10), { expected: [10, 2, 3] });
    await expectRun('native', update('[1, 2, 3]', 3, 30), { expected: [1, 2, 30] });
});
execute('leaves the list unchanged when nothing is found', async () => {
    await expectRun('native', update('[1, 2, 3]', 9, 20), { expected: [1, 2, 3] });
    await expectRun('native', update('[]', 1, 20), { expected: [] });
});

const executeGo = executionEnabled('go') ? it : it.skip;
executeGo('runs the recursive search in Go', async () => {
    await expectRun('go', update('[1, 2, 3]', 2, 20), { expected: [1, 20, 3] });
    await expectRun('go', update('[1, 2, 3]', 9, 20), { expected: [1, 2, 3] });
    await expectRun('go', update('[]', 1, 20), { expected: [] });
});
executeGo('runs a constructor lens in Go', async () => {
    await expectRun(
        'go',
        pick(
            '    match ~pick(~x) {\n        Some(y) -> {\n            y := 5\n            ()\n        }\n        None -> ()\n    }',
        ),
        { expected: 5 },
    );
});

const choice = `type Choice(a, b) = [Both(a, b), Neither]
fn both(mut ~(a, b)) ~{Choice.Both(a, b)}
{
    let mut p = (1, 2)
    match ~both(~p) {
        Both(x, y) -> {
            x := dup(~y) + 10
            y := 7
            ()
        }
        Neither -> ()
    }
    p
}`;
// A union with a boxed variant cannot be scattered, so its lens has a temporary box.
const tree = `type Tree(a) = [Leaf, Node(a, Tree(a))]
fn node(mut ~(v, t)) ~{Tree.Node(v, t)}
{
    let mut p = (1, Tree.Leaf)
    match ~node(~p) {
        Node(v, rest) -> {
            v := 5
            ()
        }
        Leaf -> ()
    }
    let (n, _) = p
    n
}`;
it('scatters a multi-field constructor into one pointer per field', () => {
    const code = compile(choice);
    expect(body(code, 'both')).toMatch(
        /\.tag=Choice_\w+_Both, \.v0_0=a_b\.item0\.read, \.v0_1=a_b\.item1\.read/,
    );
});
execute('writes through a constructor lens over a boxed variant natively', async () => {
    await expectRun('native', tree, { expected: 5 });
});
executeGo('writes through a constructor lens over a boxed variant in Go', async () => {
    await expectRun('go', tree, { expected: 5 });
});
execute('runs a multi-field scattered lens natively', async () => {
    await expectRun('native', choice, { expected: [12, 7] });
});
executeGo('runs a multi-field scattered lens in Go', async () => {
    await expectRun('go', choice, { expected: [12, 7] });
});

const matched = pick(
    '    match ~pick(~x) {\n        Some(y) -> {\n            y := 5\n            ()\n        }\n        None -> ()\n    }',
);
it('matches a scattered lens on its own tag without rebuilding the union (C)', () => {
    const entry = body(compile(matched), 'entry');
    expect(entry).toMatch(/switch \((\w+)\.tag\)/);
    // The union is built from the pointers only as the argument of a lens's own callback.
    expect(entry).not.toMatch(/(^|\s)Option_Int v\d+ = /);
    expect(entry.match(/\? \(Option_Int\)/g) ?? []).toHaveLength(1);
    expect(entry).toMatch(/\*\w+\.v0 = \w+;\s*v\d+ = /);
});
it('matches a scattered lens on its own tag without an IIFE (Go)', () => {
    const { code } = compileSource(matched, { target: goTarget('test') });
    expect(code).not.toMatch(/func\(\) Option_Int/);
    expect(code).toMatch(/switch v\d+\.tag \{/);
    // The write goes through the pointer in the arm; the union is only built for the callback.
    expect(code).toMatch(/\*v\d+\.v0 = int64\(5\)/);
    expect(code).toMatch(/if v\d+\.restore != nil \{\s*var v\d+ Option_Int/);
});
