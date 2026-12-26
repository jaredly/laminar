// Stage 2 of docs/done/platforms-plan-phase5.md: schema transport and generated
// configuration artifacts.
//
// One `Config` drives a JavaScript validator, a canonical binary `Input` encoder and the
// Laminar `Schema.decodeBytes` parser. The same bytes must produce the same nominal value and
// the same stable error codes on the reference evaluator, C, Go and TypeScript.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeProgram, checkProgram, MemoryModuleHost } from '@/test/module-check.ts';
import { generateSchemaArtifact } from '@/src/schema-js.ts';
import {
    collectSchemaShapes,
    schemaFingerprint,
    schemaTransportVersion,
} from '@/src/schema-shapes.ts';
import { declarationIdentity } from '@/src/frontend/identity.ts';
import { prepareProject, emitProject } from '@/src/platform-project.ts';
import { tsTarget, type TargetConfig } from '@/src/backend/target.ts';
import { cNativeTarget } from '../boundary/helpers.ts';
import { compareModuleBackends, moduleBackends } from '../backend/module-backends.ts';

// Compiling the schema parser through C (sanitized and optimized) and Go is slow; give the
// parity test room on a loaded machine.
setDefaultTimeout(600_000);

const fixture = readFileSync(new URL('./phase5-transport/Settings.lm', import.meta.url), 'utf8');
const files = { '/app/Settings.lm': fixture };
const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
const identity = declarationIdentity('/app/Settings.lm', ['Settings']);
const analyze = (text = 'import Settings\n1'): ReturnType<typeof analyzeProgram> =>
    analyzeProgram(root(text), { host: new MemoryModuleHost(files) });
const analysis = analyze();
const artifact = generateSchemaArtifact(analysis.interfaces.values(), identity, {
    typeName: 'ConfigInput',
});
const shapes = collectSchemaShapes(analysis.interfaces.values());

type JsResult = {
    ok: boolean;
    value?: unknown;
    bytes?: Uint8Array;
    errors?: { path: string[]; code: string; expected: string }[];
};
const jsRuntime = (() => {
    const factory = new Function(
        `${artifact.runtime}\nreturn { ${artifact.decode}, ${artifact.encode}, ${artifact.encodeInput} };`,
    ) as () => Record<string, (value: unknown) => JsResult>;
    return factory();
})();
const decode = jsRuntime[artifact.decode]!;
const encode = jsRuntime[artifact.encode]!;
const encodeInput = jsRuntime[artifact.encodeInput]!;
const codes = (result: JsResult) =>
    result.errors?.map((one) => `${one.code}:${one.path.join('.')}`) ?? [];

const canonical = {
    title: 'héllo 🐈',
    i: '9007199254740991',
    width: 4294967295,
    height: 200,
    count: '18446744073709551615',
    ratio: 1.5,
    preview: true,
    mode: 'Full',
    note: { tag: 'Some', value: { tag: 'Some', value: 'inner' } },
    // `retries` is omitted so the generated runtime and decoder supply the declared default.
};
const signedZero = {
    title: 't',
    i: '1',
    width: 1,
    height: 1,
    count: '1',
    ratio: -0,
    preview: false,
    mode: 'Compact',
    note: { tag: 'None' },
    retries: 7,
};
const bytesOf = (value: unknown): number[] => {
    const encoded = encodeInput(value);
    if (!encoded.ok || !encoded.bytes) throw Error(JSON.stringify(encoded.errors));
    return [...encoded.bytes];
};
const literal = (bytes: Iterable<number>): string =>
    `[:${[...bytes].map((byte) => `U8.fromInteger(${byte})`).join(', ')}:]`;

/** Replace one ASCII run in an encoded value, keeping its length. */
function replaceAscii(bytes: readonly number[], from: string, to: string): number[] {
    const at = Buffer.from(bytes).indexOf(from);
    if (at < 0 || from.length !== to.length) throw Error(`no ${from} in transport bytes`);
    return [...bytes.slice(0, at), ...Buffer.from(to), ...bytes.slice(at + from.length)];
}

