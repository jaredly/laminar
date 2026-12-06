// Stage 4 of docs/plans/derive-schema-plan.md: external JavaScript artifacts and backend
// parity for checked schema operations.
//
// The TypeScript declaration and runtime validator come from the same checked shape as the
// generated Laminar codec. The parity cases run that codec on the reference evaluator, C
// (sanitized and optimized), Go and TypeScript, and compare canonical data and error codes.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { analyzeProgram, checkProgram, MemoryModuleHost } from '../src/modules.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { compileProgram, compileTs } from '../src/compiler.ts';
import { detectTarget } from '../src/backend/host.ts';
import { goTarget } from '../src/backend/target.ts';
import { buildAndRun } from '../src/backends/c/build.ts';
import { buildAndRunGo } from '../src/backends/go/build.ts';
import { buildTs } from '../src/backends/ts/build.ts';
import { backendAvailable, normalize } from './backend/backends.ts';
import { generateSchemaArtifact } from '../src/schema-js.ts';
import { declarationIdentity } from '../src/frontend/identity.ts';
import type { TypedProgram } from '../src/typed-ir/typed-ir.ts';
import { spawnSync } from 'node:child_process';

// Each case starts several compiler processes, which can outlast the default timeout.
setDefaultTimeout(120_000);

const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
const check = (text: string, files: Record<string, string>, ints?: 'default' | 'exact') =>
    checkProgram(root(text), {
        host: new MemoryModuleHost(files),
        mode: 'dual',
        ...(ints ? { ints } : {}),
    });

type Backend = 'reference' | 'native' | 'go' | 'ts';

/**
 * Run a module program's entry expression on one backend and check it. `undefined` means the
 * backend's toolchain is not installed, so the caller skips it.
 */
async function runBackend(
    name: Backend,
    program: TypedProgram,
    expected: unknown,
): Promise<unknown> {
    const wanted = normalize(expected);
    if (name === 'reference') return normalize(executeTypedProgram(program));
    if (name === 'ts') {
        const compiled = compileTs(program);
        const build = buildTs([{ name: 'schema_run', source: compiled.code, stdin: '' }]);
        try {
            const results: unknown[] = [];
            for (const run of build.runs) {
                const outcome = run.result as { result?: unknown; trap?: string };
                if (outcome.trap) throw Error(`TypeScript trapped: ${outcome.trap}`);
                results.push(normalize(outcome.result));
            }
            return results[0];
        } finally {
            build.cleanup();
        }
    }
    if (!backendAvailable(name)) return undefined;
    if (name === 'native') {
        const target = detectTarget('native');
        const { code } = compileProgram(program, '', { target });
        // The sanitized build runs at -O0 under ASan/UBSan, so a leaked intermediate fails.
        for (const options of [{ sanitize: true }, { optimize: true }])
            await buildAndRun(code, {
                compiler: 'clang',
                target,
                ...options,
                expected: [wanted],
                stdin: '',
                output: '',
            });
        return wanted;
    }
    const target = goTarget(spawnSync('go', ['version'], { encoding: 'utf8' }).stdout.trim());
    const { code } = compileProgram(program, '', { target });
    await buildAndRunGo(code, { target, expected: [wanted], stdin: '', output: '' });
    return wanted;
}

async function compare(backends: readonly Backend[], program: TypedProgram, expected: unknown) {
    for (const name of backends) {
        const actual = await runBackend(name, program, expected);
        if (actual === undefined) continue;
        expect({ backend: name, actual: actual as never }).toEqual({
            backend: name,
            actual: expected as never,
        });
    }
}

const settingsModule = `type Mode := [Compact, Full]
impl Mode { derive schema }
type opaque Settings := {
    title: String,
    i: Int,
    width: U32,
    height: U8,
    count: U64,
    ratio: Float,
    preview: Bool,
    mode: Mode,
    note: Option(Option(String)),
}
impl Settings {
    derive schema
    fn ratioOf(value: Settings): Float { let Settings.{ratio} = value
 ratio }
    fn summary(value: Settings): String {
        let Settings.{title, i, width, height, count, ratio, preview, mode, note} = value
        let notes = match note {
            Option.None -> "none"
            Option.Some(Option.None) -> "some-none"
            Option.Some(Option.Some(text)) -> "some-\${text}"
        }
        let modes = match mode {
            Mode.Compact -> "Compact"
            Mode.Full -> "Full"
        }
        "\${title}|\${i}|\${width}|\${height}|\${count}|\${ratio}|\${preview}|\${modes}|\${notes}"
    }
}
`;

