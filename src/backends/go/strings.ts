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
        case 'bool':
            return `strconv.FormatBool(${expression})`;
        default:
            throw new BackendDiagnostic(
                'unsupported-go',
                'String interpolation supports String, Char, number and Bool parts',
            );
    }
}