const showFunction = `fn show(mut ~bytes: mut ~Vector(U8)): String {
    match Schema.decodeBytes(Settings.schema(), ~bytes) {
        Schema.Result.Ok(value) -> Settings.summary(value)
        Schema.Result.Err(errors) -> Schema.errorsText(errors)
    }
}
`;
const check = (text: string) => checkProgram(root(text), { host: new MemoryModuleHost(files) });

describe('phase 5 stage 2: generated configuration artifacts', () => {
    it('exports a descriptor, a validator, an encoder and a plain ES module', () => {
        expect(artifact.typeName).toBe('ConfigInput');
        expect(artifact.transportVersion).toBe(schemaTransportVersion);
        expect(artifact.encodeInput).toBe('encodeInput');
        expect(artifact.module).toContain('export type ConfigInput = {');
        expect(artifact.module).toContain('export const descriptor = __shape;');
        expect(artifact.module).toContain(
            'export { decodeConfigInput, encodeConfigInput, encodeInput };',
        );
        expect(artifact.jsModule).toContain('export const descriptor = __shape;');
        expect(artifact.jsModule).not.toContain('export type');
        expect(artifact.descriptor).toMatchObject({ kind: 'record' });
        const retries = (
            artifact.descriptor as { fields: { key: string; default?: unknown }[] }
        ).fields.find((field) => field.key === 'retries');
        expect(retries?.default).toEqual({ kind: 'int', scalar: 'U8', text: '3' });
    });

    it('validates exactly like the encoder and preserves canonical values', () => {
        expect(decode(canonical).ok).toBe(true);
        expect(encode(canonical).ok).toBe(true);
        const encoded = encodeInput(canonical);
        expect(encoded.ok).toBe(true);
        // The default was filled in before encoding, so encoding the omitted value and the
        // explicit one produce the same canonical stream.
        expect([...encoded.bytes!]).toEqual([...encodeInput({ ...canonical, retries: 3 }).bytes!]);
    });

    it('reports the same codes and paths as the validator on rejected POJOs', () => {
        const missing = { ...canonical } as Record<string, unknown>;
        delete missing.title;
        const invalid = [
            { ...canonical, mode: 'Wide' },
            { ...canonical, width: 4294967296 },
            { ...canonical, count: '-1' },
            { ...canonical, ratio: Number.POSITIVE_INFINITY },
            { ...canonical, extra: true },
            missing,
        ];
        for (const value of invalid) {
            expect(encodeInput(value)).toEqual(decode(value));
            expect(decode(value).ok).toBe(false);
        }
    });
});

describe('phase 5 stage 2: canonical transport parity', () => {
    it('decodes encoded values and reports malformed streams on every backend', async () => {
        const validBytes = bytesOf(canonical);
        const source = `import Settings
${showFunction}fn ratioOf(mut ~bytes: mut ~Vector(U8)): Float {
    match Schema.decodeBytes(Settings.schema(), ~bytes) {
        Schema.Result.Ok(value) -> Settings.ratioOf(value)
        Schema.Result.Err(_) -> 1.0
    }
}
fn hugeInput(): Vector(U8) {
    try { Vector.array(1048577, U8.fromInteger(0)) } catch {
        _ -> [:U8.fromInteger(0):]
    }
}
{
    let mut good = ${literal(validBytes)}
    let mut zero = ${literal(bytesOf(signedZero))}
    let mut badEnum = ${literal(replaceAscii(validBytes, 'Full', 'Wide'))}
    let mut empty = ${literal([])}
    let mut tag = ${literal([11])}
    let mut badBool = ${literal([1, 2])}
    let mut badUtf8 = ${literal([2, 1, 0, 0, 0, 255])}
    let mut truncated = ${literal([2, 1, 0, 0, 0])}
    let mut infinite = ${literal([4, 0, 0, 0, 0, 0, 0, 240, 127])}
    let mut trailing = ${literal([...validBytes, 0])}
    let mut deep = ${literal([...Array.from({ length: 65 }, () => 8), 7])}
    let mut huge = hugeInput()
    (show(~good), show(~zero), show(~badEnum), show(~empty), show(~tag), show(~badBool),
     show(~badUtf8), show(~truncated), show(~infinite), show(~trailing), show(~deep), show(~huge),
     ratioOf(~zero))
}`;
        const program = check(source);
        await compareModuleBackends(moduleBackends, program, [
            'héllo 🐈|9007199254740991|4294967295|200|18446744073709551615|1.5|true|Full|some-inner|3',
            // Interpolation renders signed zero as `0`; the last element returns the Float
            // itself, where the bit pattern must survive.
            't|1|1|1|1|0|false|Compact|none|7',
            'enum-case:mode',
            'transport-truncated:',
            'transport-tag:',
            'transport-malformed:',
            'transport-malformed:',
            'transport-truncated:',
            'transport-malformed:',
            'transport-trailing:',
            'transport-depth:',
            'transport-too-large:',
            { number: '-0' },
        ]);
    });

    it('reports the same typed error as the JavaScript validator for a corrupted stream', () => {
        expect(codes(decode({ ...canonical, mode: 'Wide' }))).toEqual(['enum-case:mode']);
    });
});