/** The parity entry. `far` is an Int value whose admission depends on the integer policy. */
const paritySource = (far: string) => `import Settings
fn repeat(schema, n) {
    if n == 0 then { "done" } else {
        let _ = match Schema.decode(schema, Schema.Input.IRecord([])) {
            Schema.Result.Ok(_) -> "ok"
            Schema.Result.Err(_) -> "bad"
        }
        repeat(schema, n - 1)
    }
}
{
    let schema = Settings.schema()
    let entries = fn (title, i, count, ratio, note) { [
        ("title", Schema.Input.IString(title)),
        ("i", Schema.Input.IInteger(i)),
        ("width", Schema.Input.IInteger("4294967295")),
        ("height", Schema.Input.IInteger("200")),
        ("count", Schema.Input.IInteger(count)),
        ("ratio", Schema.Input.IFloat(ratio)),
        ("preview", Schema.Input.IBool(true)),
        ("mode", Schema.Input.IEnum("Full")),
        ("note", note),
    ] }
    let show = fn (entries) {
        match Schema.decode(schema, Schema.Input.IRecord(entries)) {
            Schema.Result.Ok(value) -> match Schema.encode(schema, value) {
                Schema.Result.Ok(encoded) -> match Schema.decode(schema, encoded) {
                    Schema.Result.Ok(again) -> Settings.summary(again)
                    Schema.Result.Err(errors) -> Schema.errorsText(errors)
                }
                Schema.Result.Err(errors) -> Schema.errorsText(errors)
            }
            Schema.Result.Err(errors) -> Schema.errorsText(errors)
        }
    }
    let none = Schema.Input.INone
    let someNone = Schema.Input.ISome(Schema.Input.INone)
    let someSome = fn (text) { Schema.Input.ISome(Schema.Input.ISome(Schema.Input.IString(text))) }
    let good = entries("héllo 🐈", "${far}", "18446744073709551615", 0.0 * (0.0 - 1.0), someSome("inner"))
    let omitted = [("title", Schema.Input.IString("t"))]
    let extra = [("title", Schema.Input.IString("t")), ("i", Schema.Input.IInteger("1")),
                 ("width", Schema.Input.IInteger("1")), ("height", Schema.Input.IInteger("1")),
                 ("count", Schema.Input.IInteger("1")), ("count", Schema.Input.IInteger("2")),
                 ("ratio", Schema.Input.IFloat(1.5)), ("preview", Schema.Input.IBool(false)),
                 ("mode", Schema.Input.IEnum("Compact")), ("note", Schema.Input.INone),
                 ("zzz", Schema.Input.IBool(true)), ("aaa", Schema.Input.IBool(true))]
    let ratio = match Schema.decode(schema, Schema.Input.IRecord(good)) {
        Schema.Result.Ok(value) -> Settings.ratioOf(value)
        Schema.Result.Err(_) -> 1.0
    }
    ([show(good),
      show(omitted),
      show(extra),
      show(entries("t", "1", "1", 1.5, none)),
      show(entries("t", "1", "1", 1.5, someNone)),
      show(entries("t", "1", "1", 1.5, someSome("deep"))),
      repeat(schema, 40)], ratio)
}`;

const intModule = `type Num := {i: Int}
impl Num { derive schema }
`;
const intSource = (cases: readonly string[]) => `import Num
{
    let schema = Num.schema()
    let show = fn (text) {
        match Schema.decode(schema, Schema.Input.IRecord([("i", Schema.Input.IInteger(text))])) {
            Schema.Result.Ok(value) -> match Schema.encode(schema, value) {
                Schema.Result.Ok(Schema.Input.IRecord([(_, Schema.Input.IInteger(again))])) -> again
                _ -> "encode"
            }
            Schema.Result.Err(errors) -> Schema.errorsText(errors)
        }
    }
    [${cases.map((text) => `show(${JSON.stringify(text)})`).join(', ')}]
}`;

const artifact = () => {
    const analysis = analyzeProgram(root('import Settings\n1'), {
        host: new MemoryModuleHost({ '/app/Settings.lm': settingsModule }),
        mode: 'dual',
    });
    return generateSchemaArtifact(
        analysis.interfaces.values(),
        declarationIdentity('/app/Settings.lm', ['Settings']),
    );
};
type Result = {
    ok: boolean;
    value?: unknown;
    errors?: { path: string[]; code: string; expected: string }[];
};
const runtime = () => {
    const a = artifact();
    const factory = new Function(
        `${a.runtime}\nreturn { ${a.decode}, ${a.encode} };`,
    ) as () => Record<string, (value: unknown) => Result>;
    return factory();
};
const codes = (result: Result) =>
    result.errors?.map((one) => `${one.code}:${one.path.join('.')}`) ?? [];

