// An elaboration that says only what its own definition does (docs/done/aggressive-caching.md,
// Phase 3): the same wherever the definition was checked. `finish` makes it that way itself.
import { describe, expect, it } from 'bun:test';
import { canonicalElaboration } from './support/canonical-elaboration.ts';
import { verifyElaboration } from '../src/frontend/verify-elaboration.ts';
import { checkedExamples } from '../scripts/checked-examples.ts';
import { isElaboration, type Elaboration } from '../src/frontend/elaborated.ts';
import { analyzeProgram, lowerCheckedProgram, MemoryModuleHost } from './module-check.ts';

const check = (text: string) =>
    analyzeProgram(
        { id: '/app/main.lm', path: '/app/main.lm', text },
        { host: new MemoryModuleHost({}) },
    );

const named = (text: string, name: string): Elaboration => {
    const found = check(text).elaborations.find(
        (e) => isElaboration(e) && e.id.endsWith(`${name}`),
    );
    return found as Elaboration;
};

/** Where the definition is written is not what it says. */
const unlocated = (value: unknown): unknown =>
    JSON.parse(
        JSON.stringify(value, (key, child: unknown) =>
            key === 'loc' || key === 'end' ? undefined : child,
        ),
    );

/**
 * How many ids of each kind (bindings, places, type variables and rigid variables) `elaboration`
 * holds. Fails if the numbers of one leave any out: an id that did not get its number from `finish`
 * has the one that the checker gave it, or none of the definition's.
 */
function numbered(elaboration: Elaboration): Record<string, number> {
    const { source: _source, declaration: _declaration, ...checked } = elaboration;
    const found: Record<string, Set<number>> = {};
    const prefix = `${elaboration.id}/`;
    const visit = (value: unknown): void => {
        if (typeof value === 'string') {
            const id =
                value.startsWith(prefix) && /^([bptr])(-?\d+)$/.exec(value.slice(prefix.length));
            if (id) (found[id[1]!] ??= new Set()).add(Number(id[2]));
        } else if (value && typeof value === 'object') Object.values(value).forEach(visit);
    };
    visit(checked);
    return Object.fromEntries(
        Object.entries(found).map(([series, numbers]) => {
            if (Math.min(...numbers) !== 0 || Math.max(...numbers) !== numbers.size - 1)
                throw new Error(`${elaboration.id}: ${series} is not numbered from 0 on`);
            return [series, numbers.size];
        }),
    );
}

const target = 'fn target(x: Int) {\n    let y = x + 1\n    y * 2\n}\n';
const others = [
    'fn before() { "s" }\n',
    'fn before(a: Int) { a }\nfn also(b: String) { b }\n',
    'type Box = { v: Int }\nconst limit = 3\n',
];

/** Definitions that between them have every kind of thing that holds one of these ids. */
const definitions: Record<string, string> = {
    target,
    generic: 'fn generic(f, mut items: List<a>) {\n    let g = fn (x) f(x)\n    (g, items)\n}\n',
    partly: 'fn partly(mut a: (String, String)) {\n    let (t, _) = a\n    a = (dup(t), "b")\n    a\n}\n',
    /** A lens-valued branch that borrows its scrutinee, which it then shows as empty (`held`). */
    branches: `type Pair = [Pair(Int, Int)]
fn branches() {
    let mut p = Pair(1, 9)
    let mut w = 3
    let mut y = 8
    {match true {true -> {match ~p {Pair(u, v) -> w}}; false -> y}} := 4
    w
}
`,
    /** A loop with a place of its own (`local`), which each pass fills. */
    loops: `fn loops(items: List<Int>) {
    let mut t = "a"
    let mut s = t
    for i in items {
        t = "b"
        s = t
    }
    s
}
`,
};

