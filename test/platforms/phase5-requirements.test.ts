// Stage 1 of docs/done/platforms-plan-phase5.md: contract type requirements that ask for a
// schema capability, canonical resolution of the application-supplied type, and source-linked
// diagnostics. The checks are toolchain-free and adapter-independent, so every case runs
// against several selections without probing or emitting a foreign artifact.
import { describe, expect, it } from 'bun:test';
import { CompileError } from '@/src/frontend.ts';
import { MemoryModuleHost } from '@/src/modules.ts';
import { preparePlatformProject } from '@/src/platform/prepare.ts';
import type { TargetConfig } from '@/src/backend/target.ts';
import { declarationIdentity } from '@/src/frontend/identity.ts';
import { cNativeTarget, goNativeTarget } from '../boundary/helpers.ts';
import { tsTarget } from '@/src/backend/target.ts';

const ROOT = '/app/main.lm';
const PACKAGE = '/app/pf';
const CONTRACT = `${PACKAGE}/platform.lm`;
const CONFIG = `${PACKAGE}/platform.json`;

const settings = `type opaque Settings := {
    title: String,
    width: U8,
}
impl Settings {
    derive schema
}
`;

const wireSettings = `import Wire
type opaque Settings := U8
impl Settings {
    derive schema { wire Wire }
    fn decodeWire(wire: Wire): Schema.Result(Settings, List(Schema.ValidationError)) {
        let Wire.{n} = wire
        Schema.Result.Ok(Settings.(n))
    }
    fn encodeWire(value: Settings): Schema.Result(Wire, List(Schema.ValidationError)) {
        let Settings.(n) = value
        Schema.Result.Ok(Wire.make(n))
    }
}
`;

const wireModule = `type Wire := {n: U8}
impl Wire {
    derive schema
    fn make(n: U8): Wire { Wire.{n: n} }
}
`;

const profiles = [
    ['c-native', cNativeTarget],
    ['go-native', goNativeTarget],
    ['ts-node', tsTarget('phase5-stage1')],
] as const;

type PrepareOptions = {
    contract?: string;
    app?: string;
    files?: Record<string, string>;
    modules?: string[];
    profile?: (typeof profiles)[number][0];
    target?: TargetConfig;
    typeErrors?: 'strict' | 'defer';
};

function prepare(options: PrepareOptions = {}) {
    const profile = options.profile ?? 'c-native';
    const target = options.target ?? cNativeTarget;
    return preparePlatformProject({
        root: {
            id: ROOT,
            path: ROOT,
            text: `app { pf: platform "./pf" }\n${options.app ?? ''}`,
        },
        contract: {
            id: CONTRACT,
            path: CONTRACT,
            text:
                options.contract ??
                `platform "local:stage-one"\nrequires {\n    type Config derives schema\n    main :: (Config) => ()\n}\nexposes []\n`,
        },
        config: {
            id: CONFIG,
            path: CONFIG,
            text: JSON.stringify({
                schemaVersion: 1,
                id: 'local:stage-one',
                root: '.',
                adapters: [
                    {
                        id: `local:stage-one/${profile}`,
                        profile,
                        abiVersion: 1,
                        exports: { platformRun: 'platformRun' },
                    },
                ],
            }),
        },
        host: new MemoryModuleHost(options.files ?? {}),
        modules: options.modules ?? [],
        exports: ['platformRun'],
        profile,
        target,
        mode: 'dual',
        typeErrors: options.typeErrors ?? 'strict',
    });
}

const app = (extra = '') =>
    `import Settings as Config\n\nfn main(config) { () }\nfn platformRun() { 0 }\n${extra}`;
const files = (text: string) => ({ '/app/Settings.lm': text });

function failure(run: () => unknown): CompileError {
    try {
        run();
    } catch (error) {
        if (error instanceof CompileError) return error;
        throw error;
    }
    throw Error('expected the preparation to fail');
}

