import { describe, expect, it } from 'bun:test';
import { checkSource, compileSource, CompileError } from './backend/checked-source.ts';
import { backendAvailable, expectRun } from './backend/backends.ts';
import { cTestTarget } from './backend/test-target.ts';
import { goTarget } from '../src/backend/target.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { builtinInfoByName, builtinInfoByTarget } from '../src/frontend/builtin-docs.ts';
import { analyzeDocument } from '../src/language-service/analyze.ts';
import { documentSnapshot } from '../src/language-service/documents.ts';
import { builtinAt, completionAt, signatureAt } from '../src/language-service/queries.ts';
import { semanticTokens } from '../src/language-service/semantic-tokens.ts';
import { MemoryModuleHost } from '../src/module-graph.ts';
import { analyzeProgram } from './module-check.ts';

const source = { id: '/workspace/main.lm', path: '/workspace/main.lm' };
const standalone = (text: string) =>
    analyzeDocument({
        document: documentSnapshot('untitled:main.lm', 1, text),
        source,
        configurationRevision: 1,
    });

const semanticsProgram = `fn suffix(text: String, prefix: String): String {
    match String.stripPrefix(text, prefix) {
        Option.Some(value) -> value
        Option.None -> "<none>"
    }
}

fn nulText(): String {
    try {
        "\${Char.fromCode(0)}"
    } catch {
        _ -> ""
    }
}

{
    let nul = nulText()
    let counts = (
        String.charCount(""),
        String.charCount("héllo 😀"),
        String.charCount("e\u0301"),
        String.charCount(nul),
        String.byteCount(""),
        String.byteCount("aé€😀"),
        String.byteCount("e\u0301"),
        String.byteCount(nul)
    )
    let splits = (
        String.split("", ","),
        String.split("", ""),
        String.split("aé😀", ""),
        String.split(",a,,b,", ","),
        String.split("x::y::z", "::"),
        String.split("aaaa", "aa"),
        String.split("a😀b😀c", "😀"),
        String.split("a\${nul}b", nul)
    )
    let joins = (
        String.join([], ","),
        String.join(["", "a", "", "b", ""], ","),
        String.join(["a", "b"], ""),
        String.join(["a", "b"], "::"),
        String.join(["é", "😀"], "|"),
        String.join(["a", "b"], nul)
    )
    let prefixes = (
        suffix("hello", "he"),
        suffix("hello", "lo"),
        suffix("abc", ""),
        suffix("abc", "abc"),
        suffix("", ""),
        suffix("", "a"),
        suffix("é😀!", "é😀"),
        suffix("a\${nul}b", "a\${nul}")
    )
    let flags = (
        Char.isAsciiAlpha('a'),
        Char.isAsciiAlpha('z'),
        Char.isAsciiAlpha('A'),
        Char.isAsciiAlpha('Z'),
        Char.isAsciiAlpha('@'),
        Char.isAsciiAlpha('['),
        Char.isAsciiAlpha('\`'),
        Char.isAsciiAlpha('{'),
        Char.isAsciiAlpha('é'),
        Char.isAsciiAlpha('😀'),
        Char.isAsciiDigit('0'),
        Char.isAsciiDigit('9'),
        Char.isAsciiDigit('/'),
        Char.isAsciiDigit(':'),
        Char.isAsciiDigit('٩'),
        Char.isAsciiAlnum('a'),
        Char.isAsciiAlnum('Z'),
        Char.isAsciiAlnum('0'),
        Char.isAsciiAlnum('9'),
        Char.isAsciiAlnum('-'),
        Char.isAsciiAlnum('_'),
        Char.isAsciiAlnum(' '),
        Char.isAsciiAlnum('é')
    )
    (counts, splits, joins, prefixes, flags)
}`;

const semanticsExpected = [
    [0, 7, 2, 1, 0, 10, 3, 1],
    [
        [''],
        [],
        ['a', 'é', '😀'],
        ['', 'a', '', 'b', ''],
        ['x', 'y', 'z'],
        ['', '', ''],
        ['a', 'b', 'c'],
        ['a', 'b'],
    ],
    ['', ',a,,b,', 'ab', 'a::b', 'é|😀', 'a\0b'],
    ['llo', '<none>', 'abc', '', '', '<none>', '!', 'b'],
    [
        true,
        true,
        true,
        true,
        false,
        false,
        false,
        false,
        false,
        false,
        true,
        true,
        false,
        false,
        false,
        true,
        true,
        true,
        true,
        false,
        false,
        false,
        false,
    ],
];

