// Execution helpers shared by the schema conformance fixture tests (and ad-hoc inspection).
//
// The conformance fixtures describe accepted values in the external JavaScript encoding
// (`value`, the same JSON-ish shape the generated `TInput` declaration describes) and rejected
// values either as an external value, as an explicit `Schema.Input` source expression, or as a
// validator-only JavaScript value built by a function. These helpers turn a fixture's modules
// and root type into the checked program and artifact the current codecs consume, and render an
// external value as a `Schema.Input` expression for the Laminar codec.

import { analyzeProgram, MemoryModuleHost } from '../../module-check.ts';
import { generateSchemaArtifact, type SchemaArtifact } from '../../../src/schema-js.ts';
import { declarationIdentity } from '../../../src/frontend/identity.ts';
import { collectSchemaShapes } from '../../../src/schema-shapes.ts';

export type FixtureShape = {
    name?: string;
    kind: string;
    rec?: readonly string[];
    cases?: readonly { name: string; payload?: readonly FixtureShape[] }[];
    payload?: readonly FixtureShape[];
    fields?: readonly { key: string; shape: FixtureShape }[];
    inner?: FixtureShape;
    item?: FixtureShape;
    identity?: string;
    [key: string]: unknown;
};

export type FixtureModuleInput = {
    root: { path: string; type: string; alias?: string };
    modules: Readonly<Record<string, string>>;
    ints?: 'default' | 'exact';
};

export function rootImport(fixture: FixtureModuleInput): string {
    const name = fixture.root.type;
    return fixture.root.alias ? `${name} as ${fixture.root.alias}` : name;
}

export function rootAccessor(fixture: FixtureModuleInput): string {
    return fixture.root.alias ?? fixture.root.type;
}

export function analyzeFixture(fixture: FixtureModuleInput) {
    return analyzeProgram(
        {
            id: '/app/main.lm',
            path: '/app/main.lm',
            text: `import ${rootImport(fixture)}\n1`,
        },
        {
            host: new MemoryModuleHost(fixture.modules as Record<string, string>),
            ...(fixture.ints ? { ints: fixture.ints } : {}),
        },
    );
}

export function identityOf(fixture: FixtureModuleInput): string {
    return declarationIdentity(fixture.root.path, [fixture.root.type]);
}

export function artifactOf(
    fixture: FixtureModuleInput,
    analysis = analyzeFixture(fixture),
): SchemaArtifact {
    return generateSchemaArtifact(analysis.interfaces.values(), identityOf(fixture), {
        ...(fixture.ints ? { ints: fixture.ints } : {}),
    });
}

export function shapesOf(fixture: FixtureModuleInput) {
    return collectSchemaShapes(analyzeFixture(fixture).interfaces.values());
}

/** Nodes labelled `rec` map their identities to the expansion a back-edge refers to. */
export function collectRecursiveRefs(shape: FixtureShape): Map<string, FixtureShape> {
    const refs = new Map<string, FixtureShape>();
    const walk = (node: FixtureShape): void => {
        if (Array.isArray(node.rec))
            for (const identity of node.rec) if (!refs.has(identity)) refs.set(identity, node);
        if (node.kind === 'option' && node.inner) walk(node.inner);
        if (node.kind === 'list' && node.item) walk(node.item);
        if (node.kind === 'union')
            for (const one of node.cases ?? []) for (const item of one.payload ?? []) walk(item);
        if (node.kind === 'record') for (const field of node.fields ?? []) walk(field.shape);
    };
    walk(shape);
    return refs;
}

const floatSource = (value: number): string => {
    if (Object.is(value, -0)) return '0.0 * (0.0 - 1.0)';
    return Number.isInteger(value) ? `${value}.0` : `${value}`;
};

/** A `Schema.Input` expression for a value that does not fit the target shape. */
export function looseInputSource(value: unknown): string {
    if (value === null || value === undefined) return 'Schema.Input.INone';
    if (typeof value === 'boolean') return `Schema.Input.IBool(${value})`;
    if (typeof value === 'number') return `Schema.Input.IFloat(${floatSource(value)})`;
    if (typeof value === 'string') return `Schema.Input.IString(${JSON.stringify(value)})`;
    if (Array.isArray(value))
        return `Schema.Input.IList([${value.map(looseInputSource).join(', ')}])`;
    if (typeof value === 'object')
        return `Schema.Input.IRecord([${Object.entries(value)
            .map(
                ([key, one]) =>
                    `Schema.InputField.{key: ${JSON.stringify(key)}, value: ${looseInputSource(one)}}`,
            )
            .join(', ')}])`;
    return 'Schema.Input.INone';
}

/**
 * A `Schema.Input` expression for an external value under a descriptor shape. Values outside the
 * descriptor still convert to the Input constructor that best matches their JavaScript kind, so
 * the Laminar decoder can report the same shape/type/canonical error path as the JS validator.
 */
