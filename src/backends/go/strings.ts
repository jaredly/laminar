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
            // A Char as source writes it.
            signature: 'func displayChar(c rune) string',
            body: [
                'out := string(c)',
                ...[
                    ["'", "\\'"] as const,
                    ...sourceEscapes.filter(([key]) => key.length === 1),
                ].map(([key, escaped]) => ({
                    head: `if c == ${key.charCodeAt(0)}`,
                    body: [`out = ${goBytes(escaped)}`],
                })),
                `return "'" + out + "'"`,
            ],
        },
        {
            // A Float as source writes it: an integral one keeps its point.
            signature: 'func displayFloat(x float64) string',
            uses: ['formatNumber', importNode('math')],
            body: [
                { head: 'if x == 0 && math.Signbit(x)', body: ['return "-0.0"'] },
                'text := formatNumber(x)',
                {
                    head: 'if x == math.Trunc(x) && math.Abs(x) < 1e21',
                    body: ['return text + ".0"'],
                },
                'return text',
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