const ownershipProgram = `{
    let text = "a,b"
    let parts = text.split(",")
    let joined = String.join(parts, ":")
    let first = text.charCount()
    let bytes = text.byteCount()
    let rest = match text.stripPrefix("a") {
        Option.Some(value) -> value
        Option.None -> "<none>"
    }
    let ch = 'a'
    let letter = ch.isAsciiAlnum()
    (text, parts, joined, first, bytes, rest, letter)
}`;
const ownershipExpected = ['a,b', ['a', 'b'], 'a:b', 3, 3, ',b', true];

const longText = 'ab,'.repeat(1000);
const longExpected = [true, true, 3000, 3000];
const longProgram = `{
    let text = "${longText}"
    let parts = String.split(text, ",")
    let joined = String.join(parts, ",")
    let sameLength = String.charCount(joined) == String.charCount(text) && String.byteCount(joined) == String.byteCount(text)
    (List.all(parts, fn (part) { part == "ab" || part == "" }), joined == text && sameLength, String.charCount(text), String.byteCount(text))
}`;

const emojiText = '😀'.repeat(400);
const unicodeLongProgram = `{
    let text = "${emojiText}"
    let parts = String.split(text, "")
    (String.charCount(text), String.byteCount(text), List.all(parts, fn (part) { part == "😀" }), String.join(parts, "") == text)
}`;
const unicodeLongExpected = [400, 1600, true, true];

const backends = (['reference', 'ts', 'wasm', 'native', 'go', 'linear'] as const).filter(
    (name) =>
        name === 'reference' ||
        name === 'ts' ||
        name === 'wasm' ||
        name === 'linear' ||
        backendAvailable(name),
);

