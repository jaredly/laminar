import { executionEnabled } from '../backend/backends.ts';
import { expect, it } from 'bun:test';
import { compileSource } from '../backend/checked-source.ts';
import { goTarget } from '@/src/backend/target.ts';
import { buildAndRunGo } from '@/src/backends/go/build.ts';
import { caughtEntry, checkedEntry, returned } from '../backend/checked-entry.ts';
const emit = (source: string) =>
    compileSource(checkedEntry(source), { target: goTarget('test') }).code;
const execute = executionEnabled('go') ? it : it.skip;
const effect = 'fn effect(mut n) {print("${dup(~n)}")\n n}\n';
const pure = [
    ['tuple binding', '{let mut (a, _) = (1, String.charList("discarded"))\n a}'],
    [
        'nested tuple binding',
        '{let mut ((a, _), _) = ((1, String.charList("discarded")), String.charList("discarded"))\n a}',
    ],
    [
        'whole tuple move',
        '{let mut p = (1, String.charList("discarded"))\n let mut (a, _) = p\n a}',
    ],
    [
        'tuple duplication',
        '{let mut p = (1, String.charList("discarded"))\n let mut (a, _) = dup(~p)\n a}',
    ],
    ['tuple pattern', 'match (1, String.charList("discarded")) {mut (a, _) -> a}'],
    ['tuple literal guard', 'match (1, String.charList("discarded")) {(1, _) -> 1; _ -> 0}'],
    [
        'constructor payload',
        'match Some((1, String.charList("discarded"))) {mut Some((a, _)) -> a; None -> 0}',
    ],
    [
        'constructor move',
        '{let mut box = Some((1, String.charList("discarded")))\n match box {mut Some((a, _)) -> a; None -> 0}}',
    ],
    [
        'tuple join',
        '{let mut (a, _) = match true {true -> (1, String.charList("discarded")); false -> (2, String.charList("discarded"))}\n a}',
    ],
    [
        'unused replacement field',
        '{let mut p = (0, [])\n p := (1, String.charList("discarded"))\n let mut (a, _) = p\n a}',
    ],
] as const;
for (const [name, source] of pure)
    it(`does not build discarded data: ${name}`, () => {
        const code = emit(source);
        expect(code).not.toContain('discarded');
        expect(code).not.toContain('char_list_');
        // The checked entry's own error holder is the only discarded assignment.
        expect(code).not.toMatch(/^\s*_ = (?!v1$)/m);
    });

for (const [name, source, expected, output] of [
    ...pure.map(([name, source]) => [name, source, 1, ''] as const),
    ['tuple call order', effect + '{let mut (a, _) = (effect(1), effect(2))\n a}', 1, '1\n2\n'],
    [
        'constructor call order',
        effect + 'match Some((effect(1), effect(2))) {mut Some((a, _)) -> a; None -> 0}',
        1,
        '1\n2\n',
    ],
    [
        'selected effects',
        effect +
            '{let mut (a, _) = match true {true -> (effect(1), effect(2)); false -> (effect(3), effect(4))}\n a}',
        1,
        '1\n2\n',
    ],
    ['unit effects', '{let mut (a, _) = (1, print("unit"))\n a}', 1, 'unit\n'],
    ['unused host result', '{let mut (a, _) = (1, write("prompt"))\n a}', 1, 'prompt'],
    [
        'unused closure capture',
        'fn capture() {print("capture")\n "owned"}\n{let mut s = capture()\n let mut (a, _) = (1, fn () s)\n a}',
        1,
        'capture\n',
    ],
    [
        'restoration of discarded dup',
        '{let mut x = 1\n let mut (a, _) = (1, dup(~{{lens finalFocus <- x\nx := finalFocus\n{try {print("cleanup")} catch {IoError(_) -> ()}}}}))\n a}',
        1,
        'cleanup\n',
    ],
    [
        'thin snapshot before write',
        'fn change(mut ~(a, b)) {a := 9\n b := 8}\nfn observe(mut ~p) {let mut old = dup(~p)\n change(~p)\n let mut (a, _) = old\n a}\n{let mut p = (1, 2)\n let mut old = observe(~p)\n (old, p)}',
        [1, [9, 8]],
        '',
    ],
    [
        'scattered snapshot before write',
        'fn change(mut ~(a, b)) {a := 9\n b := 8}\nfn observe(mut ~p) {let mut old = dup(~p)\n change(~p)\n let mut (a, _) = old\n a}\n{let mut a = 1\n let mut b = 2\n let mut old = observe(~(a, b))\n (old, (a, b))}',
        [1, [9, 8]],
        '',
    ],
] as const)
    execute(
        `dead-value Go: ${name}`,
        async () => {
            expect(await buildAndRunGo(emit(source), { output, stdin: 'ignored\n' })).toEqual([
                returned(expected),
            ]);
        },
        60000,
    );

// A checked error that is discarded still happens, and is caught by its handler.
execute(
    'preserves a checked error in a discarded call result',
    async () => {
        const source = 'fn fail(mut x) {1 / x}\n{let mut (a, _) = (1, fail(0))\n a}';
        expect(
            await buildAndRunGo(
                compileSource(caughtEntry(source, 'DivisionByZero'), { target: goTarget('test') })
                    .code,
            ),
        ).toEqual([true]);
    },
    60000,
);

// Partial matches are rejected before they can fail at runtime.
for (const [name, source] of [
    [
        'unmatched constructor',
        'match Some((1, String.charList("discarded"))) {None -> 0; Some((2, _)) -> 1}',
    ],
    [
        'unmatched payload literal',
        'match Some((2, String.charList("discarded"))) {Some((1, _)) -> 0; None -> 1}',
    ],
] as const)
    it(`rejects a partial match: ${name}`, () => {
        expect(() => emit(source)).toThrow('do not cover every value');
    });