const value = (overrides: Record<string, unknown> = {}) => ({
    title: 'héllo 🐈',
    i: '9007199254740991',
    width: 4294967295,
    height: 200,
    count: '18446744073709551615',
    ratio: 1.5,
    preview: true,
    mode: 'Full',
    note: { tag: 'Some', value: { tag: 'Some', value: 'inner' } },
    ...overrides,
});

describe('derive schema stage 4: external TypeScript shape', () => {
    it('declares the canonical external encoding, distinct from the nominal value', () => {
        const { typeName, declaration } = artifact();
        expect(typeName).toBe('SettingsInput');
        expect(declaration).toContain('export type SettingsInput = {');
        expect(declaration).toContain('"count": string');
        expect(declaration).toContain('"i": string');
        expect(declaration).toContain('"width": number');
        expect(declaration).toContain('"mode": "Compact" | "Full"');
        expect(declaration).toContain('readonly tag: "None"');
        expect(declaration).toContain('readonly tag: "Some"');
    });

    it('validates and canonicalizes an ordinary external value', () => {
        const a = artifact();
        const decoded = runtime()[a.decode]!(value());
        expect(decoded.ok).toBe(true);
        expect(decoded.value).toEqual(value());
        // Encoding validates the same canonical domain.
        expect(runtime()[a.encode]!(value()).ok).toBe(true);
    });

    it('reports missing, mistyped and unknown properties with stable paths', () => {
        const a = artifact();
        const decode = runtime()[a.decode]!;
        expect(codes(decode({ ...value(), title: undefined }))).toEqual(['type:title']);
        expect(codes(decode({ ...value(), width: 4294967296 }))).toEqual(['integer-range:width']);
        expect(codes(decode({ ...value(), width: 1.5 }))).toEqual(['type:width']);
        expect(codes(decode({ ...value(), height: 256 }))).toEqual(['integer-range:height']);
        expect(codes(decode({ ...value(), mode: 'Wide' }))).toEqual(['enum-case:mode']);
        expect(codes(decode({ ...value(), ratio: Number.POSITIVE_INFINITY }))).toEqual([
            'non-finite:ratio',
        ]);
        expect(codes(decode({ ...value(), count: '018' }))).toEqual(['canonical-integer:count']);
        expect(codes(decode({ ...value(), count: '-1' }))).toEqual(['canonical-integer:count']);
        expect(codes(decode({ ...value(), count: '18446744073709551616' }))).toEqual([
            'integer-range:count',
        ]);
        expect(codes(decode({ ...value(), i: '9007199254740992' }))).toEqual(['integer-range:i']);
        const missing = value();
        delete (missing as { title?: unknown }).title;
        delete (missing as { note?: unknown }).note;
        // An option field may be omitted, and is then absent.
        expect(codes(decode(missing))).toEqual(['missing:title']);
        expect(codes(decode({ ...value(), zzz: true, aaa: true }))).toEqual([
            'unknown:aaa',
            'unknown:zzz',
        ]);
    });

    it('keeps nested options and exact integer text distinct', () => {
        const a = artifact();
        const decode = runtime()[a.decode]!;
        for (const note of [
            { tag: 'None' },
            { tag: 'Some', value: { tag: 'None' } },
            { tag: 'Some', value: { tag: 'Some', value: 'deep' } },
        ])
            expect(decode(value({ note })).ok).toBe(true);
        expect(decode(value({ note: { tag: 'Some' } })).errors).toEqual([
            { path: ['note'], code: 'missing', expected: 'option' },
        ]);
        expect(decode(value({ note: { tag: 'Nope' } })).errors).toEqual([
            { path: ['note'], code: 'option-tag', expected: 'None or Some' },
        ]);
        expect(decode(value({ note: { tag: 'None', extra: 1 } })).errors).toEqual([
            { path: ['note', 'extra'], code: 'unknown', expected: 'no such field' },
        ]);
        const deep = value({
            note: { tag: 'Some', value: { tag: 'Some', value: 'line\n\u{1F408}' } },
        });
        expect(decode(deep).value).toEqual(deep);
    });

    it('rejects malformed JavaScript objects without invoking accessors', () => {
        const a = artifact();
        const decode = runtime()[a.decode]!;
        class Instance {
            title = 'class';
        }
        expect(codes(decode(new Instance()))).toEqual(['shape:']);
        const accessor = value();
        Object.defineProperty(accessor, 'title', { get: () => 'from accessor', enumerable: true });
        expect(codes(decode(accessor))).toEqual(['shape:title']);
        const symbols = value() as Record<string | symbol, unknown>;
        symbols[Symbol('hidden')] = true;
        expect(codes(decode(symbols))).toEqual(['shape:']);
        // A cycle inside a nested option must not recurse forever.
        const cyclic: Record<string, unknown> = { tag: 'Some' };
        cyclic.value = cyclic;
        expect(codes(decode(value({ note: cyclic })))).toEqual(['shape:note']);
        // Null-prototype records are ordinary data.
        expect(decode(Object.assign(Object.create(null), value())).ok).toBe(true);
    });
});