describe('String and Char members', () => {
    it('ships the qualified text members with tooltips, completion and signatures', () => {
        const expected: [string, string[]][] = [
            ['String.charCount', ['String', 'Int']],
            ['String.byteCount', ['String', 'Int']],
            ['String.split', ['String', 'List(String)']],
            ['String.join', ['List(String)', 'String']],
            ['String.stripPrefix', ['String', 'Option(String)']],
            ['Char.isAsciiAlpha', ['Char', 'Bool']],
            ['Char.isAsciiDigit', ['Char', 'Bool']],
            ['Char.isAsciiAlnum', ['Char', 'Bool']],
        ];
        for (const [name, parts] of expected) {
            const info = builtinInfoByName(name);
            expect(info?.kind).toBe('function');
            expect(info?.description).toBeTruthy();
            for (const part of parts) expect(info?.signature).toContain(part);
        }
        expect(builtinInfoByName('String.stripPrefix')?.signature).toContain('Option(String)');

        const text = 'fn work() { String.split("a,b", ",") }\n';
        const analysis = standalone(text);
        const unit = analysis.units[0]!;
        expect(builtinAt(unit, text.indexOf('split') + 1)?.info).toMatchObject({
            name: 'String.split',
            kind: 'function',
        });
        const completion = completionAt(
            analysis,
            unit,
            text.indexOf('String.split') + 'String.'.length,
        );
        for (const name of ['charCount', 'byteCount', 'split', 'join', 'stripPrefix'])
            expect(completion.find(({ name: one }) => one === name)).toMatchObject({
                type: expect.any(String),
                documentation: expect.any(String),
            });
        const offset = text.indexOf('split') + 1;
        const occurrence = analysis.occurrences.find(
            (one) => one.sourceId === unit.id && one.span.start <= offset && offset < one.span.end,
        );
        expect(occurrence && builtinInfoByTarget(occurrence.target)?.name).toBe('String.split');
        expect(
            semanticTokens(analysis, unit).find(
                (token) =>
                    token.span.start === text.indexOf('split') &&
                    token.modifiers.includes('defaultLibrary'),
            ),
        ).toBeDefined();

        const charText = `fn check(ch: Char) { Char.isAsciiAlpha(ch) }\n`;
        const charAnalysis = standalone(charText);
        const charUnit = charAnalysis.units[0]!;
        expect(builtinAt(charUnit, charText.indexOf('isAsciiAlpha') + 2)?.info).toMatchObject({
            name: 'Char.isAsciiAlpha',
            kind: 'function',
        });
        const charCompletion = completionAt(
            charAnalysis,
            charUnit,
            charText.indexOf('Char.isAsciiAlpha') + 'Char.'.length,
        );
        for (const name of ['isAsciiAlpha', 'isAsciiDigit', 'isAsciiAlnum'])
            expect(charCompletion.find(({ name: one }) => one === name)).toMatchObject({
                documentation: expect.stringContaining('ASCII'),
            });
        const charOffset = charText.indexOf('isAsciiAlpha') + 2;
        const charOccurrence = charAnalysis.occurrences.find(
            (one) =>
                one.sourceId === charUnit.id &&
                one.span.start <= charOffset &&
                charOffset < one.span.end,
        );
        expect(charOccurrence && builtinInfoByTarget(charOccurrence.target)?.name).toBe(
            'Char.isAsciiAlpha',
        );
        expect(
            semanticTokens(charAnalysis, charUnit).find(
                (token) =>
                    token.span.start === charText.indexOf('isAsciiAlpha') &&
                    token.modifiers.includes('defaultLibrary'),
            ),
        ).toBeDefined();
        expect(
            signatureAt(charAnalysis, charUnit, charText.indexOf('(ch)') + 1)?.parameters,
        ).toHaveLength(1);
    });

    it('resolves qualified calls, method calls, first-class references and imports without a loader', () => {
        const files = {
            '/app/Text.lm': `type Text = []
impl Text {
    fn scalarCount(text: String): Int { text.charCount() }
    fn bytes(text: String): Int { text.byteCount() }
    fn fields(text: String): List(String) { String.split(text, ",") }
    fn joined(parts: List(String)): String { String.join(parts, ";") }
    fn withoutPrefix(text: String): Option(String) { text.stripPrefix("pre-") }
    fn letters(text: String): Bool {
        List.all(String.charList(text), fn (ch) {
            Char.isAsciiAlpha(ch) || Char.isAsciiDigit(ch)
        })
    }
    fn isAlpha(ch: Char): Bool { ch.isAsciiAlpha() }
}`,
        };
        const text = `import Text
{
    let count = String.charCount
    let bytes = String.byteCount
    let split = String.split
    let join = String.join
    let strip = String.stripPrefix
    let alpha = Char.isAsciiAlpha
    let parts = split("a,b", ",")
    let method = "a,b".split(",")
    let fromMethod = "abc".charCount()
    let joined = join(parts, ":")
    let stripResult = match strip("abc", "a") {
        Option.Some(value) -> value
        Option.None -> "<none>"
    }
    let letter = Char.isAsciiAlnum('9')
    let predicate = alpha('z')
    let imported = (
        Text.scalarCount("é😀"),
        Text.bytes("é😀"),
        Text.fields("a,b"),
        Text.joined(["a", "b"]),
        match Text.withoutPrefix("pre-x") { Option.Some(value) -> value; Option.None -> "<none>" },
        Text.letters("a9"),
        Text.isAlpha('Q')
    )
    (count("é😀"), bytes("é😀"), parts, method, fromMethod, joined, stripResult, letter, predicate, imported)
}`;
        const root = { id: '/app/main.lm', path: '/app/main.lm', text };
        const host = new MemoryModuleHost(files);
        const checked = analyzeProgram(root, { host });
        expect(checked.graph.order).toHaveLength(2);
        const program = checkSource(text, { host, source: root });
        expect(executeTypedProgram(program)).toEqual([
            2,
            6,
            ['a', 'b'],
            ['a', 'b'],
            3,
            'a:b',
            'bc',
            true,
            true,
            [2, 6, ['a', 'b'], 'a;b', 'x', true, true],
        ]);
    });

    it('checks and executes the text semantics on the reference evaluator', () => {
        expect(executeTypedProgram(checkSource(semanticsProgram))).toEqual(semanticsExpected);
        expect(executeTypedProgram(checkSource(ownershipProgram))).toEqual(ownershipExpected);
        expect(executeTypedProgram(checkSource(longProgram))).toEqual(longExpected);
        expect(executeTypedProgram(checkSource(unicodeLongProgram))).toEqual(unicodeLongExpected);
    });

    it('returns Option values for prefix matching', () => {
        expect(executeTypedProgram(checkSource('String.stripPrefix("abc", "a")'))).toEqual({
            kind: 'variant',
            name: 'Some',
            items: ['bc'],
        });
        expect(executeTypedProgram(checkSource('String.stripPrefix("abc", "b")'))).toEqual({
            kind: 'variant',
            name: 'None',
            items: [],
        });
    });

    it('keeps inputs usable and results independent', () => {
        const program = `{
    let text = "a,b"
    let parts = String.split(text, ",")
    let joined = String.join(parts, "/")
    let again = String.join(parts, "+")
    let first = String.stripPrefix(text, "a")
    let second = String.split("c,d", ",")
    (text, parts, joined, again, second, match first { Option.Some(value) -> value; Option.None -> "" })
}`;
        expect(executeTypedProgram(checkSource(program))).toEqual([
            'a,b',
            ['a', 'b'],
            'a/b',
            'a+b',
            ['c', 'd'],
            ',b',
        ]);
    });

    it('uses ordinary definitions for the Char predicates and keeps member lookups valid', () => {
        const valid = `type Local = Char
impl Local {
    fn isSpecial(value: Char): Bool { not Char.isAsciiAlnum(value) }
}
{
    let alpha = Char.isAsciiAlpha
    let digit = Char.isAsciiDigit
    let alnum = Char.isAsciiAlnum
    let allLetters = List.all(['a', '1'], fn (ch) { Char.isAsciiAlpha(ch) })
    (
        Local.isSpecial('-'),
        alpha('A'),
        digit('7'),
        alnum('z'),
        String.charList("a1").all(fn (ch) { Char.isAsciiAlnum(ch) }),
        allLetters == false
    )
}`;
        expect(executeTypedProgram(checkSource(valid))).toEqual([
            true,
            true,
            true,
            true,
            true,
            true,
        ]);
        expect(() => checkSource('String.nope("a")')).toThrow(CompileError);
        expect(() => checkSource('List.size')).toThrow(CompileError);
    });

    it('uses no loader for String or bundled Char members and drops unused bundled code', () => {
        for (const member of ['String.charCount("ab")', "Char.isAsciiAlpha('a')"]) {
            let loads = 0;
            const program = checkSource(member, {
                host: {
                    load() {
                        loads++;
                        throw Error('unexpected loader invocation');
                    },
                },
            });
            expect(loads).toBe(0);
            expect(executeTypedProgram(program)).toBe(member.startsWith('String') ? 2 : true);
        }
        expect(() => checkSource('Char.isAsciiAlpha("a")')).toThrow(CompileError);
        expect(checkSource('String.split("a,b", ",")').units).toHaveLength(1);
        const charSource = "Char.isAsciiAlpha('a')";
        const listSource = `List.map([1, 2], fn (n) { n + 1 })`;
        const charC = compileSource(charSource, { target: cTestTarget('test') }).code;
        const charGo = compileSource(charSource, { target: goTarget('test') }).code;
        const listC = compileSource(listSource, { target: cTestTarget('test') }).code;
        const listGo = compileSource(listSource, { target: goTarget('test') }).code;
        for (const text of [charC, charGo]) {
            expect(text).toContain('asciiAlpha');
            expect(text).not.toContain('mapLoop');
        }
        for (const text of [listC, listGo]) expect(text).not.toContain('asciiAlpha');
        const splitC = compileSource('String.split("a,b", ",")', {
            target: cTestTarget('test'),
        }).code;
        expect(splitC).toContain('string_split');
        expect(splitC).not.toContain('string_join');
    });

    for (const backend of backends)
        it(`${backend} executes the text members`, async () => {
            await expectRun(backend, semanticsProgram, { expected: semanticsExpected });
            await expectRun(backend, ownershipProgram, { expected: ownershipExpected });
            await expectRun(backend, longProgram, { expected: longExpected });
            await expectRun(backend, unicodeLongProgram, { expected: unicodeLongExpected });
        }, 120_000);
});
