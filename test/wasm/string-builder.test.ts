/**
 * What `StringBuilder` does to the arena of direct Wasm. What its programs give is in
 * `test/string-builder.test.ts`; here they run again with the memory that a pass gives back
 * overwritten.
 */
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { canonical } from '../backend/backends.ts';
import { checkedEntry, returned } from '../backend/checked-entry.ts';
import { compileWasmSource } from '../backend/checked-source.ts';
import {
    builderSamples,
    displayable,
    interpolationSample,
    reportedBuilder,
} from '../backend/string-builder-samples.ts';
import { printWasm } from '@/src/backends/wasm/print.ts';
import { runWasm, runWasmValue } from '@/src/backends/wasm/run.ts';
import { lowerWasm } from '@/src/backends/wasm/lower.ts';
import { measureSmall } from './measure-costs.ts';

setDefaultTimeout(120_000);

const options = { maxMemoryPages: 4096, singleValue: true };
const compile = (source: string, optimize = true, poisonReclaimed = false) =>
    compileWasmSource(source, { ...options, poisonReclaimed, optimization: { optimize } });
const plain = (value: unknown): unknown =>
    typeof value === 'bigint' ? Number(value) : Array.isArray(value) ? value.map(plain) : value;
/** What a program gives, with reclaimed memory poisoned or not and the optimizer on and off. */
const run = (source: string) => {
    const values = [true, false].flatMap((optimize) =>
        [true, false].map((poison) =>
            plain(runWasmValue(compile(source, optimize, poison).bytes).value),
        ),
    );
    for (const value of values) expect(value).toEqual(values[0]);
    return values[0];
};
/** How many regions and passes of loops give back what they allocated. */
const rewinds = (source: string) =>
    (
        printWasm(lowerWasm(compile(source).concrete())).match(
            /\(if\s+\(i32\.eqz \(global\.get \$error\)\)/g,
        ) ?? []
    ).length;
const peak = (source: string) => {
    const measured = measureSmall({ name: 'builder', dataSize: 0, source: () => source }, 0);
    expect(measured.valid).toBe(true);
    expect(measured.countedMatchesOrdinary).toBe(true);
    return measured.counters.heap.highWaterBytes;
};

const numbers = (n: number, mark = ',') => Array.from({ length: n }, (_, i) => `${i}${mark}`);

describe('string builders with reclaimed memory poisoned', () => {
    it.each([
        ...builderSamples,
        reportedBuilder,
        ...displayable.map(
            ([name, value]) => [name, interpolationSample(value), [true, true, true]] as const,
        ),
    ])('%s', (_, source, expected) => {
        for (const optimize of [true, false]) {
            const { bytes } = compileWasmSource(checkedEntry(source), {
                maxMemoryPages: 4096,
                poisonReclaimed: true,
                optimization: { optimize },
            });
            expect(canonical(runWasm(bytes).results)).toEqual(canonical([returned(expected)]));
        }
    });

    /** Each loop here has passes that give back their memory. */
    const passes: readonly (readonly [string, string, unknown])[] = [
        [
            'an older builder grows in a pass',
            `{
    let mut out = StringBuilder.empty()
    for i in 0..500 { StringBuilder.append(~out, (i, "é")) }
    StringBuilder.take(~out)
}`,
            numbers(500, '')
                .map((n) => `(${n}, "é")`)
                .join(''),
        ],
        [
            'two older builders grow in turn, beside one of the pass',
            `{
    let mut a = StringBuilder.empty()
    let mut b = StringBuilder.empty()
    for i in 0..300 {
        let mut own = StringBuilder.empty()
        StringBuilder.append(~own, "a text that needs more than the least buffer ")
        StringBuilder.append(~a, i)
        StringBuilder.append(~own, i)
        StringBuilder.append(~b, StringBuilder.byteCount(~own))
        StringBuilder.append(~own, "!")
        StringBuilder.append(~b, "\${i},")
        StringBuilder.append(~a, ",")
    }
    (StringBuilder.take(~a), StringBuilder.take(~b))
}`,
            [
                numbers(300).join(''),
                numbers(300)
                    .map((n) => `${44 + n.length}${n}`)
                    .join(''),
            ],
        ],
        [
            'a builder of an outer pass grows in an inner one',
            `{
    let mut out = StringBuilder.empty()
    for row in 0..20 {
        let mut line = StringBuilder.empty()
        for cell in 0..30 { StringBuilder.append(~line, "\${cell},") }
        StringBuilder.append(~out, StringBuilder.take(~line))
        StringBuilder.append(~out, row)
        StringBuilder.append(~line, "more")
        StringBuilder.append(~out, StringBuilder.take(~line))
    }
    StringBuilder.take(~out)
}`,
            numbers(20, '')
                .map((row) => `${numbers(30).join('')}${row}more`)
                .join(''),
        ],
        [
            'a copy grows in turn with what it was made of',
            `{
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, "first")
    let mut copy = dup(~out)
    for i in 0..200 {
        StringBuilder.append(~copy, "\${i},")
        StringBuilder.append(~out, "ab")
    }
    (StringBuilder.take(~copy), StringBuilder.take(~out))
}`,
            [`first${numbers(200).join('')}`, `first${'ab'.repeat(200)}`],
        ],
        [
            'an older builder in a record grows',
            `{
    let mut page = {title: "t", out: StringBuilder.empty()}
    for i in 0..200 { StringBuilder.append(~page.out, "\${i},") }
    (StringBuilder.take(~page.out), page.title)
}`,
            [numbers(200).join(''), 't'],
        ],
    ];
    it.each(passes)('%s', (_, source, expected) => {
        expect(rewinds(source)).toBeGreaterThan(0);
        expect(run(source)).toEqual(expected);
    });

    it('starts each run with no buffer of a constant or of the run before', () => {
        const filled = `{
    let mut out = StringBuilder.empty()
    for i in 0..200 { StringBuilder.append(~out, "\${i},") }
    StringBuilder.take(~out)
}`;
        const { bytes } = compileWasmSource(
            checkedEntry(`const whole = ${filled}
(whole == ${filled}, String.byteCount(whole))`),
            { maxMemoryPages: 16, poisonReclaimed: true },
        );
        const runs: string[] = [];
        const { instance } = runWasm(bytes, { stdout: (text) => runs.push(text) });
        const first = runs.splice(0).join('');
        for (let n = 0; n < 50; n++) {
            (instance.exports.main as () => void)();
            expect(runs.splice(0).join('')).toBe(first);
        }
        expect(first).toContain('[true,690]');
    });
});

it('keeps a shared builder as it was', () => {
    expect(
        run(`fn hold(b) {
    let mut c = dup(~b)
    StringBuilder.append(~c, "!")
    (b, StringBuilder.take(~c), b)
}
{
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, "a")
    let kept = dup(~out)
    let pair = (kept, kept)
    StringBuilder.append(~out, "b")
    let again = dup(~out)
    StringBuilder.append(~out, "c")
    let text = StringBuilder.take(~out)
    StringBuilder.append(~out, "d")
    let frozen = out
    (kept, pair, again, text, hold(kept), (frozen, frozen))
}`),
    ).toEqual(['a', ['a', 'a'], 'ab', 'abc', ['a', 'a!', 'a'], ['d', 'd']]);
});

describe('the memory of a string builder', () => {
    it('is bounded over a long loop that appends and takes', () => {
        const older = (n: number) => `{
    let mut out = StringBuilder.empty()
    let mut total = 0
    for i in 0..${n} {
        StringBuilder.append(~out, i % 10)
        StringBuilder.append(~out, (1.5, "a longer piece of text"))
        total = total + String.byteCount(StringBuilder.take(~out))
    }
    total
}`;
        const own = (n: number) => older(n).replace(/^(.*out = .*)\n([^]*in 0.*)$/m, '$2\n$1');
        for (const loop of [older, own]) expect(peak(loop(3000))).toBe(peak(loop(100)));
        expect(run(older(1000))).toBe(1000 * 32);
    });

    it('is bounded where an inner loop fills what each pass takes', () => {
        const rows = (n: number) => `{
    let mut total = 0
    for row in 0..${n} {
        let mut line = StringBuilder.empty()
        for cell in 0..100 { StringBuilder.append(~line, cell) }
        total = total + String.byteCount(StringBuilder.take(~line))
    }
    total
}`;
        expect(peak(rows(200))).toBe(peak(rows(2)));
    });

    it('grows with the text, and not with what is appended on the way', () => {
        const loop = (n: number) => `{
    let mut out = StringBuilder.empty()
    for i in 0..${n} { StringBuilder.append(~out, 'a') }
    StringBuilder.byteCount(~out)
}`;
        for (const n of [1 << 10, 1 << 14]) expect(peak(loop(n))).toBeLessThan(2 * n + 2000);
    });

    it('fails as other growth does where there is no room', () => {
        const source = `{
    let mut out = StringBuilder.empty()
    StringBuilder.append(~out, "0123456789abcdef")
    for i in 0..20 { StringBuilder.append(~out, {
        let mut twice = dup(~out)
        StringBuilder.take(~twice)
    }) }
    StringBuilder.byteCount(~out)
}`;
        expect(run(source)).toBe(1 << 24);
        const small = compileWasmSource(source, { ...options, maxMemoryPages: 16 });
        expect(() => runWasmValue(small.bytes)).toThrow('out of memory during a heap allocation');
    });
});

it('costs a program without one nothing', () => {
    const text = printWasm(
        lowerWasm(
            compile(`{ let mut total = 0
  for i in 0..9 { total = total + String.byteCount("\${i}") }
  total }`).concrete(),
        ),
    );
    expect(text).not.toContain('builder');
});