describe('derive schema stage 4: prototype-sensitive keys', () => {
    const protoModule = `type Proto := {a: Bool, __proto__: Bool}
impl Proto { derive schema }
`;
    it('keeps __proto__ as data and never mutates the decoder prototype', () => {
        const analysis = analyzeProgram(root('import Proto\n1'), {
            host: new MemoryModuleHost({ '/app/Proto.lm': protoModule }),
            mode: 'dual',
        });
        const a = generateSchemaArtifact(
            analysis.interfaces.values(),
            declarationIdentity('/app/Proto.lm', ['Proto']),
        );
        const factory = new Function(`${a.runtime}\nreturn { ${a.decode} };`) as () => Record<
            string,
            (value: unknown) => Result
        >;
        const decode = factory()[a.decode]!;
        const input = JSON.parse('{"a":true,"__proto__":false}');
        const decoded = decode(input);
        expect(decoded.ok).toBe(true);
        const output = decoded.value as Record<string, unknown>;
        expect(Object.prototype.hasOwnProperty.call(output, '__proto__')).toBe(true);
        expect(output.__proto__).toBe(false);
        expect(Object.getPrototypeOf(output)).toBe(Object.prototype);
        // A missing __proto__ is an ordinary missing field, not a silently inherited value.
        expect(decode({ a: true }).errors).toEqual([
            { path: ['__proto__'], code: 'missing', expected: 'Bool' },
        ]);
    });
});

describe('derive schema stage 4: backend parity', () => {
    const backends: Backend[] = ['reference', 'native', 'go', 'ts'];

    const parityExpected = (far: string) => [
        [
            `héllo 🐈|${far}|4294967295|200|18446744073709551615|0|true|Full|some-inner`,
            'missing:i|missing:width|missing:height|missing:count|missing:ratio|missing:preview|missing:mode',
            'duplicate:count|unknown:aaa|unknown:zzz',
            't|1|4294967295|200|1|1.5|true|Full|none',
            't|1|4294967295|200|1|1.5|true|Full|some-none',
            't|1|4294967295|200|1|1.5|true|Full|some-deep',
            'done',
        ],
        // The decoded Float keeps its sign through encode and the returned value.
        { number: '-0' },
    ];

    it('agrees on canonical data and error codes, including repeated failures', async () => {
        const program = check(paritySource('9007199254740991'), {
            '/app/Settings.lm': settingsModule,
        });
        await compare(backends, program, parityExpected('9007199254740991'));
    });

    it('admits 64-bit Int extrema and signed zero under exact integers', async () => {
        const program = check(
            paritySource('9223372036854775807'),
            { '/app/Settings.lm': settingsModule },
            'exact',
        );
        await compare(backends, program, parityExpected('9223372036854775807'));
    });

    it('gives default integers their shared safe domain on every backend', async () => {
        const cases = ['9007199254740991', '9007199254740992', '-9007199254740992'];
        const program = check(intSource(cases), { '/app/Num.lm': intModule });
        await compare(backends, program, [
            '9007199254740991',
            'integer-range:i',
            'integer-range:i',
        ]);
    });

    it('reports Int 64-bit extrema through the exact domain', async () => {
        const cases = [
            '9223372036854775807',
            '-9223372036854775808',
            '9223372036854775808',
            '-9223372036854775809',
        ];
        const program = check(intSource(cases), { '/app/Num.lm': intModule }, 'exact');
        await compare(backends, program, [
            '9223372036854775807',
            '-9223372036854775808',
            'integer-range:i',
            'integer-range:i',
        ]);
    });
});