// Transport version 2 adds tag 9 (list) and tag 10 (case). Nothing derives a schema for them
// yet, so a hand-written schema observes what the parser produced and exercises the library's
// `decodeList` and arity helpers.
describe('platform unions 01 stage 1: list and case transport', () => {
    const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
    const text = (value: string) => [...u32(value.length), ...Buffer.from(value)];
    const str = (value: string) => [2, ...text(value)];
    const list = (...items: number[][]) => [9, ...u32(items.length), ...items.flat()];
    const rawCase = (name: string, count: number, ...items: number[][]) => [
        10,
        ...text(name),
        ...u32(count),
        ...items.flat(),
    ];
    const nested = (wrappers: number) => [
        ...Array.from({ length: wrappers }, () => [9, ...u32(1)]).flat(),
        ...list(),
    ];

    const probe = `import Settings
fn render(input: Schema.Input): String {
    match input {
        Schema.Input.IString(value) -> value
        Schema.Input.INone -> "none"
        Schema.Input.ISome(inner) -> "some \${render(inner)}"
        Schema.Input.IList(items) -> "[\${renderAll(items, "")}]"
        Schema.Input.ICase(name, items) -> "\${name}(\${renderAll(items, "")})"
        _ -> "?"
    }
}
fn renderAll(items: List(Schema.Input), acc: String): String {
    match items {
        [] -> acc
        [one, ...rest] -> renderAll(rest, if acc == "" { render(one) } else { "\${acc},\${render(one)}" })
    }
}
fn element(input: Schema.Input, path: List(String)): Schema.Result(String, List(Schema.ValidationError)) {
    match input {
        Schema.Input.INone -> Schema.Result.Ok("-")
        _ -> Schema.decodeString(Schema.Lookup.Found(input), path)
    }
}
fn joined(items: List(String), acc: String): String {
    match items {
        [] -> acc
        [one, ...rest] -> joined(rest, "\${acc}\${one}")
    }
}
fn summarize(input: Schema.Input): Schema.Result(String, List(Schema.ValidationError)) {
    match input {
        Schema.Input.IList(items) -> {
            match Schema.decodeList(items, element, ["root"]) {
                Schema.Result.Ok(values) -> Schema.Result.Ok("\${Schema.itemCount(values)}:\${joined(values, "")}")
                Schema.Result.Err(errors) -> Schema.Result.Err(errors)
            }
        }
        Schema.Input.ICase(name, items) -> {
            if Schema.hasArity(items, 2) { Schema.Result.Ok("\${name}:\${render(input)}") } else {
                Schema.Result.Err([Schema.arityError(["case"], 2)])
            }
        }
        _ -> Schema.Result.Ok(render(input))
    }
}
fn probeSchema(): Schema(String) {
    let descriptor = Schema.listKind(Schema.stringKind("String"))
    let decode = fn (input: Schema.Input): Schema.Result(String, List(Schema.ValidationError)) {
        summarize(input)
    }
    let encode = fn (value: String): Schema.Result(Schema.Input, List(Schema.ValidationError)) {
        Schema.Result.Ok(Schema.Input.IString(value))
    }
    Schema.make(descriptor, decode, encode)
}
fn show(mut ~bytes: mut ~Vector(U8)): String {
    match Schema.decodeBytes(probeSchema(), ~bytes) {
        Schema.Result.Ok(value) -> value
        Schema.Result.Err(errors) -> Schema.errorsText(errors)
    }
}
`;

    const cases: [string, number[], string][] = [
        // A version-1 value still decodes, bare and below a tag-8 Some.
        ['a version 1 string', str('v1'), 'v1'],
        ['a version 1 option', [8, ...str('x')], 'some x'],
        ['a list of strings', list(str('a'), str('b')), '2:ab'],
        ['an empty list', list(), '0:'],
        [
            'elements are reported by index',
            list(str('a'), [3, ...text('1')], [1, 1], [7]),
            'type:root.1|type:root.2',
        ],
        ['a case', rawCase('Rect', 2, str('a'), str('b')), 'Rect:Rect(a,b)'],
        ['a case with the wrong arity', rawCase('Rect', 1, str('a')), 'case-arity:case'],
        ['a nullary case', rawCase('Quit', 0), 'case-arity:case'],
        [
            'a list inside a case',
            rawCase('Pair', 2, list(str('a')), rawCase('Z', 0)),
            'Pair:Pair([a],Z())',
        ],
        ['a truncated list', [...list(str('a'), str('b'))].slice(0, -2), 'transport-truncated:'],
        ['a list without a count', [9, 1, 0], 'transport-truncated:'],
        ['a case without a name', [10], 'transport-truncated:'],
        ['a case with a truncated name', [10, ...u32(5), 97, 98], 'transport-truncated:'],
        ['a case without a payload count', [10, ...text('Rect'), 1], 'transport-truncated:'],
        [
            'a case with missing payload values',
            rawCase('Rect', 2, str('a')),
            'transport-truncated:',
        ],
        ['a list count over the limit', [9, ...u32(1048577)], 'transport-too-large:'],
        [
            'a payload count over the limit',
            [10, ...text('Rect'), ...u32(1048577)],
            'transport-too-large:',
        ],
        ['a list at the depth limit', nested(64), 'type:root.0'],
        ['a list over the depth limit', nested(65), 'transport-depth:'],
        [
            'a case over the depth limit',
            [...Array.from({ length: 65 }, () => [8]).flat(), ...rawCase('A', 0)],
            'transport-depth:',
        ],
        ['an unknown tag', [11], 'transport-tag:'],
        ['trailing bytes after a list', [...list(), 0], 'transport-trailing:'],
        [
            'a list of 300 elements',
            list(...Array.from({ length: 300 }, () => [7])),
            '300:' + '-'.repeat(300),
        ],
    ];

    // Compile time grows much faster than the bytes in a program, so large cases are on their own.
    const groups: (typeof cases)[] = [];
    let size = Infinity;
    for (const one of cases) {
        size += one[1].length;
        if (size > 200) {
            groups.push([]);
            size = one[1].length;
        }
        groups.at(-1)!.push(one);
    }
    for (const group of groups) {
        const first = cases.indexOf(group[0]!);
        it(`parses lists and cases, checks arity, and bounds counts and depth on every backend (${first + 1} to ${first + group.length} of ${cases.length})`, async () => {
            const bindings = group
                .map(([, bytes], index) => `    let mut c${index} = ${literal(bytes)}`)
                .join('\n');
            const calls = group.map((_, index) => `show(~c${index})`).join(', ');
            const program = check(`${probe}{\n${bindings}\n    (${calls})\n}`);
            const expected = group.map(([, , result]) => result);
            // One value in parentheses is that value, not a tuple.
            await compareModuleBackends(
                moduleBackends,
                program,
                expected.length === 1 ? expected[0] : expected,
            );
        });
    }
});

