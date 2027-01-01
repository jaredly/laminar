// Generation of the `T.schema()` member for `derive schema` (docs/done/derive-schema-plan.md,
// stage 2).
//
// The compiler emits ordinary Laminar source and parses it back into the impl's AST, so the
// generated descriptor and typed decode/encode closures are checked, owned and lowered exactly
// like a hand-written member. Nested nominal schemas are composed through their public
// `Schema(U)` capabilities; for an imported type the call is a placeholder replaced by that
// member's canonical identity, because a source file need not be able to spell it.
import type { Linear, Type, TypeDecl } from './ast.ts';
import { descriptionAt, type DocIndex } from './doc-comments.ts';
import { TypeDiagnostic } from './types.ts';
import { compareCodePoints } from '../core/text.ts';
import {
    resolveSchemaShape,
    schemaScalars,
    visitSchemaSpec,
    type CheckedSchema,
    type PortableSchemaDefault,
    type Scalar,
    type SchemaDefault,
    type SchemaSpec,
} from '../schema/spec.ts';
import {
    integerInRange as schemaIntegerInRange,
    planSchema,
    schemaFloatRules,
    type PlanNode,
    type PlanRecord,
    type SchemaPlan,
} from '../schema/plan.ts';

export type { Scalar, SchemaDefault };

/** What `derive schema` may look at while a file is being expanded. */
export type SchemaDeriveContext = {
    /** Resolve a written type name through the enclosing scope to its full name or identity. */
    resolve: (name: string) => string;
    /** The same-file type declarations, by full name. */
    localTypes: ReadonlyMap<string, TypeDecl>;
    /** The same-file nominal types whose schema is usable, by full name. */
    localSchemaTypes: ReadonlySet<string>;
    /** Every same-file nominal type that requested a schema, including ones that failed. */
    declaredSchemaTypes?: ReadonlySet<string>;
    /** Imported type identities that carry a schema, by identity, with the `schema` member identity. */
    imported: ReadonlyMap<string, string>;
    /** The file's documentation index, for reading record-field descriptions. */
    docs?: DocIndex;
    /** Same-file types whose schema is a `wire` conversion, which never describes the backing. */
    wireTypes?: ReadonlySet<string>;
    /**
     * Another same-file type's backing, description and own derive context, so a recursive
     * type's descriptor can unfold the other members of its cycle.
     */
    peer?: (
        typeName: string,
    ) => { context: SchemaDeriveContext; backing: Type; description?: string } | undefined;
};

export type SchemaDeriveRequest = {
    /** The type's full source name, which is also how the generated member is named. */
    typeName: string;
    /** The source name of the outermost NominalKind. */
    name: string;
    /** The description attached to the type's declaration, if it has one. */
    description?: string;
    /** The resolved backing type. */
    backing?: Type;
    /** The owner-selected wire type, already resolved, if the derive uses conversion. */
    wire?: Type;
    opaque: boolean;
    /** Where the `derive schema` item is written. */
    loc: number;
};

export type SchemaDerivation =
    | {
          source: string;
          placeholders: ReadonlyMap<string, string>;
          /** The same checked shape, for generating external declarations and validators. */
          shape: SchemaShape;
      }
    | { error: TypeDiagnostic };

const scalar = (name: string): name is Scalar => schemaScalars.has(name as Scalar);

type NominalRef = { kind: 'local'; name: string } | { kind: 'imported'; placeholder: string };
/** One record field's shape, documentation comment and declared default, if any. */
export type ShapeField = {
    key: string;
    description?: string;
    default?: SchemaDefault;
    shape: SchemaShape;
};
/**
 * The checked shape of one authorized type. A nominal node is a reference: its own shape is
 * published beside it, keyed by canonical identity, so external generators inline it.
 */
export type SchemaShape =
    | { kind: 'scalar'; name: Scalar }
    | { kind: 'option'; inner: SchemaShape }
    | { kind: 'record'; fields: ShapeField[] }
    | { kind: 'enum'; cases: { name: string; description?: string }[] }
    | { kind: 'list'; item: SchemaShape }
    /**
     * A union with at least one payload case. Cases are sorted by name in code-point order (the
     * library does not reorder them); each payload is positional and unnamed, and a nullary case
     * has an empty payload. A union whose cases are all nullary is an `enum` instead.
     */
    | {
          kind: 'union';
          cases: { name: string; description?: string; payload: SchemaShape[] }[];
      }
    | { kind: 'nominal'; ref: NominalRef; name: string };
type Shape = SchemaShape;

/** One generated capability's checked shape, with the identities its nominal references use. */
export type SchemaSummary = {
    name: string;
    description?: string;
    shape: SchemaShape;
    /** Imported schema member identities, by the placeholder the shape refers to. */
    placeholders: ReadonlyMap<string, string>;
};

const q = (text: string): string => JSON.stringify(text);
/**
 * A description as a Laminar string literal. `JSON.stringify` is not enough: the lexer does not
 * read `\uXXXX`, and it reads `$\{` as interpolation, so every character the lexer gives meaning
 * to is escaped here and everything else passes through as written.
 */
const literal = (text: string): string => {
    const escapes: Record<string, string> = {
        '\\': '\\\\',
        '"': '\\"',
        $: '\\$',
        '\n': '\\n',
        '\r': '\\r',
        '\t': '\\t',
        '\b': '\\b',
    };
    return `"${text.replace(/[\\ "$\n\r\t\b]/gu, (char) => escapes[char] ?? char)}"`;
};
/** An `Option(String)` of a description, for the generated descriptor. */
const optionOf = (text: string | undefined): string =>
    text === undefined ? 'Option.None' : `Option.Some(${literal(text)})`;
/** A normalized portable default as the `Schema.Input` expression that encodes it. */
const inputOf = (value: PortableSchemaDefault): string => {
    switch (value.kind) {
        case 'bool':
            return `Schema.Input.IBool(${value.value})`;
        case 'string':
            return `Schema.Input.IString(${literal(value.value)})`;
        case 'int':
            return `Schema.Input.IInteger(${q(value.text)})`;
        case 'float':
            return `Schema.Input.IFloat(${
                // The portable marker distinguishes signed zero from zero.
                value.value === '-0' ? floatSource(-0) : floatSource(value.value)
            })`;
        case 'option':
            return value.value === null
                ? 'Schema.Input.INone'
                : `Schema.Input.ISome(${inputOf(value.value)})`;
        case 'record':
            return `Schema.Input.IRecord([${value.fields
                .map(
                    (field) =>
                        `Schema.InputField.{key: ${q(field.key)}, value: ${inputOf(field.value)}}`,
                )
                .join(', ')}])`;
        case 'enum':
            return `Schema.Input.IEnum(${q(value.name)})`;
    }
};
/** An `Option(Input)` of a default, for the generated descriptor. */
const defaultOption = (value: PortableSchemaDefault | undefined): string =>
    value === undefined ? 'Option.None' : `Option.Some(${inputOf(value)})`;
const pathText = (path: readonly string[]): string =>
    path.length ? `\`${path.join('.')}\`` : 'the root value';