describe('phase 5 stage 1: requirement grammar and schema capability', () => {
    it('still accepts a plain type requirement', () => {
        const prepared = prepare({
            contract: `platform "local:stage-one"\nrequires {\n    type Config\n    main :: (Config) => ()\n}\nexposes []\n`,
            app: app(),
            files: files(`type opaque Settings := {title: String}\n`),
        });
        expect(prepared.resolvedSchemas).toEqual([]);
    });

    it('resolves a type declared in the application root', () => {
        const prepared = prepare({
            app: `type Config := {title: String}\nimpl Config { derive schema }\n\nfn main(config) { () }\nfn platformRun() { 0 }\n`,
        });
        expect(prepared.resolvedSchemas).toHaveLength(1);
        const schema = prepared.resolvedSchemas[0]!;
        expect(schema.written).toBe('Config');
        expect(schema.identity).toBe(declarationIdentity(ROOT, ['Config']));
        expect(schema.artifact.typeName).toBe('ConfigInput');
        expect(schema.artifact.descriptor).toMatchObject({ kind: 'record' });
        expect(schema.fingerprint).toMatch(/^[0-9a-zA-Z]+$/);
    });

    it('preserves the imported type identity through an alias', () => {
        const prepared = prepare({ app: app(), files: files(settings) });
        expect(prepared.resolvedSchemas).toHaveLength(1);
        expect(prepared.resolvedSchemas[0]!.identity).toBe(
            declarationIdentity('/app/Settings.lm', ['Settings']),
        );
        expect(prepared.resolvedSchemas[0]!.member).toContain('.schema');
    });

    it('accepts an owner-authored wire conversion without exposing its backing', () => {
        const prepared = prepare({
            app: app(),
            files: { '/app/Settings.lm': wireSettings, '/app/Wire.lm': wireModule },
        });
        const schema = prepared.resolvedSchemas[0]!;
        expect(schema.identity).toBe(declarationIdentity('/app/Settings.lm', ['Settings']));
        expect(schema.artifact.descriptor).toMatchObject({
            kind: 'record',
            fields: [{ key: 'n', shape: { kind: 'scalar', name: 'U8' } }],
        });
    });

    it('is identical under every adapter selection', () => {
        const identities = profiles.map(([profile, target]) => {
            const prepared = prepare({ app: app(), files: files(settings), profile, target });
            return prepared.resolvedSchemas[0]!.identity;
        });
        expect(new Set(identities).size).toBe(1);
        expect([...new Set(identities)]).toEqual([
            declarationIdentity('/app/Settings.lm', ['Settings']),
        ]);
    });
});

describe('phase 5 stage 1: requirement diagnostics', () => {
    it('reports a missing type as platform/missing-type in the contract', () => {
        const error = failure(() =>
            prepare({
                contract: `platform "local:stage-one"\nrequires {\n    type Config derives schema\n}\nexposes []\n`,
                app: 'fn platformRun() { 0 }\n',
            }),
        );
        const diagnostic = error.diagnostics[0]!;
        expect(diagnostic.code).toBe('platform/missing-type');
        expect(diagnostic.primary?.sourceId).toBe(CONTRACT);
    });

    it('distinguishes an owner that never published a schema', () => {
        const error = failure(() =>
            prepare({
                app: app(),
                files: files(`type opaque Settings := {title: String}\n`),
            }),
        );
        expect(error.diagnostics[0]!.code).toBe('platform/missing-schema');
        expect(error.diagnostics[0]!.primary?.sourceId).toBe(CONTRACT);
        expect(error.diagnostics[0]!.related[0]?.sourceId).toBe('/app/Settings.lm');
    });

    it('rejects a requested schema whose shape was refused, carrying the schema code', () => {
        const error = failure(() =>
            prepare({
                app: app(),
                files: files(
                    `type Settings := {callback: () ={![]}> Int}\nimpl Settings { derive schema }\n`,
                ),
                typeErrors: 'defer',
            }),
        );
        const diagnostic = error.diagnostics[0]!;
        expect(diagnostic.code).toBe('platform/schema-invalid');
        expect(diagnostic.primary?.sourceId).toBe(CONTRACT);
        expect(diagnostic.message).toContain('schema-unsupported');
    });

    it('reports recursive and linear requested schemas as platform/schema-invalid', () => {
        for (const text of [
            `type Settings := {next: Settings}\nimpl Settings { derive schema }\n`,
            `type linear Handle := Int\ntype Settings := {handle: Handle}\nimpl Settings { derive schema }\n`,
        ]) {
            const error = failure(() =>
                prepare({ app: app(), files: files(text), typeErrors: 'defer' }),
            );
            expect(error.diagnostics[0]!.code).toBe('platform/schema-invalid');
        }
        const recursive = failure(() =>
            prepare({
                app: app(),
                files: files(
                    `type Settings := {next: Settings}\nimpl Settings { derive schema }\n`,
                ),
                typeErrors: 'defer',
            }),
        );
        expect(recursive.diagnostics[0]!.message).toContain('schema-cycle');
    });

    it('rejects unknown and duplicate derivations at the requirement', () => {
        for (const requirement of [
            'type Config derives bogus',
            'type Config derives schema schema',
        ]) {
            const error = failure(() =>
                prepare({
                    contract: `platform "local:stage-one"\nrequires {\n    ${requirement}\n    main :: (Config) => ()\n}\nexposes []\n`,
                    app: app(),
                    files: files(settings),
                }),
            );
            expect(error.diagnostics[0]!.code).toBe('platform/unsupported-derivation');
            expect(error.diagnostics[0]!.primary?.sourceId).toBe(CONTRACT);
        }
    });

    it('reports the same failure under every adapter selection', () => {
        const codes = profiles.map(([profile, target]) => {
            const error = failure(() =>
                prepare({
                    app: app(),
                    files: files(`type opaque Settings := {title: String}\n`),
                    profile,
                    target,
                }),
            );
            return error.diagnostics[0]!.code;
        });
        expect(new Set(codes)).toEqual(new Set(['platform/missing-schema']));
    });
});

