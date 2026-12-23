/**
 * Programs the ABI-keyed callable migration (docs/done/abi-callable-representations.md)
 * must accept. Each records the milestone that enables it; until then the current
 * identity-precise analysis rejects it and the test is skipped. Enabled samples join
 * the behavioral corpus and run on typed IR, the legacy reference and native/Wasm C.
 */
export type MigrationMilestone = 'M1' | 'M2' | 'M3' | 'M4';
export const abiMigrationSamples: {
    name: string;
    milestone: MigrationMilestone;
    source: string;
    expected: unknown;
}[] = [
    {
        name: 'recursively nested capturing closures',
        milestone: 'M1',
        source: 'fn nest(mut k, mut f) {match k {0 -> f\n mut j -> nest(j - 1, fn () f())}}\n{let mut g = nest(3, fn () 1)\n g()}',
        expected: 1,
    },
    {
        name: 'scattered dispatch with differing installed closures',
        milestone: 'M1',
        source: 'fn ex1(mut new, mut ~(x, y)) {x := new}\nfn ex2(mut new, mut ~(x, y)) {let mut o = x := fn () 9\n new}\n{let mut f = fn () 3\n let mut n = 4\n let mut e = match true {true -> ex1\n false -> ex2}\n let mut old = e(fn () 7, ~(f, n))\n (old(), f(), n)}',
        expected: [3, 7, 4],
    },
    {
        name: 'recursive lens result with alternating inputs',
        milestone: 'M1',
        source: 'fn deep(mut k, mut ~(x, y)) ~{match k {0 -> x\n mut j -> deep(j - 1, ~(y, x))}}\n{let mut p = (fn () 3, fn () 4)\n let mut old = deep(1, ~p) := fn () 7\n let mut (f, g) = p\n (old(), f(), g())}',
        expected: [4, 3, 7],
    },
];
/** The milestones landed so far; samples at or before these run everywhere. */
export const enabledMilestones: MigrationMilestone[] = ['M1'];
export const enabledMigrationSamples = abiMigrationSamples.filter((s) =>
    enabledMilestones.includes(s.milestone),
);