/** A shape is built only from the finite subset stage 2 admits. */
class Shaper {
    private readonly out: Map<string, string>;
    /** Nominal declarations whose defaults are being canonicalized, to stop a recursive one. */
    private readonly shaping = new Set<string>();
    constructor(
        private readonly context: SchemaDeriveContext,
        placeholders: Map<string, string>,
        private readonly requestLoc: number,
    ) {
        this.out = placeholders;
    }
    shape(type: Type, path: readonly string[], allowEnum: boolean): Shape | TypeDiagnostic {
        switch (type.type) {
            case 'record': {
                if (type.rest)
                    return this.unsupported(
                        type.loc,
                        path,
                        'an open record, whose remaining fields are unknown',
                    );
                const fields: ShapeField[] = [];
                for (const field of type.fields) {
                    const shape = this.shape(field.type, [...path, field.name], false);
                    if (!isShape(shape)) return shape;
                    // A field's description is its documentation comment, if it has one.
                    const description = this.context.docs
                        ? descriptionAt(this.context.docs, field.loc)
                        : undefined;
                    // A default is canonicalized here, from the declaration AST, because the
                    // type checker has not run yet when derivation does.
                    let value: SchemaDefault | undefined;
                    if ('name' in field && field.default !== undefined) {
                        const checked = this.defaultValue(field.default, shape, [
                            ...path,
                            field.name,
                        ]);
                        if (checked instanceof TypeDiagnostic) return checked;
                        value = checked;
                    }
                    fields.push({
                        key: field.name,
                        ...(description ? { description } : {}),
                        ...(value ? { default: value } : {}),
                        shape,
                    });
                }
                return { kind: 'record', fields };
            }
            case 'union': {
                if (type.rest) return this.unsupported(type.loc, path, 'an open union');
                if (!type.cases.length) return this.unsupported(type.loc, path, 'an empty union');
                if (!allowEnum)
                    return this.unsupported(
                        type.loc,
                        path,
                        'a structural union; declare a nominal type for it so its owner can authorize a schema',
                    );
                if (type.cases.some((one) => one.args.length)) {
                    const cases: {
                        name: string;
                        description?: string;
                        payload: Shape[];
                    }[] = [];
                    for (const one of type.cases) {
                        if (one.effectReference !== undefined)
                            return this.unsupported(
                                one.loc,
                                path,
                                `the union case \`${one.name}\`, which refers to an effect`,
                            );
                        const payload: Shape[] = [];
                        for (const [index, arg] of one.args.entries()) {
                            const shape = this.shape(
                                arg,
                                [...path, one.name, String(index)],
                                false,
                            );
                            if (!isShape(shape)) return shape;
                            payload.push(shape);
                        }
                        const description = this.context.docs
                            ? descriptionAt(this.context.docs, one.loc)
                            : undefined;
                        cases.push({
                            name: one.name,
                            ...(description ? { description } : {}),
                            payload,
                        });
                    }
                    // Canonical order is by name, so a reordered declaration is the same schema.
                    cases.sort((a, b) => compareCodePoints(a.name, b.name));
                    return { kind: 'union', cases };
                }
                return {
                    kind: 'enum',
                    // A case's description is its documentation comment, if it has one.
                    cases: type.cases.map((one) => {
                        const description = this.context.docs
                            ? descriptionAt(this.context.docs, one.loc)
                            : undefined;
                        return { name: one.name, ...(description ? { description } : {}) };
                    }),
                };
            }
            case 'id':
                return this.named(type.text, type.loc, path);
            case 'constr': {
                const name = type.name.text;
                const full = this.context.resolve(name);
                const args = type.args ?? [];
                if (full === 'Map' || full === 'Set')
                    return this.unsupported(type.loc, path, `the built-in type \`${full}\``);
                if (baseName(full) === 'Option' && !hasPrefix(full)) {
                    if (args.length !== 1)
                        return new TypeDiagnostic(
                            'schema-unsupported',
                            type.loc,
                            `Cannot derive schema: ${pathText(path)} uses \`Option\` with ${
                                args.length
                            } arguments`,
                        );
                    const inner = this.shape(args[0]!, path, false);
                    return isShape(inner) ? { kind: 'option', inner } : inner;
                }
                if (baseName(full) === 'List' && !hasPrefix(full) && args.length === 1) {
                    const item = this.shape(args[0]!, path, false);
                    return isShape(item) ? { kind: 'list', item } : item;
                }
                if (args.length)
                    return this.unsupported(
                        type.loc,
                        path,
                        `the parameterized type \`${name}\`; parameterized schemas are not yet supported`,
                    );
                return this.named(name, type.loc, path);
            }
            case 'fn':
            case 'lens':
            case 'borrows':
                return this.unsupported(type.loc ?? 0, path, 'a function or lens');
            case 'mut':
                return this.unsupported(type.loc, path, 'a `mut` value');
            case 'tuple':
                return this.unsupported(
                    type.loc ?? 0,
                    path,
                    'a tuple; tuples are not yet supported',
                );
        }
    }
    /**
     * Canonicalize a declaration's closed-literal default against the shape it must have.
     * Only the subset a schema can describe is accepted; anything else is reported at the
     * `derive schema` item with the field path. The result names no source spellings, so it
     * can be published, fingerprinted and decoded without re-running the declaration.
     */
    private defaultValue(
        value: Linear,
        shape: Shape,
        path: readonly string[],
        seen: ReadonlySet<string> = new Set(),
    ): SchemaDefault | TypeDiagnostic {
        switch (shape.kind) {
            case 'scalar':
                return this.scalarDefault(value, shape.name, path);
            case 'option': {
                const tag = constructorOf(value);
                if (tag?.name === 'None' && tag.args.length === 0)
                    return { kind: 'option', value: null };
                if (tag?.name === 'Some' && tag.args.length === 1) {
                    const inner = this.defaultValue(tag.args[0]!, shape.inner, path, seen);
                    if (inner instanceof TypeDiagnostic) return inner;
                    return { kind: 'option', value: inner };
                }
                return this.defaultUnsupported(path, 'is not a `None` or `Some` value');
            }
            case 'record': {
                if (value.type !== 'record')
                    return this.defaultUnsupported(path, 'is not a record literal');
                return this.recordDefault(value, shape.fields, undefined, path, seen);
            }
            case 'enum': {
                const tag = constructorOf(value);
                if (
                    tag === undefined ||
                    tag.args.length ||
                    !shape.cases.some((c) => c.name === tag.name)
                )
                    return this.defaultUnsupported(path, 'is not one of this enum’s cases');
                return { kind: 'enum', name: tag.name };
            }
            case 'nominal':
                return this.nominalDefault(value, shape, path, seen);
            case 'list':
            case 'union':
                return this.defaultUnsupported(
                    path,
                    'is a list or payload union value, whose defaults are not yet supported',
                );
        }
    }

