import { sourceEscapes } from '@/src/frontend/display.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { printableAscii, spellBytes, utf8 } from '@/src/backend/text.ts';
import { importNode } from './reachable.ts';
import type { GoFunction } from './syntax.ts';

/** A Go interpreted string literal for the UTF-8 bytes of source text. */
export function goBytes(text: string): string {
    const body = spellBytes(
        utf8(text),
        (b) => printableAscii(b) && b !== 0x22 && b !== 0x5c,
        (b) => '\\x' + b.toString(16).padStart(2, '0'),
    );
    return `"${body}"`;
}

/** Go strings are immutable UTF-8 bytes under GC, so drop and `dup` need no code. */
export function goStringRuntime(): GoFunction[] {
    return [
        {
            signature: 'func quoteDisplay(s string) string',
            uses: [importNode('strings')],
            body: [
                `return ${goBytes('"')} + strings.NewReplacer(${sourceEscapes.flatMap((pair) => pair.map(goBytes)).join(', ')}).Replace(s) + ${goBytes('"')}`,
            ],
        },
        {
            // ECMAScript Number::toString over the shortest round-tripping digits.
            signature: 'func formatNumber(x float64) string',
            uses: [importNode('math'), importNode('strconv')],
            body: [
                { head: 'if math.IsNaN(x)', body: ['return "NaN"'] },
                { head: 'if x == 0', body: ['return "0"'] },
                'sign := ""',
                { head: 'if x < 0', body: ['sign = "-"', 'x = -x'] },
                { head: 'if math.IsInf(x, 1)', body: ['return sign + "Infinity"'] },
                "scientific := strconv.FormatFloat(x, 'e', -1, 64)",
                'mark := 0',
                { head: "for scientific[mark] != 'e'", body: ['mark++'] },
                'digits := ""',
                {
                    head: 'for _, c := range scientific[:mark]',
                    body: [{ head: "if c != '.'", body: ['digits += string(c)'] }],
                },
                'exponent, _ := strconv.Atoi(scientific[mark+1:])',
                'point, count := exponent+1, len(digits)',
                'zeros := func(n int) string {',
                '\tout := ""',
                '\tfor ; n > 0; n-- {',
                '\t\tout += "0"',
                '\t}',
                '\treturn out',
                '}',
                {
                    head: 'if count <= point && point <= 21',
                    body: ['return sign + digits + zeros(point-count)'],
                },
                {
                    head: 'if 0 < point && point <= 21',
                    body: ['return sign + digits[:point] + "." + digits[point:]'],
                },
                {
                    head: 'if -6 < point && point <= 0',
                    body: ['return sign + "0." + zeros(-point) + digits'],
                },
                'out := sign + digits[:1]',
                { head: 'if count > 1', body: ['out += "." + digits[1:]'] },
                { head: 'if point > 0', body: ['return out + "e+" + strconv.Itoa(point-1)'] },
                'return out + "e-" + strconv.Itoa(1-point)',
            ],
        },
        {
            // Test protocol: a JSON string. Bytes are valid UTF-8 and pass through unescaped.
            signature: 'func printString(s string)',
            uses: [importNode('fmt')],
            body: [
                "out := []byte{'\"'}",
                {
                    head: 'for i := 0; i < len(s); i++',
                    body: [
                        'c := s[i]',
                        {
                            head: "if c == '\"' || c == '\\\\'",
                            body: ["out = append(out, '\\\\', c)"],
                        },
                        {
                            head: 'else if c < 32',
                            body: ['out = append(out, fmt.Sprintf("\\\\u%04x", c)...)'],
                        },
                        { head: 'else', body: ['out = append(out, c)'] },
                    ],
                },
                "out = append(out, '\"')",
                'fmt.Print(string(out))',
            ],
        },
    ];
}

/**
 * `appendString<n>`, which `"${s}x"` calls with the n parts that follow `s`. It is small enough for
 * Go to inline, so a short string costs what `+` does, never holds spare room, and stays on the
 * stack where it can. For a longer one, finding its buffer costs less than copying it.
 */
