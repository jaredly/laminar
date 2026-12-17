import { beforeEach, describe, expect, it } from 'bun:test';
import { CheckedDependencyCache, dependencyFingerprint } from '../src/checked-dependencies.ts';
import {
    analyzeProgram,
    lowerCheckedProgram,
    MemoryModuleHost,
    type ModuleGraphOptions,
} from '../src/modules.ts';
import { countElaborations } from '../scripts/count-elaborations.ts';

const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
const files = (overrides: Record<string, string> = {}): Record<string, string> => ({
    '/app/Base.lm': 'type Base := Int\nimpl Base {\n    fn one() { 1 }\n    fn two() { 2 }\n}\n',
    '/app/Mid.lm':
        'import Base\ntype Mid := Int\nimpl Mid {\n    fn three() { Base.one() + Base.two() }\n}\n',
    '/app/Side.lm': 'type Side := Int\nimpl Side {\n    fn four() { 4 }\n}\n',
    ...overrides,
});
const main = 'import Mid\nimport Side\nMid.three() + Side.four()';

type Run = ReturnType<typeof run>;
function run(
    text: string,
    sources: Record<string, string>,
    options: Partial<ModuleGraphOptions> = {},
) {
    return countElaborations(() => {
        const checked = analyzeProgram(root(text), {
            host: new MemoryModuleHost(sources),
            ...options,
        });
        return { checked, lowered: lowerCheckedProgram(checked) };
    });
}
/** Everything a downstream consumer reads: the lowered program plus the checked bookkeeping. */
const observed = ({ value: { checked, lowered } }: Run) => ({
    lowered,
    diagnostics: checked.diagnostics,
    imports: checked.imports,
    hosted: checked.hostedDeclarations,
    elaborations: checked.elaborations,
});

let cache: CheckedDependencyCache;
beforeEach(() => {
    cache = new CheckedDependencyCache();
});

describe('checked dependency cache', () => {
    it('reproduces an uncached check and re-elaborates only the root', () => {
        const uncached = run(main, files());
        const first = run(main, files(), { checkedDependencies: cache });
        const second = run(main, files(), { checkedDependencies: cache });
        expect(cache.size).toBe(3);
        expect(first.elaborations).toBe(uncached.elaborations);
        expect(observed(first)).toEqual(observed(uncached));
        expect(Bun.deepEquals(observed(second), observed(uncached), true)).toBe(true);
        // Only the root's definitions are elaborated on a full hit.
        expect(second.elaborations).toBeGreaterThan(0);
        expect(second.elaborations).toBeLessThan(uncached.elaborations);
        expect(run(main, files(), { checkedDependencies: cache }).elaborations).toBe(
            second.elaborations,
        );
    });

    it('a different root reuses the same dependencies', () => {
        run(main, files(), { checkedDependencies: cache });
        const text = 'import Mid\nMid.three() + 10';
        const cached = run(text, files(), { checkedDependencies: cache });
        expect(observed(cached)).toEqual(observed(run(text, files())));
        expect(cached.elaborations).toBeLessThan(run(text, files()).elaborations);
    });

    it('changing a dependency invalidates it and everything importing it', () => {
        run(main, files(), { checkedDependencies: cache });
        const hit = run(main, files(), { checkedDependencies: cache });
        const changed = files({ '/app/Base.lm': files()['/app/Base.lm']!.replace('1 }', '100 }') });
        const cached = run(main, changed, { checkedDependencies: cache });
        const uncached = run(main, changed);
        expect(observed(cached)).toEqual(observed(uncached));
        // Base and Mid are re-checked, Side is reused.
        expect(cached.elaborations).toBeLessThan(uncached.elaborations);
        expect(cached.elaborations).toBeGreaterThan(hit.elaborations);
        // The unchanged text then reproduces the original program, not a stale one.
        expect(observed(run(main, files(), { checkedDependencies: cache }))).toEqual(
            observed(run(main, files())),
        );
    });

    it('invalidates dependents when only a transitive dependency changes', () => {
        run(main, files(), { checkedDependencies: cache });
        const hit = run(main, files(), { checkedDependencies: cache });
        // Mid's own text is the same, but Base changes what `three` means.
        const changed = files({ '/app/Base.lm': files()['/app/Base.lm']!.replace('2 }', '200 }') });
        const cached = run(main, changed, { checkedDependencies: cache });
        expect(observed(cached)).toEqual(observed(run(main, changed)));
        expect(cached.elaborations).toBeGreaterThan(hit.elaborations);
    });

    it('misses when typeErrors changes', () => {
        run(main, files(), { checkedDependencies: cache, typeErrors: 'strict' });
        const deferred = run(main, files(), { checkedDependencies: cache, typeErrors: 'defer' });
        expect(deferred.elaborations).toBe(
            run(main, files(), { typeErrors: 'defer' }).elaborations,
        );
        expect(observed(deferred)).toEqual(observed(run(main, files(), { typeErrors: 'defer' })));
    });

    it('does not cache dependencies with deferred diagnostics, and still reports them', () => {
        const sources = files({
            '/app/Side.lm':
                'type Side := Int\nimpl Side {\n    four :: (Int) => Int\n    fn four(x) { "no" }\n}\n',
        });
        const options = { typeErrors: 'defer' } as const;
        const first = run(main, sources, { ...options, checkedDependencies: cache });
        expect(first.value.checked.diagnostics.length).toBeGreaterThan(0);
        expect(cache.size).toBeLessThan(3);
        const second = run(main, sources, { ...options, checkedDependencies: cache });
        expect(second.value.checked.diagnostics).toEqual(first.value.checked.diagnostics);
        expect(observed(second)).toEqual(observed(run(main, sources, options)));
        // Strict mode still rejects it with a populated cache.
        expect(() => run(main, sources, { checkedDependencies: cache })).toThrow();
    });

    it('does not store the root', () => {
        run('1', {}, { checkedDependencies: cache });
        expect(cache.size).toBe(0);
    });

    it('leaves shared elaborations unmutated for later uncached checks', () => {
        const before = observed(run(main, files()));
        run(main, files(), { checkedDependencies: cache });
        run(main, files(), { checkedDependencies: cache });
        expect(observed(run(main, files()))).toEqual(before);
        // A hit's elaborations are the stored objects, shared rather than copied.
        const hit = run(main, files(), { checkedDependencies: cache });
        const again = run(main, files(), { checkedDependencies: cache });
        const shared = hit.value.checked.elaborations.filter((e) =>
            again.value.checked.elaborations.includes(e),
        );
        expect(shared.length).toBeGreaterThan(0);
        expect(observed(again)).toEqual(before);
    });

    it('is unchanged when the option is absent', () => {
        expect(observed(run(main, files()))).toEqual(observed(run(main, files())));
    });
});