describe('phase 5 stage 2: fingerprinting', () => {
    it('includes the transport version so a format change invalidates artifacts', () => {
        const current = schemaFingerprint(identity, shapes);
        expect(current).toBe(
            schemaFingerprint(identity, shapes, { transportVersion: schemaTransportVersion }),
        );
        expect(
            schemaFingerprint(identity, shapes, { transportVersion: schemaTransportVersion + 1 }),
        ).not.toBe(current);
    });

    it('keys the platform build by identity, shape, versions and the generated artifact', () => {
        const project = workspace();
        try {
            const ts = prepareProject(project.request('ts', () => tsTarget('stage2')));
            const native = prepareProject(project.request('native', () => cNativeTarget));
            const schema = (one: typeof ts) =>
                one.fingerprints.find((entry) => entry.id === 'platform-schema')?.fingerprint;
            expect(schema(ts)).toBeDefined();
            expect(schema(native)).toBe(schema(ts));

            const emittedTs = emitProject(ts);
            expect(emittedTs.files.map((file) => file.path)).toContain(
                'laminar_generated/schema/config.ts',
            );
            const configModule = emittedTs.files.find(
                (file) => file.path === 'laminar_generated/schema/config.ts',
            )!.text;
            // The external type follows the contract requirement through the `Settings` alias.
            expect(configModule).toContain('export type ConfigInput = {');
            expect(configModule).toContain('function encodeInput(value)');
            // Native inventories carry no JavaScript artifact, but keep the same key.
            expect(emitProject(native).files.map((file) => file.path)).not.toContain(
                'laminar_generated/schema/config.ts',
            );
        } finally {
            project.cleanup();
        }
    });
});