export function goAppendString(count: number): GoFunction {
    const parts = Array.from({ length: count }, (_, n) => `part${n}`);
    return {
        signature: `func appendString${count}(s, ${parts.join(', ')} string) string`,
        uses: ['extendString'],
        body: [
            { head: 'if len(s) < 256', body: [`return s + ${parts.join(' + ')}`] },
            `return extendString(s, ${parts.join(', ')})`,
        ],
    };
}

/**
 * `extendString` spares a loop that appends from copying all its text each time. A Go string stays
 * an immutable view of bytes; the bytes after its end can hold more text.
 *
 * Each builder in an `appendCache` is the only writer of its array. It writes only after its own
 * length, and every string made from the array ends at or before that length, so bytes that a
 * string can see are never written again. Only the string that ends exactly there is extended in
 * place. An older one, or the second of two appends to the same string, is copied: its next byte
 * is taken. The builder keeps its array alive, so a string that starts at the same address is in
 * the same array.
 *
 * A cache belongs to the goroutine that took it from the pool until it is put back, so tasks never
 * append to the same array at once. A string may be read by another task meanwhile: the bytes
 * written are not its own. The garbage collector empties the pool, so an idle buffer is not kept.
 *
 * A copy has no spare room. A buffer doubles only when its text is appended to again, so appends
 * that never find theirs cost what `+` does. Four buffers let a few loops append in turn; the one
 * used longest ago is replaced, so a string appended to once does not displace a growing one.
 */
export const goExtendDeclarations: readonly (readonly [string, string, string[]])[] = [
    ['appendCache', 'type appendCache [4]*strings.Builder', [importNode('strings')]],
    ['appendCaches', 'var appendCaches sync.Pool', [importNode('sync')]],
];
export const goExtendString: GoFunction = {
    signature: 'func extendString(s string, parts ...string) string',
    uses: [importNode('strings'), importNode('unsafe'), 'appendCache', 'appendCaches'],
    body: [
        'added := 0',
        { head: 'for _, part := range parts', body: ['added += len(part)'] },
        { head: 'if added == 0', body: ['return s'] },
        'cache, _ := appendCaches.Get().(*appendCache)',
        { head: 'if cache == nil', body: ['cache = new(appendCache)'] },
        'var buffer *strings.Builder',
        'at := 0',
        {
            head: 'for ; at < len(cache) && cache[at] != nil; at++',
            body: [
                'text := cache[at].String()',
                {
                    head: 'if len(text) == len(s) && unsafe.StringData(text) == unsafe.StringData(s)',
                    body: ['buffer = cache[at]', 'break'],
                },
            ],
        },
        {
            head: 'if buffer == nil',
            body: [
                'at = min(at, len(cache)-1)',
                'buffer = new(strings.Builder)',
                'buffer.Grow(len(s) + added)',
                'buffer.WriteString(s)',
            ],
        },
        'copy(cache[1:at+1], cache[:at])',
        'cache[0] = buffer',
        'buffer.Grow(added)',
        { head: 'for _, part := range parts', body: ['buffer.WriteString(part)'] },
        'out := buffer.String()',
        'appendCaches.Put(cache)',
        'return out',
    ],
};

/** What `goPart` mentions: a package or a package-level function. */
export function goPartUses(kind: string): string[] {
    switch (kind) {
        case 'u8':
        case 'u32':
        case 'u64':
        case 'i64':
        case 'bool':
            return [importNode('strconv')];
        case 'f64':
            return ['formatNumber'];
        default:
            return [];
    }
}

/** Go expression converting one interpolated part, by its physical storage kind. */
export function goPart(kind: string, expression: string): string {
    switch (kind) {
        case 'string':
            return expression;
        case 'u8':
        case 'u32':
        case 'u64':
            return `strconv.FormatUint(uint64(${expression}), 10)`;
        case 'i64':
            return `strconv.FormatInt(${expression}, 10)`;
        case 'char':
            return `string(${expression})`;
        case 'f64':
            return `formatNumber(${expression})`;
        case 'bool':
            return `strconv.FormatBool(${expression})`;
        default:
            throw new BackendDiagnostic(
                'unsupported-go',
                'String interpolation supports String, Char, number and Bool parts',
            );
    }
}
