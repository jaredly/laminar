/**
 * Computed lenses whose cleanup writes only a part of an outer binding. The checker locks the
 * whole binding while the lens lives, so the cleanup holds `doc` where it writes `doc.title`.
 */
import { describe, expect, it } from 'bun:test';
import { nestedBlocks, type Instruction, type IRBlock } from '../src/typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import type { SemanticType } from '../src/frontend/elaborated.ts';
import { expectRun, selectedBackends } from './backend/backends.ts';
import { typedProgram } from './backend/typed-program.ts';

const doc = '{title: Int, n: Int}';
const oneField = `fn title(mut ~doc: mut ~${doc}) ~{
    lens final <- 0
    doc.title := final
    ()
}
{
    let mut d = {title: 1, n: 0}
    title(~d) := 2
    (d.title, d.n)
}`;
const afterThrow = `fn title(mut ~doc: mut ~${doc}) ~{
    lens final <- 0
    try {
        throw Bad
        doc.title := final
        ()
    } catch {
        Bad -> ()
    }
}
{
    let mut d = {title: 1, n: 0}
    title(~d) := 2
    (d.title, d.n)
}`;
const samples: { name: string; source: string; expected: unknown }[] = [
    { name: 'one field', source: oneField, expected: [2, 0] },
    {
        name: 'two fields',
        source: `fn both(mut ~doc: mut ~${doc}) ~{
    lens (title, n) <- (doc.title, doc.n)
    doc.title := title
    doc.n := n
    ()
}
{
    let mut d = {title: 1, n: 0}
    both(~d) := (2, 3)
    (d.title, d.n)
}`,
        expected: [2, 3],
    },
    {
        name: 'a nested field',
        source: `fn title(mut ~doc: mut ~{meta: ${doc}, k: Int}) ~{
    lens final <- 0
    doc.meta.title := final
    ()
}
{
    let mut d = {meta: {title: 1, n: 0}, k: 5}
    title(~d) := 2
    (d.meta.title, d.meta.n, d.k)
}`,
        expected: [2, 0, 5],
    },
    {
        name: 'a field of a nominal record',
        source: `type Doc = ${doc}
fn title(mut ~doc: mut ~Doc) ~{
    lens final <- doc.title
    doc.title := final
    ()
}
{
    let mut d = Doc.{title: 1, n: 0}
    title(~d) := 2
    (d.title, d.n)
}`,
        expected: [2, 0],
    },
    {
        name: 'fields from a record pattern',
        source: `fn both(mut ~doc: mut ~${doc}) ~{
    lens {title, n} <- {title: 0, n: 0}
    doc.title := title
    doc.n := n
    ()
}
{
    let mut d = {title: 1, n: 0}
    both(~d) := {title: 4, n: 5}
    (d.title, d.n)
}`,
        expected: [4, 5],
    },
    {
        name: 'a field of a borrowed local, from a bound lens',
        source: `{
    let mut d = {a: {title: 1, n: 0}, k: 1}
    {
        let inner = ~d.a
        let title = ~{
            lens final <- 0
            inner.title = final
            ()
        }
        title := 2
    }
    (d.a.title, d.a.n, d.k)
}`,
        expected: [2, 0, 1],
    },
    {
        name: 'fields from a cleanup within a cleanup',
        source: `fn title(mut ~doc: mut ~${doc}) ~{
    lens final <- 0
    {
        let inner = ~{
            lens last <- 0
            doc.title := last
            ()
        }
        inner := final
    }
    doc.n := 7
    ()
}
{
    let mut d = {title: 1, n: 0}
    title(~d) := 2
    (d.title, d.n)
}`,
        expected: [2, 7],
    },
    {
        name: 'a parameter, only after a throw',
        source: afterThrow,
        expected: [1, 0],
    },
    {
        name: 'a field, and another binding only after a throw, from a bound lens',
        source: `{
    let mut d = {title: 1, n: 0}
    let mut log = 0
    {
        let title = ~{
            lens final <- 0
            try {
                d.title = final
                throw Bad
                log = 9
                ()
            } catch {
                Bad -> ()
            }
        }
        title := 2
    }
    (d.title, d.n, log)
}`,
        expected: [2, 0, 0],
    },
    {
        name: 'only after a throw, in a cleanup within a cleanup',
        source: `{
    let mut log = 0
    {
        let outer = ~{
            lens final <- 0
            {
                let inner = ~{
                    lens last <- 0
                    try {
                        throw Bad
                        log = last
                        ()
                    } catch {
                        Bad -> ()
                    }
                }
                inner := final
            }
            ()
        }
        outer := 2
    }
    log
}`,
        expected: 0,
    },
    {
        name: 'only after a throw, from a lens passed through a call',
        source: `fn same(mut ~x: mut ~Int) ~{ x }
{
    let mut log = 0
    {
        let outer = ~same(~{
            lens final <- 0
            try {
                throw Bad
                log = final
                ()
            } catch {
                Bad -> ()
            }
        })
        let inner = ~outer
        inner := 2
    }
    log
}`,
        expected: 0,
    },
];

