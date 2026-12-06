// Stage 5 of docs/plans/derive-schema-plan.md: an application-supplied type.
//
// The root imports `Settings as Config`. The alias preserves Settings' canonical identity and
// its schema capability; no second Config type or export map is manufactured. One Config
// drives a descriptor-walking CLI, a descriptor-walking form model and the generated
// `ConfigInput` JavaScript validator without application-specific parser or UI code.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFileSync } from 'node:fs';
import { analyzeProgram, checkProgram, MemoryModuleHost } from '../src/modules.ts';
import { resolveApplicationSchema } from '../src/schema-js.ts';
import { collectSchemaShapes, schemaFingerprint } from '../src/schema-shapes.ts';
import { declarationIdentity } from '../src/frontend/identity.ts';
import { compareModuleBackends, moduleBackends } from './backend/module-backends.ts';

// Each case starts several compiler processes, which can outlast the default timeout.
setDefaultTimeout(120_000);

const directory = new URL('./schema-stage5/', import.meta.url);
const moduleNames = ['Settings.lm', 'Cli.lm', 'Form.lm', 'Text.lm'] as const;
const read = (name: (typeof moduleNames)[number]) => readFileSync(new URL(name, directory), 'utf8');
const settings = read('Settings.lm');
const files = Object.fromEntries(moduleNames.map((name) => [`/app/${name}`, read(name)]));
const root = (text: string) => ({ id: '/app/main.lm', path: '/app/main.lm', text });
const analyze = (text: string, extra: Record<string, string> = {}) =>
    analyzeProgram(root(text), {
        host: new MemoryModuleHost({ ...files, ...extra }),
        mode: 'dual',
    });
const settingsIdentity = declarationIdentity('/app/Settings.lm', ['Settings']);

describe('derive schema stage 5: application-supplied type resolution', () => {
    it('resolves the root alias to the imported type, not a second Config type', () => {
        const analysis = analyze('import Settings as Config\n1');
        const resolved = resolveApplicationSchema(analysis, 'Config', {
            typeName: 'ConfigInput',
        });
        expect(resolved.ok).toBe(true);
        if (!resolved.ok) return;
        expect(resolved.identity).toBe(settingsIdentity);
        const iface = [...analysis.interfaces.values()].find(
            (one) => one.source.path === '/app/Settings.lm',
        )!;
        expect(resolved.member).toBe(iface.schemaMembers.get(settingsIdentity)!);
        expect(resolved.artifact.typeName).toBe('ConfigInput');
        expect(resolved.artifact.declaration).toContain('export type ConfigInput = {');
        expect(resolved.artifact.declaration).toContain('"title": string');
        expect(resolved.artifact.decode).toBe('decodeConfigInput');
    });

    it('reports an unknown name and an owner without a schema separately', () => {
        const analysis = analyze('import Settings as Config\n1');
        const missing = resolveApplicationSchema(analysis, 'Absent');
        expect(missing.ok).toBe(false);
        if (!missing.ok) expect(missing.message).toContain('No type `Absent`');

        const plain = `type opaque Plain := {n: U8}\nimpl Plain {\n fn nOf(value: Plain): U8 { let Plain.{n} = value\n n }\n}\n`;
        const without = analyze('import Plain as Config\n1', { '/app/Plain.lm': plain });
        const denied = resolveApplicationSchema(without, 'Config');
        expect(denied.ok).toBe(false);
        if (!denied.ok) expect(denied.message).toContain('has not published a schema');
    });

    it('is the same identity when the type is imported under its own name', () => {
        const analysis = analyze('import Settings\n1');
        const resolved = resolveApplicationSchema(analysis, 'Settings');
        expect(resolved.ok).toBe(true);
        if (resolved.ok) expect(resolved.identity).toBe(settingsIdentity);
    });
});