describe('phase 5 stage 1: value requirements remain linked', () => {
    const canvas = `type Canvas := {width: U8}\n`;
    const lensContract = `platform "local:stage-one"\nrequires {\n    type Config derives schema\n    main :: (Config, mut ~Canvas) => ()\n}\nexposes [Canvas]\n`;

    it('reports entry-needs-main at the first expression when the contract takes arguments', () => {
        const text = 'import Settings as Config\nimport pf.Canvas\n\n()\n';
        const error = failure(() =>
            prepare({
                contract: lensContract,
                modules: ['Canvas'],
                files: { ...files(settings), '/app/pf/Canvas.lm': canvas },
                app: text,
                typeErrors: 'defer',
            }),
        );
        expect(error.diagnostics.map((d) => d.code)).toEqual(['platform/entry-needs-main']);
        const diagnostic = error.diagnostics[0]!;
        expect(diagnostic.message).toContain('Define `fn main(...)`');
        expect(diagnostic.message).toContain('(Config, mut ~Canvas) => ()');
        expect(diagnostic.primary?.sourceId).toBe(ROOT);
        expect(diagnostic.primary?.span.start).toBe(error.sources!.get(ROOT).text.indexOf('()'));
    });

    it('uses the entire authored root when there is no appended link source', () => {
        const prepared = prepare({
            contract: `platform "local:stage-one"\nrequires { main :: () => () }\nexposes []\n`,
            app: 'fn platformRun() {\n    main()\n    0\n}\n()',
        });
        expect(prepared.validate().ok).toBe(true);
    });

    it('reports entry-needs-main for main and keeps helper mismatches without an implicit note', () => {
        for (const name of ['main', 'helper']) {
            const error = failure(() =>
                prepare({
                    contract: `platform "local:stage-one"
requires {
    main :: () => ${name === 'main' ? 'Int' : '()'}
    helper :: () => ()
}
exposes []
`,
                    app: `fn platformRun() { 0 }\nfn helper() { ${name === 'helper' ? '1' : '()'} }\n()`,
                }),
            );
            if (name === 'main') {
                expect(error.diagnostics.map((d) => d.code)).toEqual(['platform/entry-needs-main']);
                const diagnostic = error.diagnostics[0]!;
                expect(diagnostic.message).toContain('Int');
                expect(diagnostic.primary?.sourceId).toBe(ROOT);
            } else {
                expect(error.diagnostics.map((d) => d.code)).toEqual(['type-mismatch']);
                const diagnostic = error.diagnostics[0]!;
                expect(diagnostic.primary?.label).toBe('required helper interface');
                expect(diagnostic.related.some((r) => r.label.includes('implicit'))).toBe(false);
            }
        }
    });

    it('keeps missing-requirement for a non-function main requirement', () => {
        // Entry synthesis applies only to a callable `main` contract; `main :: Int` is a value
        // requirement and top-level expressions cannot supply it.
        const error = failure(() =>
            prepare({
                contract: `platform "local:stage-one"\nrequires { main :: Int }\nexposes []\n`,
                app: 'fn platformRun() { 0 }\n1',
            }),
        );
        expect(error.diagnostics.map((d) => d.code)).toEqual(['platform/missing-requirement']);
        expect(error.diagnostics[0]!.message).toBe('Application must supply value main');
    });

    it('matches a lens parameter and preserves the application source position on mismatch', () => {
        const prepared = prepare({
            contract: lensContract,
            modules: ['Canvas'],
            files: { ...files(settings), '/app/pf/Canvas.lm': canvas },
            app: `import Settings as Config\nimport pf.Canvas\n\nfn main(config, mut ~canvas) { () }\nfn platformRun() { 0 }\n`,
        });
        expect(prepared.resolvedSchemas[0]!.identity).toBe(
            declarationIdentity('/app/Settings.lm', ['Settings']),
        );

        const error = failure(() =>
            prepare({
                contract: lensContract,
                modules: ['Canvas'],
                files: { ...files(settings), '/app/pf/Canvas.lm': canvas },
                app: `import Settings as Config\nimport pf.Canvas\n\nfn main(config) { () }\nfn platformRun() { 0 }\n`,
            }),
        );
        expect(error.diagnostics[0]!.primary?.sourceId).toBe(ROOT);
        expect(error.diagnostics[0]!.primary?.label).toContain('required main interface');
        expect(error.diagnostics[0]!.related.map((r) => r.label)).not.toContain(
            "`main` is implicit: it is made from this file's top-level expressions",
        );
    });
});

// A contract whose result is not unit needs an explicit main; a synthesized entry returns `()`
// (decision 2 of docs/done/retire-implicit-main.md).
describe('phase 5 stage 1: non-unit contract without main (retire-implicit-main decision 2)', () => {
    it('reports platform/entry-needs-main when a non-unit contract has no main', () => {
        const error = failure(() =>
            prepare({
                contract: `platform "local:stage-one"\nrequires { main :: () => Int }\nexposes []\n`,
                app: 'fn platformRun() { 0 }\n1\n',
            }),
        );
        expect(error.diagnostics.map((d) => d.code)).toEqual(['platform/entry-needs-main']);
        expect(error.diagnostics[0]!.message).toContain('Int');
    });
});