// `linear` and `wasm` compile and run in this process, so they need no opting in.
for (const backend of new Set([...selectedBackends(), 'linear', 'wasm'] as const))
    describe(`${backend} runs a cleanup that writes`, () => {
        for (const { name, source, expected } of samples)
            it(name, () => expectRun(backend, source, { expected }), 120_000);
    });

/** A program as detached IR, with its one computed lens. */
function restoration(source = oneField) {
    const program: ReturnType<typeof typedProgram> = JSON.parse(
        JSON.stringify(typedProgram(source)),
    );
    const all = (b: IRBlock): Instruction[] =>
        b.instructions.flatMap((i) => [i, ...nestedBlocks(i).flatMap(all)]);
    const lens = program.units
        .flatMap((u) => u.functions.flatMap((f) => all(f.body)))
        .find((i) => i.op === 'aslens');
    if (lens?.op !== 'aslens') throw Error('Missing computed lens');
    return { program, lens };
}

describe('IR verification of what such a cleanup holds', () => {
    const mismatch = 'Temporary cleanup dependency protection mismatch';
    const unit: SemanticType = { tag: 'tuple', items: [] };
    /** What a step into the record of `oneField` says it is of. */
    const document: SemanticType = {
        tag: 'record',
        fields: ['n', 'title'].map((name) => ({ name, type: unit })),
    };

    it('accepts the whole binding', () => {
        const { program, lens } = restoration();
        expect(lens.holds.map((h) => h.path)).toEqual([[]]);
        expect(() => verifyTypedProgram(program)).not.toThrow();
    });
    it('rejects no hold', () => {
        const { program, lens } = restoration();
        lens.holds = [];
        expect(() => verifyTypedProgram(program)).toThrow(mismatch);
    });
    it('rejects a hold of another field', () => {
        const { program, lens } = restoration();
        lens.holds[0]!.path = [{ field: 'n', of: document }];
        expect(() => verifyTypedProgram(program)).toThrow(mismatch);
    });
    it('rejects a hold of only the field, which leaves the rest unlocked', () => {
        const { program, lens } = restoration();
        lens.holds[0]!.path = [{ field: 'title', of: document }];
        expect(() => verifyTypedProgram(program)).toThrow(mismatch);
    });
    it('rejects a hold of something the cleanup does not use', () => {
        const { program, lens } = restoration();
        lens.holds.push({ place: lens.backing, path: [] });
        expect(() => verifyTypedProgram(program)).toThrow(mismatch);
    });
    it('accepts an unused hold only where it is marked and code was cut', () => {
        const { program, lens } = restoration(afterThrow);
        expect(lens.holds.map((h) => h.unreached)).toEqual([true]);
        expect(() => verifyTypedProgram(program)).not.toThrow();
        delete lens.holds[0]!.unreached;
        expect(() => verifyTypedProgram(program)).toThrow(mismatch);
    });
    it('rejects marking a hold that is used', () => {
        const { program, lens } = restoration();
        lens.holds[0]!.unreached = true;
        expect(() => verifyTypedProgram(program)).toThrow(mismatch);
    });
    it('rejects marking an unused hold where nothing was cut', () => {
        const { program, lens } = restoration();
        lens.cleanup.instructions = lens.cleanup.instructions.filter(
            (i) => i.op !== 'acquire' && i.op !== 'swap',
        );
        lens.holds[0]!.unreached = true;
        expect(() => verifyTypedProgram(program)).toThrow(mismatch);
    });
});