describe('derive schema stage 5: one Config, generic consumers', () => {
    it('drives a CLI, a form model and POJO validation without naming an application field', async () => {
        const source = `import Settings as Config
import Cli
import Form
{
    let schema = Config.schema()
    let parsed = Cli.parse(schema, [
        "--title", "Hello", "--width", "800", "--height", "200",
        "--count", "18446744073709551615", "--preview", "true",
        "--mode", "Full", "--note", "hi",
    ])
    let summary = match parsed {
        Schema.Result.Ok(value) -> Config.summary(value)
        Schema.Result.Err(errors) -> Schema.errorsText(errors)
    }
    let rejected = match Cli.parse(schema, [
        "--title", "x", "--width", "1", "--height", "1", "--count", "1",
        "--preview", "yes", "--mode", "Wide",
    ]) {
        Schema.Result.Ok(value) -> Config.summary(value)
        Schema.Result.Err(errors) -> Schema.errorsText(errors)
    }
    (summary, rejected, Form.render(Form.controls(schema)))
}`;
        const program = checkProgram(root(source), {
            host: new MemoryModuleHost(files),
            mode: 'dual',
        });
        await compareModuleBackends(moduleBackends, program, [
            'Hello|800|200|18446744073709551615|true|Full|hi',
            'bool-token:preview|enum-case:mode',
            'title:text:The window title.,width:integer:width,height:integer:height,count:integer:count,preview:bool:Draw a preview before presenting.,mode:enum:mode,note:option:note',
        ]);
    });

    it('validates the same ConfigInput value in JavaScript', () => {
        const analysis = analyze('import Settings as Config\n1');
        const resolved = resolveApplicationSchema(analysis, 'Config', {
            typeName: 'ConfigInput',
        });
        expect(resolved.ok).toBe(true);
        if (!resolved.ok) return;
        const factory = new Function(
            `${resolved.artifact.runtime}\nreturn { ${resolved.artifact.decode} };`,
        ) as () => Record<string, (value: unknown) => { ok: boolean; errors?: unknown }>;
        const decode = factory()[resolved.artifact.decode]!;
        expect(
            decode({
                title: 'Hello',
                width: 800,
                height: 200,
                count: '18446744073709551615',
                preview: true,
                mode: 'Full',
                note: { tag: 'Some', value: 'hi' },
            }).ok,
        ).toBe(true);
        expect(
            decode({
                title: 'x',
                width: 1,
                height: 1,
                count: '1',
                preview: true,
                mode: 'Wide',
            }),
        ).toEqual({
            ok: false,
            errors: [{ path: ['mode'], code: 'enum-case', expected: 'Compact|Full' }],
        });
    });
});

describe('derive schema stage 5: artifact invalidation', () => {
    const fingerprint = (analysis: ReturnType<typeof analyze>) =>
        schemaFingerprint(settingsIdentity, collectSchemaShapes(analysis.interfaces.values()));

    it('changes for a field and for a description-only change, not for a repeat', () => {
        const base = fingerprint(analyze('import Settings as Config\n1'));
        expect(fingerprint(analyze('import Settings as Config\n1'))).toBe(base);
        const withField = analyze('import Settings as Config\n1', {
            '/app/Settings.lm': settings.replace(
                '    count: U64,\n',
                '    count: U64,\n    extra: Bool,\n',
            ),
        });
        expect(fingerprint(withField)).not.toBe(base);
        const described = analyze('import Settings as Config\n1', {
            '/app/Settings.lm': settings.replace('/// The window title.', '/// A better title.'),
        });
        expect(fingerprint(described)).not.toBe(base);
    });

    it('does not depend on where the same public shape was checked', () => {
        const here = fingerprint(analyze('import Settings as Config\n1'));
        const elsewhere = analyzeProgram(
            {
                id: '/copy/main.lm',
                path: '/copy/main.lm',
                text: 'import Settings as Config\n1',
            },
            {
                host: new MemoryModuleHost({
                    '/copy/Settings.lm': settings,
                    '/copy/Cli.lm': read('Cli.lm'),
                    '/copy/Form.lm': read('Form.lm'),
                    '/copy/Text.lm': read('Text.lm'),
                }),
                mode: 'dual',
            },
        );
        const there = schemaFingerprint(
            declarationIdentity('/copy/Settings.lm', ['Settings']),
            collectSchemaShapes(elsewhere.interfaces.values()),
        );
        expect(there).toBe(here);
    });
});