describe('dependency fingerprint', () => {
    const graph = { policy: { linearTypes: false }, ints: 'default' };
    const binding = (definition: string) => ({ scheme: { vars: [], type: 'Int' }, definition });
    const fingerprint = (options: ModuleGraphOptions, g = graph) =>
        dependencyFingerprint(options, g as never);

    it('is stable for equal options and sensitive to each input', () => {
        const base = fingerprint({});
        expect(fingerprint({})).toBe(base);
        const variants: ModuleGraphOptions[] = [
            { typeErrors: 'defer' },
            { platformSelected: true },
            { published: true },
            { effectAliases: new Map([['io', 'io.print']]) },
            { serviceBindings: new Map([['spawn', binding('a')]]) as never },
        ];
        const seen = new Set([base]);
        for (const variant of variants) seen.add(fingerprint(variant));
        expect(seen.size).toBe(variants.length + 1);
        expect(
            fingerprint({ serviceBindings: new Map([['spawn', binding('a')]]) as never }),
        ).not.toBe(fingerprint({ serviceBindings: new Map([['spawn', binding('b')]]) as never }));
        expect(fingerprint({}, { ...graph, ints: 'exact' })).not.toBe(base);
        expect(fingerprint({}, { ...graph, policy: { linearTypes: true } })).not.toBe(base);
    });

    it('is sensitive to the platform selection', () => {
        const selection = (owner: string, definition: string) =>
            ({
                ownerId: owner,
                authority: { ownerId: owner, bindings: [], operations: [], slots: {} },
                bindings: new Map([['spawn', binding(definition)]]),
            }) as never;
        const a = fingerprint({ platformSelection: selection('p', 'x') });
        expect(fingerprint({ platformSelection: selection('p', 'x') })).toBe(a);
        expect(fingerprint({ platformSelection: selection('q', 'x') })).not.toBe(a);
        expect(fingerprint({ platformSelection: selection('p', 'y') })).not.toBe(a);
    });
});
