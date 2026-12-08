// Stage 2 of docs/plans/platforms-plan-phase5.md: schema transport and generated
// configuration artifacts.
//
// One `Config` drives a JavaScript validator, a canonical binary `Input` encoder and the
// Laminar `Schema.decodeBytes` parser. The same bytes must produce the same nominal value and
// the same stable error codes on the reference evaluator, C, Go and TypeScript.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeProgram, checkProgram, MemoryModuleHost } from '../../src/modules.ts';
import { generateSchemaArtifact } from '../../src/schema-js.ts';
import {
    collectSchemaShapes,
    schemaFingerprint,
    schemaTransportVersion,
} from '../../src/schema-shapes.ts';
import { declarationIdentity } from '../../src/frontend/identity.ts';
import { prepareProject, emitProject } from '../../src/platform-project.ts';
import { tsTarget, type TargetConfig } from '../../src/backend/target.ts';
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
    analyzeProgram(root(text), { host: new MemoryModuleHost(files), mode: 'dual' });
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

const showFunction = `fn show(~bytes: ~Vector(U8)): String {
    match Schema.decodeBytes(Settings.schema(), ~bytes) {
        Schema.Result.Ok(value) -> Settings.summary(value)
        Schema.Result.Err(errors) -> Schema.errorsText(errors)
    }
}
`;
const check = (text: string) =>
    checkProgram(root(text), { host: new MemoryModuleHost(files), mode: 'dual' });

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
${showFunction}fn ratioOf(~bytes: ~Vector(U8)): Float {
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
    let mut tag = ${literal([9])}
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

describe('phase 5 stage 2: fingerprinting', () => {
    it('includes the transport version so a format change invalidates artifacts', () => {
        const current = schemaFingerprint(identity, shapes);
        expect(current).toBe(
            schemaFingerprint(identity, shapes, { transportVersion: schemaTransportVersion }),
        );
        expect(schemaFingerprint(identity, shapes, { transportVersion: 2 })).not.toBe(current);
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
            schemaVersion: 1,
            id: 'local:transport',
            root: '.',
            modules: [],
            entries: ['platformRun'],
            adapters: [
                {
                    id: 'local:transport/c-native',
                    profile: 'c-native',
                    abiVersion: 1,
                    exports: { platformRun: 'app_run' },
                    product: 'executable',
                    assembly: { sources: ['host/c/main.c'] },
                },
                {
                    id: 'local:transport/go-native',
                    profile: 'go-native',
                    abiVersion: 1,
                    exports: { platformRun: 'Run' },
                    product: 'executable',
                    assembly: { module: 'host/go' },
                },
                {
                    id: 'local:transport/ts-node',
                    profile: 'ts-node',
                    abiVersion: 1,
                    exports: { platformRun: 'platformRun' },
                    product: 'executable',
                    assembly: { module: 'host/ts', entry: 'driver.ts' },
                },
            ],
        }),
    );
    writeFileSync(join(root, 'pf/host/c/main.c'), 'int main(void) { return 0; }\n');
    writeFileSync(join(root, 'pf/host/go/go.mod'), 'module probe\n\ngo 1.20\n');
    writeFileSync(join(root, 'pf/host/ts/driver.ts'), 'export const probe = 0;\n');
    writeFileSync(
        join(root, 'app/Settings.lm'),
        'type opaque Settings := {title: String, width: U8}\nimpl Settings { derive schema }\n',
    );
    const file = join(root, 'app/main.lm');
    writeFileSync(
        file,
        'app { pf: platform "../pf" }\nimport Settings as Config\n\nfn main(config) { () }\nfn platformRun() { 0 }\n',
    );
    const text = readFileSync(file, 'utf8');
    return {
        request: (target: string, resolveTarget: () => TargetConfig) => ({
            file,
            text,
            sourceId: file,
            target,
            typeErrors: 'strict' as const,
            mode: 'dual' as const,
            resolveTarget,
        }),
        cleanup: () => rmSync(root, { recursive: true, force: true }),
    };
}