export function externalToLaminarInput(
    value: unknown,
    shape: FixtureShape,
    refs: ReadonlyMap<string, FixtureShape> = collectRecursiveRefs(shape),
    prefix = 'Schema.Input.',
): string {
    const recurse = (one: unknown, at: FixtureShape) =>
        externalToLaminarInput(one, at, refs, prefix);
    switch (shape.kind) {
        case 'scalar':
            switch (shape.name) {
                case 'Bool':
                    return typeof value === 'boolean'
                        ? `${prefix}IBool(${value})`
                        : looseInputSource(value);
                case 'String':
                    return typeof value === 'string'
                        ? `${prefix}IString(${JSON.stringify(value)})`
                        : looseInputSource(value);
                case 'U8':
                case 'U32':
                    return typeof value === 'number' && Number.isInteger(value)
                        ? `${prefix}IInteger("${value}")`
                        : looseInputSource(value);
                case 'Int':
                case 'U64':
                    return typeof value === 'string'
                        ? `${prefix}IInteger(${JSON.stringify(value)})`
                        : looseInputSource(value);
                case 'Float':
                    return typeof value === 'number'
                        ? `${prefix}IFloat(${floatSource(value)})`
                        : looseInputSource(value);
            }
            return looseInputSource(value);
        case 'enum':
            return typeof value === 'string'
                ? `${prefix}IEnum(${JSON.stringify(value)})`
                : looseInputSource(value);
        case 'option': {
            if (value && typeof value === 'object' && !Array.isArray(value)) {
                const record = value as Record<string, unknown>;
                if (record.tag === 'None') return `${prefix}INone`;
                if (record.tag === 'Some' && Object.hasOwn(record, 'value'))
                    return `${prefix}ISome(${recurse(record.value, shape.inner!)})`;
            }
            return looseInputSource(value);
        }
        case 'list':
            return Array.isArray(value)
                ? `${prefix}IList([${value.map((one) => recurse(one, shape.item!)).join(', ')}])`
                : looseInputSource(value);
        case 'union': {
            if (!value || typeof value !== 'object' || Array.isArray(value))
                return looseInputSource(value);
            const record = value as Record<string, unknown>;
            const chosen = (shape.cases ?? []).find((one) => one.name === record.tag);
            const items = Array.isArray(record.items) ? record.items : [];
            const rendered = items.map((one, index) =>
                chosen?.payload?.[index]
                    ? recurse(one, chosen.payload[index]!)
                    : looseInputSource(one),
            );
            return `${prefix}ICase(${JSON.stringify(String(record.tag))}, [${rendered.join(', ')}])`;
        }
        case 'record': {
            if (!value || typeof value !== 'object' || Array.isArray(value))
                return looseInputSource(value);
            const entries = Object.entries(value as Record<string, unknown>).map(([key, one]) => {
                const field = (shape.fields ?? []).find((candidate) => candidate.key === key);
                return `Schema.InputField.{key: ${JSON.stringify(key)}, value: ${
                    field ? recurse(one, field.shape) : looseInputSource(one)
                }}`;
            });
            return `${prefix}IRecord([${entries.join(', ')}])`;
        }
        case 'nominal': {
            const target = shape.identity ? refs.get(shape.identity) : undefined;
            return target ? recurse(value, target) : looseInputSource(value);
        }
    }
    return looseInputSource(value);
}

/** The Laminar `detail` text for expected code/path pairs: `code:path` joined by `~`. */
export function expectedErrorsText(
    errors: readonly { code: string; path: readonly string[] }[],
): string {
    return errors.map((one) => `${one.code}:${one.path.join('.')}`).join('~');
}

/** The JS validator's error lines, including expected text, joined by `~`. */
export function jsErrorsText(
    errors: readonly { code: string; path: readonly string[]; expected: string }[],
): string {
    return errors.map((one) => `${one.code}:${one.path.join('.')}=${one.expected}`).join('~');
}

export const LAMINAR_PRELUDE = `
fn showAll(items: List(Schema.Input)): String {
    match items {
        [] -> ""
        [x, ...rest] -> "\${showInput(x)},\${showAll(rest)}"
    }
}
fn showEntries(entries: List(Schema.InputField)): String {
    match entries {
        [] -> ""
        [Schema.InputField.{key: k, value: v}, ...rest] -> "\${k}=\${showInput(v)},\${showEntries(rest)}"
    }
}
// Keeps the sign of zero visible: interpolation prints both zeros alike on the reference evaluator.
fn zeroSign(f: Float): String {
    try { if 1.0 / f < 0.0 { "-0" } else { "0" } } catch { _ -> "0" }
}
fn showFloat(f: Float): String {
    if f == 0.0 { zeroSign(f) } else { "\${f}" }
}
fn showInput(input: Schema.Input): String {
    match input {
        Schema.Input.IBool(b) -> "\${b}"
        Schema.Input.IString(text) -> "s:\${text}"
        Schema.Input.IInteger(text) -> text
        Schema.Input.IFloat(f) -> showFloat(f)
        Schema.Input.IRecord(entries) -> "{\${showEntries(entries)}}"
        Schema.Input.IEnum(name) -> "e:\${name}"
        Schema.Input.INone -> "none"
        Schema.Input.ISome(inner) -> "some(\${showInput(inner)})"
        Schema.Input.IList(items) -> "[\${showAll(items)}]"
        Schema.Input.ICase(name, items) -> "\${name}(\${showAll(items)})"
    }
}
fn detail(errors: List(Schema.ValidationError)): String {
    match errors {
        [] -> ""
        [e, ...rest] -> match rest {
            [] -> "\${e.code}:\${Schema.pathText(e.path)}"
            _ -> "\${e.code}:\${Schema.pathText(e.path)}~\${detail(rest)}"
        }
    }
}
`;
