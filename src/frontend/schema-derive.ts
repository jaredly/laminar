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
import { compareCodePoints } from '../boundary/fingerprint.ts';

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

export type Scalar = 'Bool' | 'String' | 'U8' | 'U32' | 'Int' | 'U64' | 'Float';
const scalars = new Set<Scalar>(['Bool', 'String', 'U8', 'U32', 'Int', 'U64', 'Float']);
const scalar = (name: string): name is Scalar => scalars.has(name as Scalar);

type NominalRef = { kind: 'local'; name: string } | { kind: 'imported'; placeholder: string };
/**
 * A checked field default in the subset a schema can describe: its shape is resolved, so it
 * names no local spellings and can be published, fingerprinted and encoded without the
 * declaring module. Integers keep their exact digit text and floats keep signed zero.
 */
export type SchemaDefault =
    | { kind: 'bool'; value: boolean }
    | { kind: 'string'; value: string }
    | { kind: 'int'; text: string; scalar: string }
    | { kind: 'float'; value: number }
    | { kind: 'option'; value: SchemaDefault | null }
    | { kind: 'record'; fields: { key: string; value: SchemaDefault }[] }
    | { kind: 'enum'; name: string };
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

/** A generated source text and the canonical identities it refers to. */
type Out = {
    text: string;
    placeholders: Map<string, string>;
    fresh: (prefix: string) => string;
    /** Set when the type is on a cycle: the members a descriptor unfolds instead of calling. */
    recursion?: {
        owner: string;
        members: ReadonlySet<string>;
        peers: ReadonlyMap<string, { shape: Shape; description?: string }>;
        /** The members being unfolded right now, outermost first. */
        stack: string[];
    };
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
/** A canonical default as the `Schema.Input` expression that encodes it. */
const inputOf = (value: SchemaDefault): string => {
    switch (value.kind) {
        case 'bool':
            return `Schema.Input.IBool(${value.value})`;
        case 'string':
            return `Schema.Input.IString(${literal(value.value)})`;
        case 'int':
            return `Schema.Input.IInteger(${q(value.text)})`;
        case 'float':
            return `Schema.Input.IFloat(${floatSource(value.value)})`;
        case 'option':
            return value.value === null
                ? 'Schema.Input.INone'
                : `Schema.Input.ISome(${inputOf(value.value)})`;
        case 'record':
            return `Schema.Input.IRecord([${value.fields
                .map((field) => `(${q(field.key)}, ${inputOf(field.value)})`)
                .join(', ')}])`;
        case 'enum':
            return `Schema.Input.IEnum(${q(value.name)})`;
    }
};
/** An `Option(Input)` of a default, for the generated descriptor. */
const defaultOption = (value: SchemaDefault | undefined): string =>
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
                    const cases: { name: string; description?: string; payload: Shape[] }[] = [];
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
                if (baseName(full) === 'Option' && !hasPrefix(full)) {
                    if (args.length !== 1)
                        return new TypeDiagnostic(
                            'schema-unsupported',
                            type.loc,
                            `Cannot derive schema: ${pathText(path)} uses \`Option\` with ${args.length} arguments`,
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
                    ? `Cannot derive schema: ${pathText(path)} has type \`${written}\`, whose own schema could not be derived`
                    : `Cannot derive schema: ${pathText(path)} has type \`${written}\`, whose owner has not written \`derive schema\``,
            );
        const member = this.context.imported.get(target);
        if (member !== undefined)
            return { kind: 'nominal', ref: this.imported(member), name: baseName(written) };
        return new TypeDiagnostic(
            'schema-missing-permission',
            loc,
            `Cannot derive schema: ${pathText(path)} has type \`${written}\`, whose owner has not published a schema capability`,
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

/** Whether exact integer text fits the scalar's inherent range. */
const integerInRange = (text: string, scalar: string): boolean => {
    if (!/^-?(?:0|[1-9][0-9]*)$/u.test(text)) return false;
    const value = BigInt(text);
    switch (scalar) {
        case 'U8':
            return value >= 0n && value <= 255n;
        case 'U32':
            return value >= 0n && value <= 4294967295n;
        case 'U64':
            return value >= 0n && value <= 18446744073709551615n;
        default:
            return value >= -9223372036854775808n && value <= 9223372036854775807n;
    }
};
/** A finite binary64 as Laminar source text, which has no exponent form. */
const floatSource = (value: number): string => {
    if (Object.is(value, -0)) return '-0.0';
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

export function deriveSchema(
    request: SchemaDeriveRequest,
    context: SchemaDeriveContext,
): SchemaDerivation {
    const placeholders = new Map<string, string>();
    let counter = 0;
    const out: Out = {
        text: '',
        placeholders,
        fresh: (prefix) => `${prefix}${counter++}`,
    };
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
            `    let decode = fn (input: Schema.Input): Schema.Result(${request.typeName}, List(Schema.ValidationError)) {`,
            `        match Schema.decode(${ref}(), input) {`,
            `            Schema.Result.Ok(wire) -> ${request.typeName}.decodeWire(wire)`,
            `            Schema.Result.Err(errors) -> Schema.Result.Err(errors)`,
            `        }`,
            `    }`,
            `    let encode = fn (value: ${request.typeName}): Schema.Result(Schema.Input, List(Schema.ValidationError)) {`,
            `        match ${request.typeName}.encodeWire(value) {`,
            `            Schema.Result.Ok(wire) -> Schema.encode(${ref}(), wire)`,
            `            Schema.Result.Err(errors) -> Schema.Result.Err(errors)`,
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

    // A type on a cycle describes the other members of its cycle by unfolding them here, and
    // each back-edge as a `RefKind`, so the descriptor is finite and never calls itself.
    const group = schemaGroup(request.typeName, context);
    if (group.recursive) {
        const peers = new Map<string, { shape: Shape; description?: string }>();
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
            if (member === request.typeName) continue;
            const peer = context.peer?.(member);
            const peerShape = peer && new Shaper(peer.context, placeholders, request.loc);
            const shaped = peerShape && peer && peerShape.shape(peer.backing, [], true);
            if (!peer || !shaped || !isShape(shaped))
                return {
                    error: new TypeDiagnostic(
                        'schema-missing-permission',
                        request.loc,
                        `Cannot derive schema: \`${request.typeName}\` is recursive through \`${member}\`, whose own schema could not be derived`,
                    ),
                };
            peers.set(member, {
                shape: shaped,
                ...(peer.description !== undefined ? { description: peer.description } : {}),
            });
        }
        out.recursion = {
            owner: request.typeName,
            members: new Set(group.members),
            peers,
            stack: [request.typeName],
        };
    }

    const name = q(request.name);
    const description = optionOf(request.description);
    const descriptor = `Schema.nominalKind(${name}, ${description}, ${descriptorOf(out, shape)})`;
    const decode = decodeOwner(out, shape, request.typeName, 'input');
    const encode = encodeOwner(out, shape, request.typeName, 'value');
    const source = [
        `fn schema(): Schema(${request.typeName}) {`,
        `    let descriptor = ${descriptor}`,
        `    let decode = fn (input: Schema.Input): Schema.Result(${request.typeName}, List(Schema.ValidationError)) {`,
        indent(decode, 8),
        `    }`,
        `    let encode = fn (value: ${request.typeName}): Schema.Result(Schema.Input, List(Schema.ValidationError)) {`,
        indent(encode, 8),
        `    }`,
        `    Schema.make(descriptor, decode, encode)`,
        `}`,
    ].join('\n');
    return { source, placeholders, shape };
}

const indent = (text: string, spaces: number): string =>
    text
        .split('\n')
        .map((line) => (line.trim() ? `${' '.repeat(spaces)}${line}` : line))
        .join('\n');

const schemaRef = (ref: NominalRef): string =>
    ref.kind === 'local' ? `${ref.name}.schema` : ref.placeholder;

/**
 * A validation path in generated source: literal keys below either the root or a runtime path
 * variable. A list element's decoder receives its own path as a parameter, so everything below
 * the element is spelled relative to that variable.
 */
type Path = { root?: string; keys: readonly string[] };
const rootPath: Path = { keys: [] };
const within = (path: Path, key: string): Path => ({ ...path, keys: [...path.keys, key] });
const pathSource = (path: Path): string =>
    path.root === undefined
        ? JSON.stringify(path.keys)
        : path.keys.reduce((acc, key) => `Schema.child(${acc}, ${q(key)})`, path.root);

function descriptorOf(out: Out, shape: Shape): string {
    switch (shape.kind) {
        case 'scalar':
            return shape.name === 'Float'
                ? 'Schema.floatKind("Float")'
                : shape.name === 'Bool'
                  ? 'Schema.boolKind("Bool")'
                  : shape.name === 'String'
                    ? 'Schema.stringKind("String")'
                    : `Schema.integerKind(${q(shape.name)})`;
        case 'option':
            return `Schema.optionKind(${descriptorOf(out, shape.inner)})`;
        case 'record':
            return `Schema.recordKind([${shape.fields
                .map(
                    (field) =>
                        `Schema.field(${q(field.key)}, ${optionOf(field.description)}, ${defaultOption(field.default)}, ${descriptorOf(out, field.shape)})`,
                )
                .join(', ')}])`;
        case 'enum':
            return `Schema.enumKind([${shape.cases
                .map((one) => `Schema.enumCase(${q(one.name)}, ${optionOf(one.description)})`)
                .join(', ')}])`;
        case 'list':
            return `Schema.listKind(${descriptorOf(out, shape.item)})`;
        case 'union':
            return `Schema.unionKind([${shape.cases
                .map(
                    (one) =>
                        `Schema.unionCase(${q(one.name)}, ${optionOf(one.description)}, [${one.payload
                            .map((item) => descriptorOf(out, item))
                            .join(', ')}])`,
                )
                .join(', ')}])`;
        case 'nominal': {
            const recursion = out.recursion;
            if (recursion && shape.ref.kind === 'local' && recursion.members.has(shape.ref.name)) {
                const target = shape.ref.name;
                // An enclosing member of the cycle is a back-reference, never expanded again.
                if (recursion.stack.includes(target))
                    return `Schema.refKind(${q(baseName(target))})`;
                const peer = recursion.peers.get(target)!;
                recursion.stack.push(target);
                try {
                    return `Schema.nominalKind(${q(baseName(target))}, ${optionOf(peer.description)}, ${descriptorOf(out, peer.shape)})`;
                } finally {
                    recursion.stack.pop();
                }
            }
            return `Schema.describe(${schemaRef(shape.ref)}())`;
        }
    }
}

const decodeCall = (name: Scalar): string =>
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

const expectedOf = (shape: Shape): string =>
    shape.kind === 'scalar' || shape.kind === 'nominal'
        ? shape.name
        : shape.kind === 'record'
          ? 'record'
          : shape.kind === 'option'
            ? 'option'
            : shape.kind === 'list'
              ? 'list'
              : shape.kind === 'union'
                ? 'union'
                : 'enum';

/** An expression of type `Result(T, List(ValidationError))` decoding `value` as `shape`. */
function decodeValue(out: Out, shape: Shape, value: string, path: Path): string {
    const p = pathSource(path);
    switch (shape.kind) {
        case 'scalar':
            return `${decodeCall(shape.name)}(Schema.Lookup.Found(${value}), ${p})`;
        case 'nominal': {
            const item = out.fresh('value');
            const errors = out.fresh('errors');
            // A block, so this can be the scrutinee of an enclosing `match` such as an option's.
            return `{
    match Schema.decode(${schemaRef(shape.ref)}(), ${value}) {
        Schema.Result.Ok(${item}) -> Schema.Result.Ok(${item})
        Schema.Result.Err(${errors}) -> Schema.Result.Err(Schema.prepend(${p}, ${errors}))
    }
}`;
        }
        case 'option': {
            const inner = out.fresh('inner');
            const item = out.fresh('value');
            const errors = out.fresh('errors');
            return `{
    match ${value} {
        Schema.Input.INone -> Schema.Result.Ok(Option.None)
        Schema.Input.ISome(${inner}) -> match ${decodeValue(out, shape.inner, inner, path)} {
            Schema.Result.Ok(${item}) -> Schema.Result.Ok(Option.Some(${item}))
            Schema.Result.Err(${errors}) -> Schema.Result.Err(${errors})
        }
        _ -> Schema.Result.Err([Schema.error(${p}, "option-tag", "None or Some")])
    }
}`;
        }
        case 'record':
            return decodeRecordValue(out, shape.fields, value, path);
        case 'list': {
            const items = out.fresh('items');
            const item = out.fresh('item');
            const at = out.fresh('at');
            // The element decoder receives the element's own path, so it bakes in no index.
            return `{
    match ${value} {
        Schema.Input.IList(${items}) -> Schema.decodeList(${items}, fn (${item}: Schema.Input, ${at}: List(String)) {
            ${indent(decodeValue(out, shape.item, item, { keys: [], root: at }), 12)}
        }, ${p})
        _ -> Schema.Result.Err([Schema.error(${p}, "shape", "list")])
    }
}`;
        }
        case 'enum':
        case 'union':
            // Only a nominal owner's own backing reaches this; a field of enum or union type is nominal.
            throw new Error('An enum or union shape is decoded by its owner');
    }
}

function decodeField(
    out: Out,
    shape: Shape,
    key: string,
    entries: string,
    path: Path,
    value: SchemaDefault | undefined,
): string {
    const p = pathSource(path);
    const fallback =
        value === undefined
            ? undefined
            : shape.kind === 'scalar'
              ? `${decodeCall(shape.name)}(Schema.Lookup.Found(${inputOf(value)}), ${p})`
              : decodeValue(out, shape, inputOf(value), path);
    if (shape.kind === 'scalar' && value === undefined)
        return `${decodeCall(shape.name)}(Schema.lookup(${q(key)}, ${entries}), ${p})`;
    const found = out.fresh('value');
    const missing =
        fallback ??
        (shape.kind === 'option'
            ? `Schema.Result.Ok(Option.None)`
            : `Schema.Result.Err([Schema.error(${p}, "missing", ${q(expectedOf(shape))})])`);
    return `match Schema.lookup(${q(key)}, ${entries}) {
    Schema.Lookup.Found(${found}) -> ${decodeValue(out, shape, found, path)}
    Schema.Lookup.Missing -> ${missing}
    Schema.Lookup.Duplicated -> Schema.Result.Err([Schema.error(${p}, "duplicate", ${q(expectedOf(shape))})])
}`;
}

function decodeOwner(out: Out, shape: Shape, typeName: string, value: string): string {
    if (shape.kind === 'record') {
        // The owner constructs its own nominal record.
        return decodeRecordValue(out, shape.fields, value, rootPath, typeName);
    }
    if (shape.kind === 'enum') return decodeEnum(shape, typeName, value);
    if (shape.kind === 'union') return decodeUnion(out, shape, typeName, value);
    const item = out.fresh('value');
    const errors = out.fresh('errors');
    return `match ${decodeValue(out, shape, value, rootPath)} {
    Schema.Result.Ok(${item}) -> Schema.Result.Ok(${typeName}.(${item}))
    Schema.Result.Err(${errors}) -> Schema.Result.Err(${errors})
}`;
}

/** A record decoder; with `typeName` it constructs that nominal record, else a structural one. */
function decodeRecordValue(
    out: Out,
    fields: readonly ShapeField[],
    value: string,
    path: Path,
    typeName?: string,
): string {
    const p = pathSource(path);
    const entries = out.fresh('entries');
    const own = fields.map((field) => {
        const variable = out.fresh('field');
        return {
            ...field,
            variable,
            text: decodeField(
                out,
                field.shape,
                field.key,
                entries,
                within(path, field.key),
                field.default,
            ),
        };
    });
    const errorName = out.fresh('errors');
    const descriptor = `[${fields
        .map(
            (field) =>
                `Schema.field(${q(field.key)}, ${optionOf(field.description)}, ${defaultOption(field.default)}, ${descriptorOf(out, field.shape)})`,
        )
        .join(', ')}]`;
    const unknown = `Schema.unknownErrors(${descriptor}, ${p}, ${entries})`;
    const errors = own.length
        ? own
              .map((field) => `Schema.errorsOf(${field.variable})`)
              .reduceRight((rest, one) => `Schema.concat(${one}, ${rest})`, unknown)
        : unknown;
    const construct = own.length
        ? `${typeName ? `${typeName}.` : ''}{${own
              .map((field) => `${field.key}: ${field.variable}`)
              .join(', ')}}`
        : typeName
          ? `${typeName}.({})`
          : '({})';
    const success =
        own.length === 0
            ? `if Schema.isEmpty(${errorName}) then Schema.Result.Ok(${construct}) else Schema.Result.Err(${errorName})`
            : own.length === 1
              ? `match ${own[0]!.variable} {
    Schema.Result.Ok(${own[0]!.variable}) -> if Schema.isEmpty(${errorName}) then Schema.Result.Ok(${construct}) else Schema.Result.Err(${errorName})
    Schema.Result.Err(_) -> Schema.Result.Err(${errorName})
}`
              : `match (${own.map((field) => field.variable).join(', ')}) {
    (${own.map((field) => `Schema.Result.Ok(${field.variable})`).join(', ')}) -> if Schema.isEmpty(${errorName}) then Schema.Result.Ok(${construct}) else Schema.Result.Err(${errorName})
    _ -> Schema.Result.Err(${errorName})
}`;
    return `{
    match ${value} {
        Schema.Input.IRecord(${entries}) -> {
            ${own.map((field) => `let ${field.variable} = ${field.text}`).join('\n            ')}
            let ${errorName} = ${errors}
            ${indent(success, 12)}
        }
        _ -> Schema.Result.Err([Schema.error(${p}, "shape", "record")])
    }
}`;
}

function decodeEnum(
    shape: { cases: { name: string; description?: string }[] },
    typeName: string,
    value: string,
): string {
    const name = '__case';
    const expected = q(shape.cases.map((one) => one.name).join('|'));
    const chain = shape.cases.length
        ? `${shape.cases
              .map(
                  (one) =>
                      `if ${name} == ${q(one.name)} then { Schema.Result.Ok(${typeName}.${one.name}) }`,
              )
              .join(
                  ' else ',
              )} else { Schema.Result.Err([Schema.error([], "enum-case", ${expected})]) }`
        : `Schema.Result.Err([Schema.error([], "enum-case", ${expected})])`;
    return `{
    match ${value} {
        Schema.Input.IEnum(${name}) -> ${chain}
        _ -> Schema.Result.Err([Schema.error([], "shape", "enum")])
    }
}`;
}

/**
 * A union owner's decoder: match `ICase(name, items)`, pick the case by name, require the case's
 * arity, and decode each payload item at its own index. Payload errors are all reported.
 */
function decodeUnion(
    out: Out,
    shape: Extract<Shape, { kind: 'union' }>,
    typeName: string,
    value: string,
): string {
    const tag = out.fresh('tag');
    const items = out.fresh('items');
    const expected = q(shape.cases.map((one) => one.name).join('|'));
    const decodeCase = (one: (typeof shape.cases)[number]): string => {
        if (!one.payload.length)
            return `match ${items} {
    [] -> Schema.Result.Ok(${typeName}.${one.name})
    _ -> Schema.Result.Err([Schema.arityError([], 0)])
}`;
        const bound = one.payload.map((item, index) => ({
            item,
            index,
            input: out.fresh('input'),
            result: out.fresh('part'),
        }));
        const errors = out.fresh('errors');
        const construct = `${typeName}.${one.name}(${bound.map((one) => one.result).join(', ')})`;
        const failures = bound
            .map((one) => `Schema.errorsOf(${one.result})`)
            .reduceRight((rest, one) => `Schema.concat(${one}, ${rest})`, '[]');
        const success =
            bound.length === 1
                ? `match ${bound[0]!.result} {
    Schema.Result.Ok(${bound[0]!.result}) -> if Schema.isEmpty(${errors}) then Schema.Result.Ok(${construct}) else Schema.Result.Err(${errors})
    Schema.Result.Err(_) -> Schema.Result.Err(${errors})
}`
                : `match (${bound.map((one) => one.result).join(', ')}) {
    (${bound.map((one) => `Schema.Result.Ok(${one.result})`).join(', ')}) -> if Schema.isEmpty(${errors}) then Schema.Result.Ok(${construct}) else Schema.Result.Err(${errors})
    _ -> Schema.Result.Err(${errors})
}`;
        return `match ${items} {
    [${bound.map((one) => one.input).join(', ')}] -> {
        ${bound
            .map(
                (one) =>
                    `let ${one.result} = ${decodeValue(out, one.item, one.input, within(rootPath, String(one.index)))}`,
            )
            .join('\n        ')}
        let ${errors} = ${failures}
        ${indent(success, 8)}
    }
    _ -> Schema.Result.Err([Schema.arityError([], ${bound.length})])
}`;
    };
    const unknown = `Schema.Result.Err([Schema.error([], "union-tag", ${expected})])`;
    const chain = shape.cases.length
        ? `${shape.cases
              .map((one) => `if ${tag} == ${q(one.name)} then {\n${indent(decodeCase(one), 4)}\n}`)
              .join(' else ')} else { ${unknown} }`
        : unknown;
    return `{
    match ${value} {
        Schema.Input.ICase(${tag}, ${items}) -> ${chain}
        _ -> Schema.Result.Err([Schema.error([], "shape", "union")])
    }
}`;
}

function encodeValue(out: Out, shape: Shape, value: string, path: Path): string {
    switch (shape.kind) {
        case 'scalar':
            return encodeScalar(shape.name, value);
        case 'nominal': {
            const item = out.fresh('value');
            const errors = out.fresh('errors');
            // A block, so this can be the scrutinee of an enclosing `match` such as an option's.
            return `{
    match Schema.encode(${schemaRef(shape.ref)}(), ${value}) {
        Schema.Result.Ok(${item}) -> Schema.Result.Ok(${item})
        Schema.Result.Err(${errors}) -> Schema.Result.Err(Schema.prepend(${pathSource(path)}, ${errors}))
    }
}`;
        }
        case 'option': {
            const inner = out.fresh('inner');
            const item = out.fresh('value');
            const errors = out.fresh('errors');
            return `{
    match ${value} {
        Option.None -> Schema.Result.Ok(Schema.Input.INone)
        Option.Some(${inner}) -> match ${encodeValue(out, shape.inner, inner, path)} {
            Schema.Result.Ok(${item}) -> Schema.Result.Ok(Schema.Input.ISome(${item}))
            Schema.Result.Err(${errors}) -> Schema.Result.Err(${errors})
        }
    }
}`;
        }
        case 'record':
            return encodeRecord(out, shape.fields, value, path);
        case 'list': {
            const item = out.fresh('item');
            const at = out.fresh('at');
            return `{
    Schema.encodeList(${value}, fn (${item}, ${at}: List(String)) {
        ${indent(encodeValue(out, shape.item, item, { keys: [], root: at }), 8)}
    }, ${pathSource(path)})
}`;
        }
        case 'enum':
        case 'union':
            throw new Error('An enum or union shape is encoded by its owner');
    }
}

function encodeScalar(name: Scalar, value: string): string {
    switch (name) {
        case 'Bool':
            return `Schema.Result.Ok(Schema.Input.IBool(${value}))`;
        case 'String':
            return `Schema.Result.Ok(Schema.Input.IString(${value}))`;
        case 'Float':
            return `Schema.Result.Ok(Schema.Input.IFloat(${value}))`;
        case 'Int':
            return `Schema.Result.Ok(Schema.Input.IInteger(Schema.showInt(${value})))`;
        case 'U64':
            return `Schema.Result.Ok(Schema.Input.IInteger(Schema.showU64(${value})))`;
        case 'U8':
        case 'U32':
            return `Schema.Result.Ok(Schema.Input.IInteger(Schema.showInt(Int.fromInteger(${value}))))`;
    }
}

function encodeRecord(
    out: Out,
    fields: readonly { key: string; shape: Shape }[],
    value: string,
    path: Path,
    typeName?: string,
): string {
    if (!fields.length) return `Schema.Result.Ok(Schema.Input.IRecord([]))`;
    const bound = fields.map((field) => ({
        ...field,
        variable: field.key,
        encoded: out.fresh('encoded'),
    }));
    const pattern = `${typeName ? `${typeName}.` : ''}{${bound.map((field) => field.variable).join(', ')}}`;
    const errors = out.fresh('errors');
    const parts = bound.map((field) => `Schema.errorsOf(${field.encoded})`);
    const errorsText = parts.length
        ? parts.reduceRight((rest, one) => `Schema.concat(${one}, ${rest})`, '[]')
        : '[]';
    const fieldText = (field: (typeof bound)[number]) =>
        encodeValue(out, field.shape, field.variable, within(path, field.key));
    const ok =
        bound.length === 1
            ? `match ${bound[0]!.encoded} {
    Schema.Result.Ok(${bound[0]!.encoded}) -> Schema.Result.Ok(Schema.Input.IRecord([(${q(bound[0]!.key)}, ${bound[0]!.encoded})]))
    Schema.Result.Err(_) -> Schema.Result.Err(${errors})
}`
            : `match (${bound.map((field) => field.encoded).join(', ')}) {
    (${bound.map((field) => `Schema.Result.Ok(${field.encoded})`).join(', ')}) -> Schema.Result.Ok(Schema.Input.IRecord([${bound
        .map((field) => `(${q(field.key)}, ${field.encoded})`)
        .join(', ')}]))
    _ -> Schema.Result.Err(${errors})
}`;
    return `{
    let ${pattern} = ${value}
    ${bound.map((field) => `let ${field.encoded} = ${fieldText(field)}`).join('\n    ')}
    let ${errors} = ${errorsText}
    ${indent(ok, 4)}
}`;
}

function encodeOwner(out: Out, shape: Shape, typeName: string, value: string): string {
    if (shape.kind === 'record') return encodeRecord(out, shape.fields, value, rootPath, typeName);
    if (shape.kind === 'union') return encodeUnion(out, shape, typeName, value);
    if (shape.kind === 'enum') {
        const arm = shape.cases
            .map(
                (one) =>
                    `${typeName}.${one.name} -> Schema.Result.Ok(Schema.Input.IEnum(${q(one.name)}))`,
            )
            .join('\n        ');
        return `{
    match ${value} {
        ${arm}
    }
}`;
    }
    const inner = out.fresh('inner');
    return `{
    let ${typeName}.(${inner}) = ${value}
    ${indent(encodeValue(out, shape, inner, rootPath), 4)}
}`;
}

/** A union owner's encoder: one arm per case, building `ICase(name, payload)`. */
function encodeUnion(
    out: Out,
    shape: Extract<Shape, { kind: 'union' }>,
    typeName: string,
    value: string,
): string {
    const arm = (one: (typeof shape.cases)[number]): string => {
        if (!one.payload.length)
            return `${typeName}.${one.name} -> Schema.Result.Ok(Schema.Input.ICase(${q(one.name)}, []))`;
        const bound = one.payload.map((item, index) => ({
            item,
            index,
            part: out.fresh('part'),
            encoded: out.fresh('encoded'),
        }));
        const errors = out.fresh('errors');
        const failures = bound
            .map((one) => `Schema.errorsOf(${one.encoded})`)
            .reduceRight((rest, one) => `Schema.concat(${one}, ${rest})`, '[]');
        const built = `Schema.Result.Ok(Schema.Input.ICase(${q(one.name)}, [${bound.map((one) => one.encoded).join(', ')}]))`;
        const ok =
            bound.length === 1
                ? `match ${bound[0]!.encoded} {
    Schema.Result.Ok(${bound[0]!.encoded}) -> ${built}
    Schema.Result.Err(_) -> Schema.Result.Err(${errors})
}`
                : `match (${bound.map((one) => one.encoded).join(', ')}) {
    (${bound.map((one) => `Schema.Result.Ok(${one.encoded})`).join(', ')}) -> ${built}
    _ -> Schema.Result.Err(${errors})
}`;
        return `${typeName}.${one.name}(${bound.map((one) => one.part).join(', ')}) -> {
    ${bound
        .map(
            (one) =>
                `let ${one.encoded} = ${encodeValue(out, one.item, one.part, within(rootPath, String(one.index)))}`,
        )
        .join('\n    ')}
    let ${errors} = ${failures}
    ${indent(ok, 4)}
}`;
    };
    return `{
    match ${value} {
        ${shape.cases.map((one) => indent(arm(one), 8).trimStart()).join('\n        ')}
    }
}`;
}
