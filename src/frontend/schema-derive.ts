// Generation of the `T.schema()` member for `derive schema` (docs/plans/derive-schema-plan.md,
// stage 2).
//
// The compiler emits ordinary Laminar source and parses it back into the impl's AST, so the
// generated descriptor and typed decode/encode closures are checked, owned and lowered exactly
// like a hand-written member. Nested nominal schemas are composed through their public
// `Schema(U)` capabilities; for an imported type the call is a placeholder replaced by that
// member's canonical identity, because a source file need not be able to spell it.
import type { Type, TypeDecl } from './ast.ts';
import { descriptionAt, type DocIndex } from './doc-comments.ts';
import { TypeDiagnostic } from './types.ts';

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
 * The checked shape of one authorized type. A nominal node is a reference: its own shape is
 * published beside it, keyed by canonical identity, so external generators inline it.
 */
export type SchemaShape =
    | { kind: 'scalar'; name: Scalar }
    | { kind: 'option'; inner: SchemaShape }
    | { kind: 'record'; fields: { key: string; description?: string; shape: SchemaShape }[] }
    | { kind: 'enum'; cases: { name: string; description?: string }[] }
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
const pathText = (path: readonly string[]): string =>
    path.length ? `\`${path.join('.')}\`` : 'the root value';

/** A shape is built only from the finite subset stage 2 admits. */
class Shaper {
    private readonly out: Map<string, string>;
    constructor(
        private readonly context: SchemaDeriveContext,
        placeholders: Map<string, string>,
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
                const fields: { key: string; description?: string; shape: Shape }[] = [];
                for (const field of type.fields) {
                    const shape = this.shape(field.type, [...path, field.name], false);
                    if (!isShape(shape)) return shape;
                    // A field's description is its documentation comment, if it has one.
                    const description = this.context.docs
                        ? descriptionAt(this.context.docs, field.loc)
                        : undefined;
                    fields.push({
                        key: field.name,
                        ...(description ? { description } : {}),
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
                if (type.cases.some((one) => one.args.length))
                    return this.unsupported(
                        type.loc,
                        path,
                        'a union case with a payload; payload unions are not yet supported',
                    );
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

/** A chain from `owner` back to itself through the local nominal declarations, if one exists. */
export function schemaCycle(owner: string, context: SchemaDeriveContext): string[] | undefined {
    const visit = (name: string, path: string[]): string[] | undefined => {
        const declaration = context.localTypes.get(name);
        if (!declaration || declaration.type !== 'nominal') return undefined;
        const refs: string[] = [];
        localNominalRefs(declaration.backing, context, refs);
        for (const ref of refs) {
            if (ref === owner) return [...path, name, owner];
            if (path.includes(ref)) return [...path, name, ref];
            if (!context.localSchemaTypes.has(ref)) continue;
            const found = visit(ref, [...path, name]);
            if (found) return found;
        }
        return undefined;
    };
    return visit(owner, []);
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
    const shaper = new Shaper(context, placeholders);
    const cycle = schemaCycle(request.typeName, context);
    if (cycle)
        return {
            error: new TypeDiagnostic(
                'schema-cycle',
                request.loc,
                `Cannot derive schema: the shape of \`${request.typeName}\` refers to itself: ${cycle.join(' -> ')}`,
            ),
        };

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
                        `Schema.field(${q(field.key)}, ${optionOf(field.description)}, ${descriptorOf(out, field.shape)})`,
                )
                .join(', ')}])`;
        case 'enum':
            return `Schema.enumKind([${shape.cases
                .map((one) => `Schema.enumCase(${q(one.name)}, ${optionOf(one.description)})`)
                .join(', ')}])`;
        case 'nominal':
            return `Schema.describe(${schemaRef(shape.ref)}())`;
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
            : 'enum';

/** An expression of type `Result(T, List(ValidationError))` decoding `value` as `shape`. */
function decodeValue(out: Out, shape: Shape, value: string, path: readonly string[]): string {
    const p = JSON.stringify(path);
    switch (shape.kind) {
        case 'scalar':
            return `${decodeCall(shape.name)}(Schema.Lookup.Found(${value}), ${p})`;
        case 'nominal': {
            const item = out.fresh('value');
            const errors = out.fresh('errors');
            return `match Schema.decode(${schemaRef(shape.ref)}(), ${value}) {
    Schema.Result.Ok(${item}) -> Schema.Result.Ok(${item})
    Schema.Result.Err(${errors}) -> Schema.Result.Err(Schema.prepend(${p}, ${errors}))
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
        case 'enum':
            // Only a nominal owner's own backing reaches this; a field of enum type is nominal.
            throw new Error('An enum shape is decoded by its owner');
    }
}

function decodeField(
    out: Out,
    shape: Shape,
    key: string,
    entries: string,
    path: readonly string[],
): string {
    if (shape.kind === 'scalar')
        return `${decodeCall(shape.name)}(Schema.lookup(${q(key)}, ${entries}), ${JSON.stringify(path)})`;
    const found = out.fresh('value');
    const missing =
        shape.kind === 'option'
            ? `Schema.Result.Ok(Option.None)`
            : `Schema.Result.Err([Schema.error(${JSON.stringify(path)}, "missing", ${q(expectedOf(shape))})])`;
    return `match Schema.lookup(${q(key)}, ${entries}) {
    Schema.Lookup.Found(${found}) -> ${decodeValue(out, shape, found, path)}
    Schema.Lookup.Missing -> ${missing}
    Schema.Lookup.Duplicated -> Schema.Result.Err([Schema.error(${JSON.stringify(path)}, "duplicate", ${q(expectedOf(shape))})])
}`;
}

function decodeOwner(out: Out, shape: Shape, typeName: string, value: string): string {
    if (shape.kind === 'record') {
        // The owner constructs its own nominal record.
        return decodeRecordValue(out, shape.fields, value, [], typeName);
    }
    if (shape.kind === 'enum') return decodeEnum(shape, typeName, value);
    const item = out.fresh('value');
    const errors = out.fresh('errors');
    return `match ${decodeValue(out, shape, value, [])} {
    Schema.Result.Ok(${item}) -> Schema.Result.Ok(${typeName}.(${item}))
    Schema.Result.Err(${errors}) -> Schema.Result.Err(${errors})
}`;
}

/** A record decoder; with `typeName` it constructs that nominal record, else a structural one. */
function decodeRecordValue(
    out: Out,
    fields: readonly { key: string; description?: string; shape: Shape }[],
    value: string,
    path: readonly string[],
    typeName?: string,
): string {
    const p = JSON.stringify(path);
    const entries = out.fresh('entries');
    const own = fields.map((field) => {
        const variable = out.fresh('field');
        return {
            ...field,
            variable,
            text: decodeField(out, field.shape, field.key, entries, [...path, field.key]),
        };
    });
    const errorName = out.fresh('errors');
    const descriptor = `[${fields
        .map(
            (field) =>
                `Schema.field(${q(field.key)}, ${optionOf(field.description)}, ${descriptorOf(out, field.shape)})`,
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

function encodeValue(out: Out, shape: Shape, value: string, path: readonly string[]): string {
    switch (shape.kind) {
        case 'scalar':
            return encodeScalar(shape.name, value);
        case 'nominal': {
            const item = out.fresh('value');
            const errors = out.fresh('errors');
            return `match Schema.encode(${schemaRef(shape.ref)}(), ${value}) {
    Schema.Result.Ok(${item}) -> Schema.Result.Ok(${item})
    Schema.Result.Err(${errors}) -> Schema.Result.Err(Schema.prepend(${JSON.stringify(path)}, ${errors}))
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
        case 'enum':
            throw new Error('An enum shape is encoded by its owner');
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
    path: readonly string[],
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
        encodeValue(out, field.shape, field.variable, [...path, field.key]);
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
    if (shape.kind === 'record') return encodeRecord(out, shape.fields, value, [], typeName);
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
    ${indent(encodeValue(out, shape, inner, []), 4)}
}`;
}