    private scalarDefault(
        value: Linear,
        name: Scalar,
        path: readonly string[],
    ): SchemaDefault | TypeDiagnostic {
        switch (name) {
            case 'Bool':
                return value.type === 'bool'
                    ? { kind: 'bool', value: value.value }
                    : this.defaultUnsupported(path, 'is not a `Bool` literal');
            case 'String':
                return value.type === 'string' && !value.interp.length
                    ? { kind: 'string', value: value.head }
                    : this.defaultUnsupported(path, 'is not a plain string literal');
            case 'Float': {
                if (value.type !== 'number')
                    return this.defaultUnsupported(path, 'is not a number');
                const number = value.int !== undefined ? Number(value.int) : value.value;
                return Number.isFinite(number)
                    ? { kind: 'float', value: number }
                    : this.defaultUnsupported(path, 'is not a finite float');
            }
            default: {
                if (value.type !== 'number' || value.int === undefined)
                    return this.defaultUnsupported(path, `is not a \`${name}\` integer literal`);
                if (!integerInRange(value.int, name))
                    return this.defaultUnsupported(path, `is outside the range of \`${name}\``);
                return { kind: 'int', text: value.int, scalar: name };
            }
        }
    }

    private nominalDefault(
        value: Linear,
        shape: Extract<Shape, { kind: 'nominal' }>,
        path: readonly string[],
        seen: ReadonlySet<string>,
    ): SchemaDefault | TypeDiagnostic {
        const ref = shape.ref;
        if (ref.kind !== 'local')
            return this.defaultUnsupported(
                path,
                'constructs an imported nominal type, whose input structure is not published',
            );
        const declaration = this.context.localTypes.get(ref.name);
        if (!declaration || declaration.type !== 'nominal')
            return this.defaultUnsupported(path, 'does not name a local nominal type');
        if (this.shaping.has(ref.name)) return this.defaultUnsupported(path, 'is recursive');
        this.shaping.add(ref.name);
        try {
            const backing = this.shape(declaration.backing, path, true);
            if (!isShape(backing)) return backing;
            if (backing.kind === 'enum') {
                const tag = constructorOf(value);
                if (
                    tag === undefined ||
                    tag.args.length ||
                    !backing.cases.some((one) => one.name === tag.name)
                )
                    return this.defaultUnsupported(path, 'is not one of the type’s enum cases');
                return { kind: 'enum', name: tag.name };
            }
            if (backing.kind === 'record') {
                const record =
                    value.type === 'record'
                        ? value
                        : value.type === 'constructor' &&
                            value.wrapper &&
                            value.args.length === 1 &&
                            value.args[0]!.type === 'record'
                          ? value.args[0]!
                          : undefined;
                if (record === undefined)
                    return this.defaultUnsupported(path, 'is not a record of this nominal type');
                if (seen.has(ref.name))
                    return this.defaultUnsupported(path, 'constructs a recursive record');
                const declaration = this.context.localTypes.get(ref.name);
                const fields =
                    declaration?.type === 'nominal' && declaration.backing.type === 'record'
                        ? declaration.backing
                        : undefined;
                return this.recordDefault(
                    record,
                    backing.fields,
                    fields,
                    path,
                    new Set([...seen, ref.name]),
                );
            }
            // A nominal wrapper adds no node: its default is its backing's value.
            if (
                value.type === 'constructor' &&
                value.args.length === 1 &&
                (value.wrapper || baseName(ref.name) === value.name)
            )
                return this.defaultValue(value.args[0]!, backing, path, seen);
            return this.defaultValue(value, backing, path, seen);
        } finally {
            this.shaping.delete(ref.name);
        }
    }

    private recordDefault(
        value: Extract<Linear, { type: 'record' }>,
        fields: readonly ShapeField[],
        declaration: Extract<Type, { type: 'record' }> | undefined,
        path: readonly string[],
        seen: ReadonlySet<string>,
    ): SchemaDefault | TypeDiagnostic {
        const byKey = new Map(fields.map((field) => [field.key, field]));
        const values = new Map<string, SchemaDefault>();
        for (const field of value.fields) {
            const target = byKey.get(field.name);
            // An unknown field is a checker error, not a schema one; leave it to the checker.
            if (!target) continue;
            const one = this.defaultValue(field.value, target.shape, [...path, field.name], seen);
            if (one instanceof TypeDiagnostic) return one;
            values.set(field.name, one);
        }
        // Construction fills every omitted defaulted field, so the canonical value has them.
        if (declaration)
            for (const field of declaration.fields) {
                if (!('name' in field) || field.default === undefined) continue;
                if (values.has(field.name)) continue;
                const target = byKey.get(field.name);
                if (!target) continue;
                const one = this.defaultValue(
                    field.default,
                    target.shape,
                    [...path, field.name],
                    seen,
                );
                if (one instanceof TypeDiagnostic) return one;
                values.set(field.name, one);
            }
        return {
            kind: 'record',
            fields: [...values]
                .sort(([a], [b]) => (a < b ? -1 : 1))
                .map(([key, value]) => ({ key, value })),
        };
    }

    private defaultUnsupported(path: readonly string[], reason: string): TypeDiagnostic {
        const filled = pathText(path);
        return new TypeDiagnostic(
            'schema-default-unsupported',
            this.requestLoc,
            `Cannot derive schema: the default for ${filled} ${reason}`,
        );
    }

    private named(written: string, loc: number, path: readonly string[]): Shape | TypeDiagnostic {
        const full = this.context.resolve(written);
        if (!hasPrefix(full) && scalar(baseName(full)))
            return { kind: 'scalar', name: baseName(full) as Scalar };
        if (isBuiltin(full)) return this.unsupported(loc, path, `the built-in type \`${written}\``);
        const seen = new Set<string>();
        let target = full;
        // A same-file alias preserves its target's capability, so follow it before deciding.
        while (true) {
            const declaration = this.context.localTypes.get(target);
            if (!declaration) break;
            if (declaration.type === 'nominal') break;
            if (declaration.args?.length)
                return this.unsupported(loc, path, `the parameterized alias \`${written}\``);
            if (seen.has(target))
                return new TypeDiagnostic(
                    'schema-cycle',
                    loc,
                    `Cannot derive schema: the alias \`${written}\` refers to itself`,
                );
            seen.add(target);
            const body = declaration.alias;
            const next =
                body.type === 'id'
                    ? this.context.resolve(body.text)
                    : body.type === 'constr' && !(body.args ?? []).length
                      ? this.context.resolve(body.name.text)
                      : undefined;
            if (next === undefined)
                return this.unsupported(
                    loc,
                    path,
                    `the alias \`${written}\`, which does not name one nominal type`,
                );
            target = next;
        }
        if (this.context.localSchemaTypes.has(target))
            return {
                kind: 'nominal',
                ref: { kind: 'local', name: target },
                name: baseName(target),
            };
        if (this.context.localTypes.has(target))
            return new TypeDiagnostic(
                'schema-missing-permission',
                loc,
                this.context.declaredSchemaTypes?.has(target)
                    ? `Cannot derive schema: ${pathText(
                          path,
                      )} has type \`${written}\`, whose own schema could not be derived`
                    : `Cannot derive schema: ${pathText(
                          path,
                      )} has type \`${written}\`, whose owner has not written \`derive schema\``,
            );
        const member = this.context.imported.get(target);
        if (member !== undefined)
            return {
                kind: 'nominal',
                ref: this.imported(member),
                name: baseName(written),
            };
        return new TypeDiagnostic(
            'schema-missing-permission',
            loc,
            `Cannot derive schema: ${pathText(
                path,
            )} has type \`${written}\`, whose owner has not published a schema capability`,
        );
    }
    private imported(member: string): NominalRef {
        let placeholder = [...this.out].find(([, identity]) => identity === member)?.[0];
        if (placeholder === undefined) {
            placeholder = `__schema_import_${this.out.size}`;
            this.out.set(placeholder, member);
        }
        return { kind: 'imported', placeholder };
    }
    private unsupported(loc: number, path: readonly string[], what: string): TypeDiagnostic {
        return new TypeDiagnostic(
            'schema-unsupported',
            loc,
            `Cannot derive schema: ${pathText(path)} has ${what}, which a schema cannot describe`,
        );
    }
}