describe('the elaboration that `finish` makes', () => {
    it('is the same whatever else was checked before it', () => {
        for (const [name, text] of Object.entries(definitions)) {
            const alone = named(text, name);
            const count = numbered(alone);
            expect(count.b).toBe(alone.bindings.length);
            // Every place here is one that a name is given to.
            const places = new Set(alone.bindings.map((b) => b.place));
            const branches = alone.branches.flatMap((b) => b.held ?? []);
            const loops = alone.loops?.flatMap((l) => l.local) ?? [];
            if (name === 'branches') expect(branches.length).toBeGreaterThan(0);
            if (name === 'loops') expect(loops.length).toBeGreaterThan(0);
            for (const { place } of [...branches, ...loops]) expect(places.has(place)).toBe(true);
            for (const other of others)
                expect(unlocated(named(`${other}${text}`, name))).toEqual(unlocated(alone));
        }
    });

    it('does not depend on the variables of the rest of its recursion group', () => {
        const even = 'fn even(n: Int, x) { if n == 0 { x } else { odd(n - 1, x) } }\n';
        const odd = 'fn odd(n: Int, x) { if n == 0 { x } else { even(n - 1, x) } }\n';
        const made = named(`${even}${odd}`, 'odd');
        numbered(made);
        for (const other of others)
            expect(unlocated(named(`${other}${even}${odd}`, 'odd'))).toEqual(unlocated(made));
    });

    it('lists the globals that are used, in the order of their names', () => {
        const made = named(`${target}target(1)\n`, 'target');
        const globals = made.bindings.filter((b) => b.kind === 'global').map((b) => b.name);
        // `+` and `*` are used; nothing else of the prelude is.
        expect(globals).toEqual([...globals].sort());
        expect(globals).toContain('+');
        expect(globals).toContain('*');
        expect(globals).not.toContain('-');
        expect(made.bindings.slice(0, globals.length).every((b) => b.kind === 'global')).toBe(true);
    });

    it('numbers bindings from zero, in the order they are listed', () => {
        const made = named(`${target}target(1)\n`, 'target');
        const numbers = made.bindings.map((b) => b.id.split('/').at(-1));
        expect(numbers).toEqual(numbers.map((_, i) => `b${i}`));
    });
});

describe('the reference', () => {
    it('is idempotent, and leaves the syntax alone', () => {
        const raw = named(`${target}target(1)\n`, 'target');
        const once = canonicalElaboration(raw);
        expect(Bun.deepEquals(canonicalElaboration(once), once, true)).toBe(true);
        expect(once.source).toBe(raw.source);
    });

    it('lowers to a program as good as the original', () => {
        const checked = check(`${target}target(1)\n`);
        const raw = lowerCheckedProgram(checked);
        const program = lowerCheckedProgram({
            ...checked,
            elaborations: checked.elaborations.map((e) =>
                isElaboration(e) ? canonicalElaboration(e) : e,
            ),
        });
        expect(program.units.map((u) => u.id)).toEqual(raw.units.map((u) => u.id));
        expect(program.units.map((u) => u.signature)).toEqual(raw.units.map((u) => u.signature));
    });
});

describe('over the examples', () => {
    it('numbers every id, and lists the bindings as the reference does', () => {
        let checked = 0;
        for (const { id, checked: program } of checkedExamples()) {
            if (!program) continue;
            for (const made of program.elaborations) {
                if (!isElaboration(made)) continue;
                try {
                    verifyElaboration(made);
                    const reference = canonicalElaboration(made);
                    verifyElaboration(reference);
                    expect(numbered(made)).toEqual(numbered(reference));
                    expect(made.bindings.map((b) => b.id)).toEqual(
                        reference.bindings.map((b) => b.id),
                    );
                } catch (error) {
                    throw new Error(`${id}: ${made.id}: ${(error as Error).message}`);
                }
                checked++;
            }
            // The unit, and every platform and library it shares, is checked once per example.
            if (checked > 400) break;
        }
        expect(checked).toBeGreaterThan(100);
    }, 120_000);
});