// A minimal explicit-platform workspace: one schema-requiring contract and host trees for the
// tool-free emissions. It is written to a fresh directory so no example package is modified.
function workspace() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-phase5-transport-')));
    mkdirSync(join(root, 'pf/host/c'), { recursive: true });
    mkdirSync(join(root, 'pf/host/go'), { recursive: true });
    mkdirSync(join(root, 'pf/host/ts'), { recursive: true });
    mkdirSync(join(root, 'app'), { recursive: true });
    writeFileSync(
        join(root, 'pf/platform.lm'),
        `platform "local:transport"
requires {
    type Config derives schema
    main :: (Config) => ()
}
exposes []
`,
    );
    writeFileSync(
        join(root, 'pf/platform.json'),
        JSON.stringify({
            schemaVersion: 2,
            id: 'local:transport',
            modules: [],
            entries: ['platformRun'],
            adapters: {
                'c-native': {
                    product: 'executable',
                    assembly: { sources: ['host/c/main.c'] },
                },
                'go-native': {
                    product: 'executable',
                    assembly: { module: 'host/go' },
                },
                'ts-node': {
                    product: 'executable',
                    assembly: { module: 'host/ts', entry: 'driver.ts' },
                },
            },
        }),
    );
    writeFileSync(join(root, 'pf/entry.lm'), 'fn platformRun() { 0 }\n');
    writeFileSync(join(root, 'pf/host/c/main.c'), 'int main(void) { return 0; }\n');
    writeFileSync(join(root, 'pf/host/go/go.mod'), 'module probe\n\ngo 1.20\n');
    writeFileSync(join(root, 'pf/host/ts/driver.ts'), 'export const probe = 0;\n');
    writeFileSync(
        join(root, 'app/Settings.lm'),
        'type opaque Settings = {title: String, width: U8}\nimpl Settings { derive schema }\n',
    );
    const file = join(root, 'app/main.lm');
    writeFileSync(
        file,
        'app { pf: platform "../pf" }\nimport Settings as Config\n\nfn main(config) { () }\n',
    );
    const text = readFileSync(file, 'utf8');
    return {
        request: (target: string, resolveTarget: () => TargetConfig) => ({
            file,
            text,
            sourceId: file,
            target,
            typeErrors: 'strict' as const,
            resolveTarget,
        }),
        cleanup: () => rmSync(root, { recursive: true, force: true }),
    };
}
