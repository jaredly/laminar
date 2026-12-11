// Stage 6 of docs/done/platforms-plan-phase5.md: changing `Config` invalidates every generated
// parser, form, binding and bundle artifact; host changes invalidate linked builds even when the
// Laminar output is unchanged. Everything here emits without a foreign toolchain and compares the
// per-file hashes and the assembly (cache) fingerprint.
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { appendFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson } from '../../src/boundary/index.ts';
import { stableHash } from '../../src/stable-hash.ts';
import { emitArtifact, prepareProject, schemaFingerprints } from '../../src/platform-project.ts';
import { schemaEncodingVersion, schemaTransportVersion } from '../../src/schema-shapes.ts';
import { tsTarget, wasm32Emscripten } from '../../src/backend/target.ts';
import { cNativeTarget } from '../boundary/helpers.ts';
import {
    MAIN,
    SETTINGS,
    createWorkspace,
    rewriteWorkspace,
    type WorkspaceOptions,
} from './image-draw-corpus.ts';

// Each emission lowers the program in the interpreter tier; keep the matrix deliberate.
setDefaultTimeout(600_000);

const roots: string[] = [];
afterAll(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const resolvers = {
    native: () => cNativeTarget,
    'ts-browser': () => tsTarget('phase5-cache', { features: ['browser'] }),
    'wasm-browser': () => wasm32Emscripten('phase5-cache', 'emscripten-browser'),
} as const;
type Adapter = keyof typeof resolvers;
const adapters = Object.keys(resolvers) as Adapter[];

// Generated Laminar output embeds source locations, so build keys are compared only within one
// workspace root: the sources are rewritten in place, emitted, and restored.
const ws = createWorkspace();
roots.push(ws.root);
let counter = 0;

type Emitted = {
    /** The assembly cache key. */
    key: string;
    files: Map<string, string>;
    schemaFingerprint: string;
    shapeFingerprint: string;
};

function emit(adapter: Adapter): Emitted {
    const text = readFileSync(ws.file, 'utf8');
    const project = prepareProject({
        file: ws.file,
        text,
        sourceId: ws.file,
        target: adapter,
        typeErrors: 'strict',
        mode: 'dual',
        resolveTarget: resolvers[adapter],
    });
    const artifact = emitArtifact(project, {
        destination: join(ws.root, `emit-${adapter}-${counter++}`),
        cache: { mode: 'disabled' },
    });
    return {
        key: artifact.assemblyFingerprint,
        files: new Map(artifact.description.files.map((f) => [f.path, f.sha256])),
        schemaFingerprint: project.fingerprints.find((f) => f.id === 'platform-schema')!
            .fingerprint,
        shapeFingerprint: project.resolvedSchemas[0]!.fingerprint,
    };
}

/** Emit with different application sources, then restore the baseline sources. */
function emitWith(adapter: Adapter, options: Parameters<typeof rewriteWorkspace>[1]): Emitted {
    rewriteWorkspace(ws, options);
    try {
        return emit(adapter);
    } finally {
        rewriteWorkspace(ws, {});
    }
}

const SCHEMA_FILE: Record<Adapter, string | undefined> = {
    native: undefined, // native inventories stage no JavaScript artifact but are keyed by the fingerprint
    'ts-browser': 'laminar_generated/schema/config.ts',
    'wasm-browser': 'laminar_generated/schema/config.js',
};
const PROGRAM_FILE: Record<Adapter, string> = {
    native: 'generated/program.c',
    'ts-browser': 'laminar_generated/program.ts',
    'wasm-browser': 'generated/program.c',
};

const changed = (before: Emitted, after: Emitted, path: string) =>
    before.files.get(path) !== after.files.get(path);

const baseline = new Map<Adapter, Emitted>();
const base = (adapter: Adapter): Emitted => {
    let one = baseline.get(adapter);
    if (!one) baseline.set(adapter, (one = emit(adapter)));
    return one;
};

describe('baseline', () => {
    it('resolves one schema identity and artifact for every adapter', () => {
        const emitted = adapters.map((adapter) => base(adapter));
        for (const one of emitted) {
            expect(one.schemaFingerprint).toBe(emitted[0]!.schemaFingerprint);
            expect(one.shapeFingerprint).toBe(emitted[0]!.shapeFingerprint);
        }
        // The key still differs per adapter: the target and host differ.
        expect(new Set(emitted.map((one) => one.key)).size).toBe(adapters.length);
    });
});

const MAIN_WITH = (extra: string) => MAIN.replace('title: _}', `title: _, ${extra}: _}`);

const variants: {
    name: string;
    options: WorkspaceOptions;
    adapters: readonly Adapter[];
}[] = [
    {
        name: 'a Config field addition',
        options: {
            settings: SETTINGS.replace(
                '    title: String = "image",',
                '    title: String = "image",\n    /// Extra tint.\n    tint: U8 = 0,',
            ),
            main: MAIN_WITH('tint'),
        },
        adapters,
    },
    {
        name: 'a description-only change',
        options: {
            settings: SETTINGS.replace('Panel width in pixels.', 'Panel width, in pixels.'),
        },
        adapters: ['ts-browser'],
    },
    {
        name: 'a default change',
        options: { settings: SETTINGS.replace('width: U8 = 16', 'width: U8 = 24') },
        adapters: ['ts-browser'],
    },
];

describe('Config changes invalidate generated artifacts', () => {
    for (const variant of variants) {
        it(`${variant.name} changes the schema artifact, fingerprints and every build key`, () => {
            for (const adapter of variant.adapters) {
                const before = base(adapter);
                const after = emitWith(adapter, variant.options);
                expect([adapter, after.key === before.key]).toEqual([adapter, false]);
                expect(after.schemaFingerprint).not.toBe(before.schemaFingerprint);
                // The published shape covers fields, defaults and descriptions alike.
                expect(after.shapeFingerprint).not.toBe(before.shapeFingerprint);
                const file = SCHEMA_FILE[adapter];
                if (file) expect([adapter, changed(before, after, file)]).toEqual([adapter, true]);
            }
        });
    }

    it('regenerates the lowered program when a field is added', () => {
        const [variant] = variants;
        for (const adapter of adapters) {
            const after = emitWith(adapter, variant!.options);
            expect([adapter, changed(base(adapter), after, PROGRAM_FILE[adapter])]).toEqual([
                adapter,
                true,
            ]);
        }
    });

    it('changes the build key when only a wire-conversion body changes', () => {
        const wire = (guard: string): WorkspaceOptions => ({
            settings: SETTINGS.replace(
                '    title: String = "image",',
                '    title: String = "image",\n    token: Token,',
            ).replace('import pf.Rgb', 'import pf.Rgb\nimport ./Token'),
            main: MAIN_WITH('token'),
            extra: {
                'PublicWire.lm': `type PublicWire := {n: U8}\n\nimpl PublicWire {\n    derive schema\n}\n`,
                'Token.lm': `import ./PublicWire

type opaque Token := Int

impl Token {
    derive schema { wire PublicWire }
    fn decodeWire(wire: PublicWire): Schema.Result(Token, List(Schema.ValidationError)) {
        let PublicWire.{n} = wire
        if n > ${guard} then { Schema.Result.Ok(Token.(Int.fromInteger(n))) } else {
            Schema.Result.Err([Schema.error([], "small-token", "a larger token")])
        }
    }
    fn encodeWire(token: Token): Schema.Result(PublicWire, List(Schema.ValidationError)) {
        let Token.(value) = token
        Schema.Result.Ok(PublicWire.{n: U8.fromInteger(Int.fromInteger(value))})
    }
}
`,
            },
        });
        const before = emitWith('ts-browser', wire('0'));
        const after = emitWith('ts-browser', wire('1'));
        expect(after.key).not.toBe(before.key);
        // The decoder lives in generated Laminar code; the form artifact sees only the wire shape.
        expect(changed(before, after, PROGRAM_FILE['ts-browser'])).toBe(true);
        expect(after.shapeFingerprint).toBe(before.shapeFingerprint);
    });
});

describe('host and version inputs', () => {
    it('invalidates linked builds when a host source changes but Laminar output does not', () => {
        const hosts: [Adapter, string][] = [
            ['native', 'pf/host/c/main.c'],
            ['ts-browser', 'pf/host/ts-browser/host.ts'],
        ];
        for (const [adapter, path] of hosts) {
            const before = base(adapter);
            appendFileSync(
                join(ws.root, path),
                adapter === 'native' ? '\n/* host edit */\n' : '\n// host edit\n',
            );
            const after = emit(adapter);
            expect([adapter, after.key === before.key]).toEqual([adapter, false]);
            // Generated Laminar output and the schema artifact are untouched.
            expect(after.schemaFingerprint).toBe(before.schemaFingerprint);
            expect(after.files.get(PROGRAM_FILE[adapter])).toBe(
                before.files.get(PROGRAM_FILE[adapter]),
            );
        }
    });

    it('keys the platform-schema fingerprint by transport and encoding versions', () => {
        const project = prepareProject({
            file: ws.file,
            text: ws.text,
            sourceId: ws.file,
            target: 'ts-browser',
            typeErrors: 'strict',
            mode: 'dual',
            resolveTarget: resolvers['ts-browser'],
        });
        const [schema] = project.resolvedSchemas;
        const expected = (transport: number, encoding: number) =>
            stableHash(
                canonicalJson([
                    {
                        written: schema!.written,
                        identity: schema!.identity,
                        schema: schema!.fingerprint,
                        transportVersion: transport,
                        encodingVersion: encoding,
                        artifact: stableHash(schema!.artifact.module),
                    },
                ]),
            );
        const actual = schemaFingerprints(project.resolvedSchemas)[0]!.fingerprint;
        expect(actual).toBe(expected(schemaTransportVersion, schemaEncodingVersion));
        // Either version moving yields a different key, so cached bundles are rebuilt.
        expect(actual).not.toBe(expected(schemaTransportVersion + 1, schemaEncodingVersion));
        expect(actual).not.toBe(expected(schemaTransportVersion, schemaEncodingVersion + 1));
    });
});
