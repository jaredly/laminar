/**
 * Borrowed matches that return a lens (docs/plans/direct-field-lenses.md, "Lens-valued cases").
 * The matched box stays in the list and the returned lens points into it, so a search
 * returns a pointer, with no payload copy, rebuild or restoration. Execution cases run
 * natively (ASan/UBSan at -O0, and -O2) when LAMINAR_EXEC is set.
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

const findLens = `fn find_(mut needle, mut ~lst) ~{
    match ~lst {
        [one, ...rest] -> {
            match (dup(~one) == dup(~needle)) {
                true -> {
                    one
                }
                false -> {
                    find_(needle, ~rest)
                }
            }
        }
        [] -> {
            lens res <- 0
            res
        }
    }
}
`;
const update = (list: string, needle: number, to: number) =>
    `${findLens}{
    let mut x = ${list}
    find_(${needle}, ~x) := ${to}
    x
}`;

it('returns a pointer into the matched box, with no restoration', () => {
    const code = compile(update('[1, 2, 3]', 2, 20));
    const find = body(code, 'find_');
    expect(find).toMatch(/\.read=&\(\*v\d+\)\.item0/);
    // The tail is passed by address and the callee's lens is returned as is.
    expect(find).toMatch(/\.read=&\(\*v\d+\)\.item1/);
    // The next cell is the next pass of a loop, still a pointer into the list.
    expect(find).toMatch(/lst = v\d+;\s*continue;/);
    // Only the empty-list arm needs a callback; the cons arm allocates nothing.
    const cons = find.slice(
        find.indexOf('case List_Float_cons'),
        find.indexOf('case List_Float_nil'),
    );
    expect(cons).not.toMatch(/allocate_context|release_context|restore|Backing/);
});

execute('updates the found element in place', async () => {
    await expectRun('native', update('[1, 2, 3]', 2, 20), { expected: [1, 20, 3] });
    await expectRun('native', update('[1, 2, 3]', 3, 30), { expected: [1, 2, 30] });
});
execute('writes through the empty-list lens when nothing is found', async () => {
    await expectRun('native', update('[1, 2, 3]', 9, 20), { expected: [1, 2, 3] });
});

const updateEnum = `type Slot := [Full(Int), Empty]
fn choose(mut ~slot) ~{
    match ~slot Slot.{
        Full(value) -> value
        Empty -> {
            lens unused <- 0
            unused
        }
    }
}
{
    let mut slot = Slot.Full(10)
    choose(~slot) := 20
    match slot {
        Full(value) -> value
        Empty -> 0
    }
}`;

it('writes an enum payload through a prefixed match in the reference evaluator', async () => {
    await expectRun('reference', updateEnum, { expected: 20 });
});
execute('writes an enum payload through a prefixed match natively', async () => {
    await expectRun('native', updateEnum, { expected: 20 });
});

const goBody = (code: string, name: string) => {
    const start = code.indexOf(`func ${name}(`);
    return code.slice(start, code.indexOf('\n}\n', start));
};
it('returns a pointer into the matched box in Go too', () => {
    const { code } = compileSource(update('[1, 2, 3]', 2, 20), { target: goTarget('test') });
    const find = goBody(code, 'find_');
    expect(find).toMatch(/Lens_int64\{read: &\(\*v\d+\)\.item0\}/);
    expect(find).toMatch(/lst = Lens_List_Int\{read: &\(\*v\d+\)\.item1\}\s*continue/);
    const cons = find.slice(
        find.indexOf('case List_Float_cons'),
        find.indexOf('case List_Float_nil'),
    );
    expect(cons).not.toMatch(/restore|new\(|Backing/);
});
const executeGo = executionEnabled('go') ? it : it.skip;
executeGo('updates the found element in place in Go', async () => {
    await expectRun('go', update('[1, 2, 3]', 2, 20), { expected: [1, 20, 3] });
    await expectRun('go', update('[1, 2, 3]', 9, 20), { expected: [1, 2, 3] });
});