const isShape = (value: Shape | TypeDiagnostic): value is Shape =>
    Object.prototype.hasOwnProperty.call(value, 'kind');

/** A constructor expression's case name and arguments, if it is a constructor at all. */
const constructorOf = (value: Linear): { name: string; args: readonly Linear[] } | undefined =>
    value.type === 'constructor' ? { name: value.name, args: value.args } : undefined;

const integerScalars = new Set(['U8', 'U32', 'Int', 'U64']);
/** Whether exact integer text fits the scalar's inherent range. */
const integerInRange = (text: string, scalar: string): boolean =>
    integerScalars.has(scalar) &&
    schemaIntegerInRange(text, scalar as 'U8' | 'U32' | 'Int' | 'U64', 'exact');
/** A finite binary64 as Laminar source text, which has no exponent form. */
const floatSource = (value: number): string => {
    if (Object.is(value, -0)) return `${schemaFloatRules.signedZeroMarker}.0`;
    let text = String(value);
    const exponent = /^(-?)(\d+)(?:\.(\d+))?e([+-]?\d+)$/iu.exec(text);
    if (exponent) {
        const [, sign, whole, fraction = '', power] = exponent;
        const digits = whole! + fraction;
        const point = whole!.length + Number(power);
        text =
            point <= 0
                ? `${sign}0.${'0'.repeat(-point)}${digits}`
                : point >= digits.length
                  ? `${sign}${digits}${'0'.repeat(point - digits.length)}.0`
                  : `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
    }
    return text.includes('.') ? text : `${text}.0`;
};
const baseName = (name: string): string => name.slice(name.lastIndexOf('.') + 1);
const hasPrefix = (name: string): boolean => name.includes('.') || name.includes('@');
const isBuiltin = (name: string): boolean =>
    baseName(name) === 'Char' ||
    baseName(name) === 'List' ||
    baseName(name) === 'Vector' ||
    baseName(name) === 'StringBuilder' ||
    baseName(name) === 'Chan' ||
    baseName(name) === 'World' ||
    baseName(name) === 'Handle';

/** The nominal a written type names, following same-file aliases, if it names one. */
function nominalTarget(written: string, context: SchemaDeriveContext): string | undefined {
    let full = context.resolve(written);
    const seen = new Set<string>();
    while (true) {
        const declaration = context.localTypes.get(full);
        if (!declaration) return full;
        if (declaration.type === 'nominal') return full;
        if (declaration.args?.length || seen.has(full)) return undefined;
        seen.add(full);
        const body = declaration.alias;
        const next =
            body.type === 'id'
                ? context.resolve(body.text)
                : body.type === 'constr' && !(body.args ?? []).length
                  ? context.resolve(body.name.text)
                  : undefined;
        if (next === undefined) return undefined;
        full = next;
    }
}

/** The same-file nominal types a type mentions, for detecting a derivation cycle. */
function localNominalRefs(type: Type, context: SchemaDeriveContext, out: string[]): void {
    switch (type.type) {
        case 'id': {
            const target = nominalTarget(type.text, context);
            if (target !== undefined && context.localTypes.has(target)) out.push(target);
            return;
        }
        case 'constr': {
            const args = type.args ?? [];
            if (args.length) {
                for (const arg of args) localNominalRefs(arg, context, out);
                return;
            }
            const target = nominalTarget(type.name.text, context);
            if (target !== undefined && context.localTypes.has(target)) out.push(target);
            return;
        }
        case 'record':
            for (const field of type.fields) localNominalRefs(field.type, context, out);
            return;
        case 'union':
            for (const one of type.cases)
                for (const arg of one.args) localNominalRefs(arg, context, out);
            return;
        case 'tuple':
            for (const item of type.items) localNominalRefs(item, context, out);
            return;
        case 'lens':
            localNominalRefs(type.left, context, out);
            if (type.right) localNominalRefs(type.right, context, out);
            return;
        case 'mut':
            localNominalRefs(type.value, context, out);
            return;
        case 'borrows':
            localNominalRefs(type.result, context, out);
            return;
        case 'fn':
            for (const arg of type.args) localNominalRefs(arg, context, out);
            localNominalRefs(type.body, context, out);
            return;
    }
}

/** The same-file nominal types with a usable schema that `name`'s backing mentions. */
function schemaEdges(name: string, context: SchemaDeriveContext): string[] {
    const declaration = context.localTypes.get(name);
    if (!declaration || declaration.type !== 'nominal') return [];
    const refs: string[] = [];
    localNominalRefs(declaration.backing, context, refs);
    return [...new Set(refs)].filter((ref) => {
        const target = context.localTypes.get(ref);
        return target?.type === 'nominal' && context.localSchemaTypes.has(ref);
    });
}

/**
 * The strongly connected group of same-file types that `owner` belongs to: the types it reaches
 * that reach it back. `recursive` is false for a type that no cycle passes through.
 */
export function schemaGroup(
    owner: string,
    context: SchemaDeriveContext,
): { members: string[]; recursive: boolean } {
    const reach = (from: string): Set<string> => {
        const found = new Set<string>();
        const pending = [...schemaEdges(from, context)];
        while (pending.length) {
            const next = pending.pop()!;
            if (found.has(next)) continue;
            found.add(next);
            pending.push(...schemaEdges(next, context));
        }
        return found;
    };
    const forward = reach(owner);
    if (!forward.has(owner)) return { members: [owner], recursive: false };
    const members = [
        owner,
        ...[...forward].filter((one) => one !== owner && reach(one).has(owner)),
    ];
    return { members, recursive: true };
}

/**
 * Whether a type has a finite value, given the group members already known to have one. Scalars,
 * enums, options and lists always do (`None`, `[]`); a record needs every field to; a union needs
 * one case whose payloads all do. Types outside the group are the business of their own derive.
 */
function inhabited(
    type: Type,
    context: SchemaDeriveContext,
    members: ReadonlySet<string>,
    known: ReadonlySet<string>,
): boolean {
    const named = (written: string): boolean => {
        const target = nominalTarget(written, context);
        return target === undefined || !members.has(target) || known.has(target);
    };
    switch (type.type) {
        case 'id':
            return named(type.text);
        case 'constr':
            return (type.args ?? []).length ? true : named(type.name.text);
        case 'record':
            return type.fields.every((field) => inhabited(field.type, context, members, known));
        case 'union':
            return type.cases.some((one) =>
                one.args.every((arg) => inhabited(arg, context, members, known)),
            );
        default:
            return true;
    }
}

/**
 * Why `owner`'s schema would not be finite, as a `schema-cycle` message, or `undefined` when it
 * is fine. A recursive type is accepted when some case ends the recursion (a union case without
 * it, a list or an option); a cycle through a `wire` conversion is not supported.
 */
export function schemaCycleMessage(
    owner: string,
    context: SchemaDeriveContext,
): string | undefined {
    const { members, recursive } = schemaGroup(owner, context);
    if (!recursive) return undefined;
    const group = new Set(members);
    // A chain from the owner back to itself inside the group, for the message.
    const chain = (): string => {
        const visit = (name: string, path: string[]): string[] | undefined => {
            for (const next of schemaEdges(name, context)) {
                if (!group.has(next)) continue;
                if (next === owner) return [...path, name, owner];
                if (path.includes(next) || next === name) continue;
                const found = visit(next, [...path, name]);
                if (found) return found;
            }
            return undefined;
        };
        return (visit(owner, []) ?? [owner, owner]).join(' -> ');
    };
    if (members.some((one) => context.wireTypes?.has(one)))
        return `Cannot derive schema: the shape of \`${owner}\` refers to itself, and a recursive type cannot use a \`wire\` conversion: ${chain()}`;
    const known = new Set<string>();
    for (let changed = true; changed;) {
        changed = false;
        for (const name of members) {
            if (known.has(name)) continue;
            const declaration = context.localTypes.get(name);
            if (declaration?.type !== 'nominal') continue;
            if (inhabited(declaration.backing, context, group, known)) {
                known.add(name);
                changed = true;
            }
        }
    }
    return known.has(owner)
        ? undefined
        : `Cannot derive schema: the shape of \`${owner}\` refers to itself with no union case, list or option that ends the recursion: ${chain()}`;
}

type PlannedEmit = {
    plan: SchemaPlan;
    calls: ReadonlyMap<string, string>;
};

type Emit = PlannedEmit & {
    fresh: (prefix: string) => string;
    typeName: string;
};

/** Collect every nominal identity a canonical spec reaches, in traversal order. */
function collectNominalRefs(spec: SchemaSpec, visit: (identity: string) => void): void {
    visitSchemaSpec<void>(spec, {
        scalar: () => undefined,
        enum: () => undefined,
        option: (node, walk) => walk(node.inner),
        record: (node, walk) => {
            for (const field of node.fields) walk(field.shape);
        },
        list: (node, walk) => walk(node.item),
        union: (node, walk) => {
            for (const one of node.cases) for (const item of one.payload) walk(item);
        },
        nominal: (node) => visit(node.identity),
    });
}

/**
 * Build the target-neutral plan for one derivation. Local schemas are shaped from the same
 * source declarations the publication uses; imported schemas remain external references
 * (their published shape is not visible while this file expands).
 */
function buildSchemaPlan(
    request: SchemaDeriveRequest,
    context: SchemaDeriveContext,
    shape: Shape,
    placeholders: Map<string, string>,
): PlannedEmit | { error: TypeDiagnostic } {
    const shapes = new Map<string, CheckedSchema>();
    const calls = new Map<string, string>();
    const pending: string[] = [];
    const add = (
        identity: string,
        one: Shape,
        description?: string,
    ): TypeDiagnostic | undefined => {
        if (shapes.has(identity)) return undefined;
        const spec = resolveSchemaShape(
            one,
            (name) => name,
            (placeholder) => placeholder,
        );
        if (!spec)
            return new TypeDiagnostic(
                'schema-unsupported',
                request.loc,
                `Cannot derive schema: the shape of \`${identity}\` could not be resolved`,
            );
        shapes.set(identity, {
            name: baseName(identity),
            ...(description !== undefined ? { description } : {}),
            shape: spec,
        });
        calls.set(identity, `${identity}.schema()`);
        collectNominalRefs(spec, (name) => {
            if (placeholders.has(name)) {
                if (!calls.has(name)) calls.set(name, `${name}()`);
                return;
            }
            if (name === identity) return;
            if (!shapes.has(name) && !pending.includes(name)) pending.push(name);
        });
        return undefined;
    };
    const rootError = add(request.typeName, shape, request.description);
    if (rootError) return { error: rootError };
    const group = schemaGroup(request.typeName, context);
    while (pending.length) {
        const name = pending.shift()!;
        const peer = context.peer?.(name);
        const inCycle = group.recursive && group.members.includes(name);
        if (!peer)
            return {
                error: new TypeDiagnostic(
                    'schema-missing-permission',
                    request.loc,
                    inCycle
                        ? `Cannot derive schema: \`${request.typeName}\` is recursive through \`${name}\`, whose own schema could not be derived`
                        : `Cannot derive schema: \`${request.typeName}\` needs the schema of \`${name}\`, whose owner has not published one`,
                ),
            };
        const peerShape = new Shaper(peer.context, placeholders, request.loc).shape(
            peer.backing,
            [],
            true,
        );
        if (!isShape(peerShape))
            return {
                error: inCycle
                    ? new TypeDiagnostic(
                          'schema-missing-permission',
                          request.loc,
                          `Cannot derive schema: \`${request.typeName}\` is recursive through \`${name}\`, whose own schema could not be derived`,
                      )
                    : peerShape,
            };
        const error = add(name, peerShape, peer.description);
        if (error) return { error };
    }
    // Placeholders may be added while shaping a peer, and appear in the expanded descriptor.
    for (const placeholder of placeholders.keys())
        if (!calls.has(placeholder)) calls.set(placeholder, `${placeholder}()`);
    if (group.recursive) {
        const names = new Set<string>();
        for (const member of group.members) {
            const memberName = baseName(member);
            if (names.has(memberName))
                return {
                    error: new TypeDiagnostic(
                        'schema-unsupported',
                        request.loc,
                        `Cannot derive schema: two of the types on the cycle through \`${request.typeName}\` are both named \`${memberName}\``,
                    ),
                };
            names.add(memberName);
        }
    }
    const plan = planSchema(request.typeName, shapes, {
        unresolved: 'reference',
    });
    return { plan, calls };
}

const indent = (text: string, spaces: number): string =>
    text
        .split('\n')
        .map((line) => (line.trim() ? `${' '.repeat(spaces)}${line}` : line))
        .join('\n');

/**
 * A validation path in generated source: literal keys below either the root or a runtime path
 * variable. A list element's decoder receives its own path as a parameter, so everything below
 * the element is spelled relative to that variable.
 */
type Path = { root?: string; keys: readonly string[] };
const rootPath: Path = { keys: [] };
const within = (path: Path, key: string): Path => ({
    ...path,
    keys: [...path.keys, key],
});
const pathSource = (path: Path): string =>
    path.root === undefined
        ? JSON.stringify(path.keys)
        : path.keys.reduce((acc, key) => `Schema.child(${acc}, ${q(key)})`, path.root);

const nominalIdentity = (node: PlanNode): string | undefined =>
    node.kind === 'nominal' ? node.identity : node.nominal?.identity;

const isNominalNode = (node: PlanNode): boolean => nominalIdentity(node) !== undefined;

const callOf = (emit: Emit, identity: string): string => {
    const call = emit.calls.get(identity);
    if (call === undefined) throw new Error(`No generated schema reference for ${identity}`);
    return call;
};

const nominalEntry = (emit: Emit, identity: string) =>
    emit.plan.nominals.find((one) => one.identity === identity);

/** Whether an expanded node's subtree contains a back-edge to `identity`. */
function referencesIdentity(node: PlanNode, identity: string): boolean {
    if (node.kind === 'nominal') return node.identity === identity;
    switch (node.kind) {
        case 'option':
            return referencesIdentity(node.inner, identity);
        case 'list':
            return referencesIdentity(node.item, identity);
        case 'record':
            return node.fields.some((field) => referencesIdentity(field.shape, identity));
        case 'union':
            return node.cases.some((one) =>
                one.payload.some((item) => referencesIdentity(item, identity)),
            );
        default:
            return false;
    }
}

/**
 * Descriptor construction from the plan. A nested nominal whose expansion contains a back-edge
 * to the root cycle is inlined (with `RefKind` edges); other nominals compose through their
 * published schema call, which emits the same descriptor without duplicating its shape.
 */
function descriptorOf(emit: Emit, node: PlanNode): string {
    if (node.kind === 'nominal') {
        if (node.external) return `Schema.describe(${callOf(emit, node.identity)})`;
        return `Schema.refKind(${q(nominalEntry(emit, node.identity)?.name ?? node.name)})`;
    }
    const identity = node.nominal?.identity;
    if (identity !== undefined) {
        if (!referencesIdentity(node, emit.plan.identity))
            return `Schema.describe(${callOf(emit, identity)})`;
        const entry = nominalEntry(emit, identity);
        return `Schema.nominalKind(${q(
            entry?.name ?? node.nominal!.name,
        )}, ${optionOf(entry?.description)}, ${descriptorBase(emit, node)})`;
    }
    return descriptorBase(emit, node);
}

function descriptorBase(emit: Emit, node: PlanNode): string {
    switch (node.kind) {
        case 'scalar':
            return node.name === 'Float'
                ? 'Schema.floatKind("Float")'
                : node.name === 'Bool'
                  ? 'Schema.boolKind("Bool")'
                  : node.name === 'String'
                    ? 'Schema.stringKind("String")'
                    : `Schema.integerKind(${q(node.name)})`;
        case 'option':
            return `Schema.optionKind(${descriptorOf(emit, node.inner)})`;
        case 'record':
            return `Schema.recordKind([${node.fields
                .map(
                    (field) =>
                        `Schema.field(${q(field.key)}, ${optionOf(
                            field.description,
                        )}, ${defaultOption(field.default)}, ${descriptorOf(emit, field.shape)})`,
                )
                .join(', ')}])`;
        case 'enum':
            return `Schema.enumKind([${node.cases
                .map((one) => `Schema.enumCase(${q(one.name)}, ${optionOf(one.description)})`)
                .join(', ')}])`;
        case 'list':
            return `Schema.listKind(${descriptorOf(emit, node.item)})`;
        case 'union':
            return `Schema.unionKind([${node.cases
                .map(
                    (one) =>
                        `Schema.unionCase(${q(one.name)}, ${optionOf(
                            one.description,
                        )}, [${one.payload.map((item) => descriptorOf(emit, item)).join(', ')}])`,
                )
                .join(', ')}])`;
        case 'nominal':
            throw new Error('A nominal reference is described by descriptorOf');
    }
}

const decodeScalarCall = (name: Scalar): string =>
    name === 'Bool'
        ? 'Schema.decodeBool'
        : name === 'String'
          ? 'Schema.decodeString'
          : name === 'Float'
            ? 'Schema.decodeFloat'
            : name === 'Int'
              ? 'Schema.decodeInt'
              : name === 'U8'
                ? 'Schema.decodeU8'
                : name === 'U32'
                  ? 'Schema.decodeU32'
                  : 'Schema.decodeU64';

/** An expression of type `Result(T, List(ValidationError))` decoding `value` as `node`. */
function decodeNode(emit: Emit, node: PlanNode, value: string, path: Path): string {
    const identity = nominalIdentity(node);
    if (identity !== undefined)
        return `Schema.decodeNominal(${callOf(emit, identity)}, ${value}, ${pathSource(path)})`;
    switch (node.kind) {
        case 'scalar':
            return `${decodeScalarCall(
                node.name,
            )}(Schema.Lookup.Found(${value}), ${pathSource(path)})`;
        case 'option': {
            const inner = emit.fresh('inner');
            const at = emit.fresh('path');
            return `Schema.decodeOptionValue(${value}, ${pathSource(
                path,
            )}, fn (${inner}: Schema.Input, ${at}: List(String)) {
${indent(decodeNode(emit, node.inner, inner, { root: at, keys: [] }), 4)}
})`;
        }
        case 'list': {
            const item = emit.fresh('item');
            const at = emit.fresh('path');
            return `Schema.decodeListValue(${value}, ${pathSource(
                path,
            )}, fn (${item}: Schema.Input, ${at}: List(String)) {
${indent(decodeNode(emit, node.item, item, { root: at, keys: [] }), 4)}
})`;
        }
        case 'record':
            return decodeRecord(emit, node, value, path, undefined, descriptorOf(emit, node));
        case 'enum':
        case 'union':
            throw new Error('An enum or union shape is decoded by its owner');
        case 'nominal':
            throw new Error('A nominal reference was handled above');
    }
}

/** A record decoder; with `typeName` it constructs that nominal record, else a structural one. */
function decodeRecord(
    emit: Emit,
    node: PlanRecord,
    value: string,
    path: Path,
    typeName: string | undefined,
    descriptorExpr: string,
): string {
    const entries = emit.fresh('entries');
    const fields = emit.fresh('fields');
    const at = emit.fresh('path');
    const bound = node.fields.map((field) => {
        const fieldPath = emit.fresh('at');
        const input = emit.fresh('input');
        const result = emit.fresh('field');
        const decoded = decodeNode(emit, field.shape, input, {
            root: fieldPath,
            keys: [],
        });
        const text = [
            `let ${fieldPath} = Schema.child(${at}, ${q(field.key)})`,
            `let ${result} = Schema.decodeField(${q(
                field.key,
            )}, ${entries}, ${fieldPath}, ${fields}, ${literal(
                field.shape.expected,
            )}, fn (${input}: Schema.Input) {`,
            indent(decoded, 4),
            `})`,
        ].join('\n');
        return { field, result, text };
    });
    const construct =
        node.fields.length === 0
            ? typeName
                ? `${typeName}.({})`
                : '({})'
            : `${typeName ? `${typeName}.` : ''}{${bound
                  .map((one) => `${one.field.key}: ${one.result}`)
                  .join(', ')}}`;
    let resultText: string;
    if (bound.length === 0) {
        resultText = `Result.Ok(${construct})`;
    } else {
        const errors = emit.fresh('errors');
        const groups = bound.map((one) => `Schema.errorsOf(${one.result})`);
        const success =
            bound.length === 1
                ? `match ${bound[0]!.result} {
    Result.Ok(${
        bound[0]!.result
    }) -> if Schema.isEmpty(${errors}) { Result.Ok(${construct}) } else { Result.Err(${errors}) }
    Result.Err(_) -> Result.Err(${errors})
}`
                : `match (${bound.map((one) => one.result).join(', ')}) {
    (${bound
        .map((one) => `Result.Ok(${one.result})`)
        .join(
            ', ',
        )}) -> if Schema.isEmpty(${errors}) { Result.Ok(${construct}) } else { Result.Err(${errors}) }
    _ -> Result.Err(${errors})
}`;
        resultText = `let ${errors} = Schema.concatAll([${groups.join(', ')}])\n${success}`;
    }
    const body = [...bound.map((one) => one.text), resultText].join('\n');
    return `Schema.decodeRecordValue(${value}, ${pathSource(
        path,
    )}, ${descriptorExpr}, fn (${entries}: List(Schema.InputField), ${fields}: Schema.Descriptor, ${at}: List(String)) {
${indent(body, 4)}
})`;
}

function decodeEnum(
    emit: Emit,
    node: Extract<PlanNode, { kind: 'enum' }>,
    typeName: string,
    value: string,
): string {
    const name = emit.fresh('case');
    const select = node.cases.length
        ? `${node.cases
              .map((one) => `if ${name} == ${q(one.name)} { Option.Some(${typeName}.${one.name}) }`)
              .join(' else ')} else { Option.None }`
        : 'Option.None';
    return `Schema.decodeEnumValue(${value}, [], ${literal(
        node.validation.caseError.expected,
    )}, fn (${name}: String) {
${indent(select, 4)}
})`;
}

/**
 * A union owner's decoder: the library checks `ICase`, tag and arity from the descriptor, then
 * this dispatch constructs the typed case and decodes each positional payload at its index.
 */
function decodeUnion(
    emit: Emit,
    node: Extract<PlanNode, { kind: 'union' }>,
    typeName: string,
    value: string,
): string {
    const tag = emit.fresh('tag');
    const items = emit.fresh('items');
    const at = emit.fresh('path');
    const caseBody = (one: (typeof node.cases)[number]): string => {
        if (!one.payload.length) return `Result.Ok(${typeName}.${one.name})`;
        const bound = one.payload.map((item, index) => {
            const input = emit.fresh('input');
            const result = emit.fresh('part');
            const decoded = decodeNode(emit, item, input, {
                root: at,
                keys: [String(index)],
            });
            return { index, input, result, decoded };
        });
        const errors = emit.fresh('errors');
        const construct = `${typeName}.${one.name}(${bound.map((one) => one.result).join(', ')})`;
        const groups = bound.map((one) => `Schema.errorsOf(${one.result})`);
        const success =
            bound.length === 1
                ? `match ${bound[0]!.result} {
    Result.Ok(${
        bound[0]!.result
    }) -> if Schema.isEmpty(${errors}) { Result.Ok(${construct}) } else { Result.Err(${errors}) }
    Result.Err(_) -> Result.Err(${errors})
}`
                : `match (${bound.map((one) => one.result).join(', ')}) {
    (${bound
        .map((one) => `Result.Ok(${one.result})`)
        .join(
            ', ',
        )}) -> if Schema.isEmpty(${errors}) { Result.Ok(${construct}) } else { Result.Err(${errors}) }
    _ -> Result.Err(${errors})
}`;
        return [
            `match ${items} {`,
            `    [${bound.map((one) => one.input).join(', ')}] -> {`,
            ...bound.map((one) => indent(`let ${one.result} = ${one.decoded}`, 8)),
            `        let ${errors} = Schema.concatAll([${groups.join(', ')}])`,
            indent(success, 8),
            `    }`,
            `    _ -> Result.Err([Schema.arityError(${at}, ${one.arity})])`,
            `}`,
        ].join('\n');
    };
    const unknown = `Result.Err([Schema.error(${at}, ${literal(
        node.validation.tagError.code,
    )}, ${literal(node.validation.tagError.expected)})])`;
    const chain = node.cases.length
        ? `${node.cases
              .map((one) => `if ${tag} == ${q(one.name)} {\n${indent(caseBody(one), 4)}\n}`)
              .join(' else ')} else {\n${indent(unknown, 4)}\n}`
        : unknown;
    return `Schema.decodeUnionValue(${value}, [], descriptor, ${literal(
        node.validation.tagError.expected,
    )}, fn (${tag}: String, ${items}: List(Schema.Input), ${at}: List(String)) {
${indent(chain, 4)}
})`;
}

function wrapNominalDecode(emit: Emit, expression: string, typeName: string): string {
    const item = emit.fresh('value');
    const errors = emit.fresh('errors');
    return `match ${expression} {
    Result.Ok(${item}) -> Result.Ok(${typeName}.(${item}))
    Result.Err(${errors}) -> Result.Err(${errors})
}`;
}

function decodeOwner(emit: Emit, value: string): string {
    const root = emit.plan.root;
    const typeName = emit.typeName;
    if (isNominalNode(root))
        return wrapNominalDecode(emit, decodeNode(emit, root, value, rootPath), typeName);
    if (root.kind === 'record')
        return decodeRecord(emit, root, value, rootPath, typeName, 'descriptor');
    if (root.kind === 'enum') return decodeEnum(emit, root, typeName, value);
    if (root.kind === 'union') return decodeUnion(emit, root, typeName, value);
    return wrapNominalDecode(emit, decodeNode(emit, root, value, rootPath), typeName);
}

function encodeScalar(node: Extract<PlanNode, { kind: 'scalar' }>, value: string): string {
    const input = `Schema.Input.${node.encoding.inputConstructor}`;
    switch (node.validation.op) {
        case 'bool':
        case 'string':
        case 'float':
            return `Result.Ok(${input}(${value}))`;
        case 'integer': {
            const text =
                node.encoding.integerText === 'number-to-decimal'
                    ? `Schema.showInt(Int.fromInteger(${value}))`
                    : node.validation.scalar === 'U64'
                      ? `Schema.showU64(${value})`
                      : `Schema.showInt(${value})`;
            return `Result.Ok(${input}(${text}))`;
        }
    }
}

function encodeNode(emit: Emit, node: PlanNode, value: string, path: Path): string {
    const identity = nominalIdentity(node);
    if (identity !== undefined)
        return `Schema.encodeNominal(${callOf(emit, identity)}, ${value}, ${pathSource(path)})`;
    switch (node.kind) {
        case 'scalar':
            return encodeScalar(node, value);
        case 'option': {
            const inner = emit.fresh('inner');
            const at = emit.fresh('path');
            return `Schema.encodeOptionValue(${value}, ${pathSource(
                path,
            )}, fn (${inner}, ${at}: List(String)) {
${indent(encodeNode(emit, node.inner, inner, { root: at, keys: [] }), 4)}
})`;
        }
        case 'list': {
            const item = emit.fresh('item');
            const at = emit.fresh('path');
            return `Schema.encodeList(${value}, fn (${item}, ${at}: List(String)) {
${indent(encodeNode(emit, node.item, item, { root: at, keys: [] }), 4)}
}, ${pathSource(path)})`;
        }
        case 'record':
            return encodeRecord(emit, node, value, path, undefined);
        case 'enum':
        case 'union':
            throw new Error('An enum or union shape is encoded by its owner');
        case 'nominal':
            throw new Error('A nominal reference was handled above');
    }
}

function encodeRecord(
    emit: Emit,
    node: PlanRecord,
    value: string,
    path: Path,
    typeName: string | undefined,
): string {
    const input = `Schema.Input.${node.encoding.inputConstructor}`;
    if (!node.fields.length) return `Result.Ok(${input}([]))`;
    const pattern = `${typeName ? `${typeName}.` : ''}{${node.fields
        .map((field) => field.key)
        .join(', ')}}`;
    const bound = node.fields.map((field) => ({
        key: field.key,
        encoded: emit.fresh('encoded'),
        text: encodeNode(emit, field.shape, field.key, within(path, field.key)),
    }));
    return `{
    let ${pattern} = ${value}
${bound.map((one) => indent(`let ${one.encoded} = ${one.text}`, 4)).join('\n')}
    Schema.encodeRecordFields([${bound.map((one) => `(${q(one.key)}, ${one.encoded})`).join(', ')}])
}`;
}

function encodeEnumOwner(
    emit: Emit,
    node: Extract<PlanNode, { kind: 'enum' }>,
    value: string,
): string {
    const typeName = emit.typeName;
    const input = `Schema.Input.${node.encoding.inputConstructor}`;
    const arms = node.cases
        .map((one) => `${typeName}.${one.name} -> Result.Ok(${input}(${q(one.name)}))`)
        .join('\n        ');
    return `{
    match ${value} {
        ${arms}
    }
}`;
}

function encodeUnion(
    emit: Emit,
    node: Extract<PlanNode, { kind: 'union' }>,
    typeName: string,
    value: string,
): string {
    const arm = (one: (typeof node.cases)[number]): string => {
        if (!one.payload.length)
            return `${typeName}.${one.name} -> Schema.encodeUnionCase(${q(one.name)}, [])`;
        const bound = one.payload.map((item, index) => {
            const part = emit.fresh('part');
            const encoded = emit.fresh('encoded');
            return {
                part,
                encoded,
                text: encodeNode(emit, item, part, within(rootPath, String(index))),
            };
        });
        return `${typeName}.${one.name}(${bound.map((one) => one.part).join(', ')}) -> {
${bound.map((one) => indent(`let ${one.encoded} = ${one.text}`, 4)).join('\n')}
    Schema.encodeUnionCase(${q(one.name)}, [${bound.map((one) => one.encoded).join(', ')}])
}`;
    };
    return `{
    match ${value} {
        ${node.cases.map((one) => indent(arm(one), 8).trimStart()).join('\n        ')}
    }
}`;
}

function unwrapEncode(emit: Emit, root: PlanNode, value: string): string {
    const inner = emit.fresh('inner');
    return `{
    let ${emit.typeName}.(${inner}) = ${value}
${indent(encodeNode(emit, root, inner, rootPath), 4)}
}`;
}

function encodeOwner(emit: Emit, value: string): string {
    const root = emit.plan.root;
    const typeName = emit.typeName;
    if (isNominalNode(root)) return unwrapEncode(emit, root, value);
    if (root.kind === 'record') return encodeRecord(emit, root, value, rootPath, typeName);
    if (root.kind === 'union') return encodeUnion(emit, root, typeName, value);
    if (root.kind === 'enum') return encodeEnumOwner(emit, root, value);
    return unwrapEncode(emit, root, value);
}

export function deriveSchema(
    request: SchemaDeriveRequest,
    context: SchemaDeriveContext,
): SchemaDerivation {
    const placeholders = new Map<string, string>();
    let counter = 0;
    const shaper = new Shaper(context, placeholders, request.loc);
    const cycle = schemaCycleMessage(request.typeName, context);
    if (cycle) return { error: new TypeDiagnostic('schema-cycle', request.loc, cycle) };

    // A wire conversion describes the owner-selected public type, never the backing.
    if (request.wire) {
        const wireShape = shaper.shape(request.wire, [], false);
        if (!isShape(wireShape)) return { error: wireShape };
        if (wireShape.kind !== 'nominal')
            return {
                error: new TypeDiagnostic(
                    'schema-wire',
                    request.loc,
                    'Cannot derive schema: a `wire` clause must name a nominal type that itself derives a schema',
                ),
            };
        const ref = schemaRef(wireShape.ref);
        const source = [
            `fn schema(): Schema(${request.typeName}) {`,
            `    let descriptor = Schema.describe(${ref}())`,
            `    let decode = fn (input: Schema.Input): Result(${request.typeName}, List(Schema.ValidationError)) {`,
            `        match Schema.decode(${ref}(), input) {`,
            `            Result.Ok(wire) -> ${request.typeName}.decodeWire(wire)`,
            `            Result.Err(errors) -> Result.Err(errors)`,
            `        }`,
            `    }`,
            `    let encode = fn (value: ${request.typeName}): Result(Schema.Input, List(Schema.ValidationError)) {`,
            `        match ${request.typeName}.encodeWire(value) {`,
            `            Result.Ok(wire) -> Schema.encode(${ref}(), wire)`,
            `            Result.Err(errors) -> Result.Err(errors)`,
            `        }`,
            `    }`,
            `    Schema.make(descriptor, decode, encode)`,
            `}`,
        ].join('\n');
        // The published descriptor describes the wire type, so external shapes describe it too.
        return { source, placeholders, shape: wireShape };
    }

    if (!request.backing)
        return {
            error: new TypeDiagnostic(
                'schema-unsupported',
                request.loc,
                'Cannot derive schema without a backing type',
            ),
        };
    const shape = shaper.shape(request.backing, [], true);
    if (!isShape(shape)) return { error: shape };

    const planned = buildSchemaPlan(request, context, shape, placeholders);
    if ('error' in planned) return { error: planned.error };
    const emit: Emit = {
        ...planned,
        fresh: (prefix) => `${prefix}${counter++}`,
        typeName: request.typeName,
    };

    const name = q(emit.plan.name);
    const description = optionOf(emit.plan.description);
    const descriptor = `Schema.nominalKind(${name}, ${description}, ${descriptorOf(
        emit,
        emit.plan.root,
    )})`;
    const decode = decodeOwner(emit, 'input');
    const encode = encodeOwner(emit, 'value');
    const source = [
        `fn schema(): Schema(${request.typeName}) {`,
        `    let descriptor = ${descriptor}`,
        `    let decode = fn (input: Schema.Input): Result(${request.typeName}, List(Schema.ValidationError)) {`,
        indent(decode, 8),
        `    }`,
        `    let encode = fn (value: ${request.typeName}): Result(Schema.Input, List(Schema.ValidationError)) {`,
        indent(encode, 8),
        `    }`,
        `    Schema.make(descriptor, decode, encode)`,
        `}`,
    ].join('\n');
    return { source, placeholders, shape };
}

const schemaRef = (ref: NominalRef): string =>
    ref.kind === 'local' ? `${ref.name}.schema` : ref.placeholder;
