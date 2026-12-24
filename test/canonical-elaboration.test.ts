// An elaboration that says only what its own definition does (docs/done/aggressive-caching.md,
// Phase 3): the same wherever the definition was checked.
import { describe, expect, it } from 'bun:test';
import { canonicalElaboration, isCanonical } from '../src/frontend/canonical-elaboration.ts';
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

const target = 'fn target(x: Int) {\n    let y = x + 1\n    y * 2\n}\n';

describe('canonical elaboration', () => {
    it('is the same whatever else was checked before it', () => {
        const alone = canonicalElaboration(named(`${target}target(1)\n`, 'target'));
        const others = [
            'fn before() { "s" }\n',
            'fn before(a: Int) { a }\nfn also(b: String) { b }\n',
            'type Box := { v: Int }\nconst limit = 3\n',
        ];
        for (const other of others) {
            const after = canonicalElaboration(named(`${other}${target}target(1)\n`, 'target'));
            expect(unlocated(after)).toEqual(unlocated(alone));
        }
    });

    it('leaves out the globals nothing refers to, and keeps the ones used', () => {
        const raw = named(`${target}target(1)\n`, 'target');
        const canonical = canonicalElaboration(raw);
        // The checker already leaves them out, so canonicalization has none left to drop.
        expect(canonical.bindings.length).toBe(raw.bindings.length);
        const globals = canonical.bindings.filter((b) => b.kind === 'global').map((b) => b.name);
        // `+` and `*` are used; nothing else of the prelude is.
        expect(globals).toEqual([...globals].sort());
        expect(globals).toContain('+');
        expect(globals).toContain('*');
        expect(globals).not.toContain('-');
        // Everything that refers to a binding still finds it.
        const ids = new Set(canonical.bindings.map((b) => b.id));
        for (const use of canonical.uses) expect(ids.has(use.binding)).toBe(true);
    });

    it('numbers ids from zero, in the order they are met', () => {
        const canonical = canonicalElaboration(named(`${target}target(1)\n`, 'target'));
        const numbers = canonical.bindings.map((b) => b.id.split('/').at(-1));
        expect(numbers).toEqual(numbers.map((_, i) => `b${i}`));
    });

    it('is idempotent and remembers what it made', () => {
        const once = canonicalElaboration(named(`${target}target(1)\n`, 'target'));
        expect(isCanonical(once)).toBe(true);
        expect(canonicalElaboration(once)).toBe(once);
        const again = canonicalElaboration({ ...once });
        expect(Bun.deepEquals(again, once, true)).toBe(true);
    });

    it('leaves the syntax it elaborated alone, and the result frozen', () => {
        const raw = named(`${target}target(1)\n`, 'target');
        const canonical = canonicalElaboration(raw);
        expect(canonical.source).toBe(raw.source);
        expect(Object.isFrozen(canonical)).toBe(true);
        expect(Object.isFrozen(canonical.bindings)).toBe(true);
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
    it('stays a valid elaboration, with fewer bindings and the same uses', () => {
        let checked = 0;
        for (const { id, checked: program } of checkedExamples()) {
            if (!program) continue;
            for (const raw of program.elaborations) {
                if (!isElaboration(raw)) continue;
                const canonical = canonicalElaboration(raw);
                try {
                    verifyElaboration(canonical);
                } catch (error) {
                    throw new Error(`${id}: ${raw.id}: ${(error as Error).message}`);
                }
                expect(canonical.uses.length).toBe(raw.uses.length);
                expect(canonical.bindings.length).toBeLessThanOrEqual(raw.bindings.length);
                checked++;
            }
            // The unit, and every platform and library it shares, is checked once per example.
            if (checked > 400) break;
        }
        expect(checked).toBeGreaterThan(100);
    }, 120_000);
});
