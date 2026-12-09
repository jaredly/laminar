// External JavaScript artifacts generated from a checked schema
// (docs/plans/derive-schema-plan.md, stage 4).
//
// A TypeScript annotation never validates a value. The declaration and the runtime validator
// below come from the same checked shape as the generated Laminar codec, so a browser form or
// POJO decoder admits the same values and reports the same stable codes and paths. The
// validator produces the canonical external encoding; the compiled schema operation then
// constructs the nominal value through its checked decoder.
import {
    declarationIdentity,
    decodeDeclarationIdentity,
    definitionIdentity,
    unitIdentity,
} from './frontend/identity.ts';
import type { ModuleInterface } from './module-check.ts';
import {
    collectSchemaShapes,
    schemaTransportVersion,
    type CheckedSchema,
    type CheckedSchemaShape,
} from './schema-shapes.ts';

/** A generated external artifact. `runtime` is plain JavaScript with no module syntax. */
export type SchemaArtifact = {
    /** The public external shape's name, such as `SettingsInput`. */
    typeName: string;
    /** The TypeScript declaration of that shape, exported. */
    declaration: string;
    /** The validator and canonical transport functions, as plain JavaScript, without exports. */
    runtime: string;
    decode: string;
    encode: string;
    /** Validate an external value, then produce its canonical binary `Input` encoding. */
    encodeInput: string;
    /**
     * The checked shape as plain JSON data (nominal references inlined), for a host that builds
     * a form or parser from the descriptor without reading the generated functions.
     */
    descriptor: unknown;
    /** The binary transport version this artifact's encoder speaks. */
    transportVersion: number;
    /** Declaration and exported runtime, ready to write as a `.ts` module. */
    module: string;
    /** The same runtime as a plain ES module, ready to write as a `.js` module. */
    jsModule: string;
};

const identifier = (name: string): string => name.replace(/[^A-Za-z0-9_$]/gu, '_');

/** What resolving an application-supplied type needs from a checked program. */
export type ApplicationSchemaSource = {
    interfaces: ReadonlyMap<unknown, ModuleInterface>;
    rootBindings: { readonly types: ReadonlyMap<string, string> };
    graph: {
        readonly root: {
            readonly source?: { readonly id: string };
            readonly imports: readonly {
                readonly item: { readonly alias?: { readonly text: string } };
                readonly target: {
                    readonly source: { readonly id: string };
                    readonly typeName?: string;
                };
            }[];
        };
        /** The checked module units, for finding a declaration that requested `derive schema`. */
        readonly units?: ReadonlyMap<string, { readonly items: readonly unknown[] }>;
    };
    /** Deferred diagnostics, for carrying a failed derivation's code and path. */
    diagnostics?: readonly {
        readonly code: string;
        readonly message: string;
        readonly primary?: { readonly sourceId?: string };
    }[];
};

/**
 * Why a written requirement could not be resolved. `missing-type` is an absent name;
 * `missing-schema` is an owner that never requested a schema; `schema-invalid` is an owner that
 * requested one but whose shape was refused (the deferred schema diagnostic is in `detail`).
 */
export type SchemaResolutionFailure = 'missing-type' | 'missing-schema' | 'schema-invalid';

export type ResolvedApplicationSchema =
    | { ok: true; identity: string; member: string; artifact: SchemaArtifact }
    | {
          ok: false;
          reason: SchemaResolutionFailure;
          message: string;
          detail?: { code: string; message: string };
      };

/** One requirement the platform asks a schema for, with its contract location. */
export type SchemaRequirementInput = {
    readonly name: string;
    /** Offset of the requirement in the contract source. */
    readonly loc?: number;
};

export type ResolvedRequiredSchema = {
    readonly requirement: SchemaRequirementInput;
    readonly resolution: ResolvedApplicationSchema;
};

/** Resolve several schema requirements in order, keeping each requirement's source location. */
export function resolveRequiredSchemas(
    analysis: ApplicationSchemaSource,
    requirements: readonly SchemaRequirementInput[],
    options: { typeName?: (written: string) => string; ints?: 'default' | 'exact' } = {},
): readonly ResolvedRequiredSchema[] {
    return requirements.map((requirement) => {
        const typeName = options.typeName?.(requirement.name);
        return {
            requirement,
            resolution: resolveApplicationSchema(analysis, requirement.name, {
                ...(typeName !== undefined ? { typeName } : {}),
                ...(options.ints !== undefined ? { ints: options.ints } : {}),
            }),
        };
    });
}

/**
 * Resolve a written requirement name — such as `Config` after `import ./Settings as Config` —
 * to the application type's canonical identity, and check that its owner authorized a schema.
 * The alias preserves the imported type's identity; it never manufactures a second type.
 */
export function resolveApplicationSchema(
    analysis: ApplicationSchemaSource,
    written: string,
    options: { typeName?: string; ints?: 'default' | 'exact' } = {},
): ResolvedApplicationSchema {
    let identity = analysis.rootBindings.types.get(written);
    if (identity === undefined)
        for (const edge of analysis.graph.root.imports) {
            const alias = edge.item.alias?.text;
            const name = alias ?? edge.target.typeName;
            if (name === written && edge.target.typeName !== undefined) {
                identity = declarationIdentity(edge.target.source.id, [edge.target.typeName]);
                break;
            }
        }
    if (identity === undefined)
        return {
            ok: false,
            reason: 'missing-type',
            message: `No type \`${written}\` is declared in or imported by the application root`,
        };
    const shapes = new Map(collectSchemaShapes(analysis.interfaces.values()));
    let member: string | undefined;
    for (const iface of analysis.interfaces.values()) {
        member = iface.schemaMembers.get(identity);
        if (member !== undefined) break;
    }
    // A program root's own schema is published as a shape but has no export path, so its
    // `schema` member identity is synthesized from the declaration.
    if (member === undefined && shapes.has(identity)) {
        const decoded = decodeDeclarationIdentity(identity)!;
        member = definitionIdentity(
            unitIdentity(decoded.sourceId),
            declarationIdentity(decoded.sourceId, [...decoded.path, 'schema']),
        );
    }
    if (member === undefined) {
        // An owner that wrote `derive schema` but published no capability was refused; keep the
        // schema plan's diagnostic code and path instead of reporting a missing request.
        if (requestedSchema(analysis, identity)) {
            const diagnostic = deferredSchemaDiagnostic(analysis, identity);
            return {
                ok: false,
                reason: 'schema-invalid',
                message: `The owner of \`${written}\` requested a schema that could not be derived`,
                ...(diagnostic
                    ? { detail: { code: diagnostic.code, message: diagnostic.message } }
                    : {}),
            };
        }
        return {
            ok: false,
            reason: 'missing-schema',
            message: `The owner of \`${written}\` has not published a schema capability`,
        };
    }
    let artifact: SchemaArtifact;
    try {
        artifact = generateSchemaArtifactFromShapes(shapes, identity, {
            typeName: options.typeName ?? `${identifier(written)}Input`,
            ...(options.ints !== undefined ? { ints: options.ints } : {}),
        });
    } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return {
            ok: false,
            reason: 'schema-invalid',
            message: `The schema of \`${written}\` could not be generated`,
            detail: {
                code: /refers to itself/.test(detail) ? 'schema-cycle' : 'schema-unsupported',
                message: detail,
            },
        };
    }
    return { ok: true, identity, member, artifact };
}

type GraphItem = {
    readonly type: string;
    readonly name?: { readonly text: string };
    readonly items?: readonly {
        readonly type: string;
        readonly name?: { readonly text: string };
    }[];
};

/** Did the owning module request `derive schema` in the type's `impl`? */
function requestedSchema(analysis: ApplicationSchemaSource, identity: string): boolean {
    const decoded = decodeDeclarationIdentity(identity);
    if (!decoded) return false;
    const unit = analysis.graph.units?.get(decoded.sourceId);
    if (!unit) return false;
    const name = decoded.path[decoded.path.length - 1];
    return (unit.items as readonly GraphItem[]).some(
        (item) =>
            item.type === 'impl' &&
            item.name?.text === name &&
            (item.items ?? []).some(
                (inner) => inner.type === 'derive' && inner.name?.text === 'schema',
            ),
    );
}

function deferredSchemaDiagnostic(
    analysis: ApplicationSchemaSource,
    identity: string,
): { code: string; message: string } | undefined {
    const decoded = decodeDeclarationIdentity(identity);
    const diagnostic = analysis.diagnostics?.find(
        (one) => one.code.startsWith('schema-') && one.primary?.sourceId === decoded?.sourceId,
    );
    return diagnostic && { code: diagnostic.code, message: diagnostic.message };
}

export function generateSchemaArtifact(
    interfaces: Iterable<ModuleInterface>,
    identity: string,
    options: { typeName?: string; ints?: 'default' | 'exact' } = {},
): SchemaArtifact {
    return generateSchemaArtifactFromShapes(collectSchemaShapes(interfaces), identity, options);
}

/** The same artifact from already-canonical shapes, including a program root's own schemas. */
export function generateSchemaArtifactFromShapes(
    shapes: ReadonlyMap<string, CheckedSchema>,
    identity: string,
    options: { typeName?: string; ints?: 'default' | 'exact' } = {},
): SchemaArtifact {
    const root = shapes.get(identity);
    if (!root) throw Error(`No checked schema is published for ${identity}`);

    const inline = (shape: CheckedSchemaShape, seen: readonly string[]): CheckedSchemaShape => {
        switch (shape.kind) {
            case 'scalar':
            case 'enum':
                return shape;
            case 'option':
                return { kind: 'option', inner: inline(shape.inner, seen) };
            case 'list':
            case 'union':
                // The external JavaScript codec for these arrives in stage 4 of
                // docs/plans/platform-unions-01-derive-schema-lists-and-unions.md.
                throw Error(
                    `The external JavaScript artifact does not support ${shape.kind} schemas yet`,
                );
            case 'record':
                return {
                    kind: 'record',
                    fields: shape.fields.map((field) => ({
                        key: field.key,
                        ...(field.description !== undefined
                            ? { description: field.description }
                            : {}),
                        ...(field.default !== undefined ? { default: field.default } : {}),
                        shape: inline(field.shape, seen),
                    })),
                };
            case 'nominal': {
                if (seen.includes(shape.identity))
                    throw Error(`The schema of ${shape.identity} refers to itself`);
                const target = shapes.get(shape.identity);
                if (!target) throw Error(`No checked schema is published for ${shape.identity}`);
                return inline(target.shape, [...seen, shape.identity]);
            }
        }
    };
    const shape = inline(root.shape, [identity]);
    const typeName = options.typeName ?? `${identifier(root.name)}Input`;
    const decode = `decode${typeName}`;
    const encode = `encode${typeName}`;
    const encodeInput = 'encodeInput';
    const declaration = `export type ${typeName} = ${typeText(shape)};`;
    const runtime = runtimeSource(
        typeName,
        decode,
        encode,
        encodeInput,
        shape,
        options.ints ?? 'default',
    );
    const exported = `export const descriptor = __shape;\nexport { ${decode}, ${encode}, ${encodeInput} };`;
    return {
        typeName,
        declaration,
        runtime,
        decode,
        encode,
        encodeInput,
        descriptor: shape,
        transportVersion: schemaTransportVersion,
        // The runtime is plain generated JavaScript; `@ts-nocheck` keeps a strict TypeScript
        // host build from demanding annotations for it while its exported declaration stays
        // importable.
        module: ['// @ts-nocheck', declaration, '', runtime, exported, ''].join('\n'),
        jsModule: [
            `// Generated canonical binary transport for ${typeName} (version ${schemaTransportVersion}).`,
            runtime,
            exported,
            '',
        ].join('\n'),
    };
}

/** The public external shape of one checked schema node, as TypeScript. */
function typeText(shape: CheckedSchemaShape): string {
    switch (shape.kind) {
        case 'scalar':
            return shape.name === 'Bool'
                ? 'boolean'
                : shape.name === 'String'
                  ? 'string'
                  : // U8/U32 are numbers; Int/U64 keep canonical decimal text.
                    shape.name === 'U8' || shape.name === 'U32' || shape.name === 'Float'
                    ? 'number'
                    : 'string';
        case 'enum':
            return shape.cases.map((one) => JSON.stringify(one.name)).join(' | ') || 'never';
        case 'option':
            return `{ readonly tag: "None" } | { readonly tag: "Some"; readonly value: ${typeText(
                shape.inner,
            )} }`;
        case 'record':
            return shape.fields.length
                ? `{ ${shape.fields
                      .map((field) => `${JSON.stringify(field.key)}: ${typeText(field.shape)}`)
                      .join('; ')} }`
                : '{}';
        case 'list':
        case 'union':
            throw Error(`${shape.kind} shapes are not supported by the external artifact yet`);
        case 'nominal':
            throw Error('nominal shapes are inlined before generation');
    }
}

function runtimeSource(
    typeName: string,
    decode: string,
    encode: string,
    encodeInput: string,
    shape: unknown,
    ints: 'default' | 'exact',
): string {
    // The admitted Int domain follows the program's integer representation, so the external
    // validator and the checked Laminar decoder accept exactly the same text.
    const intLow = ints === 'exact' ? '-9223372036854775808n' : '-9007199254740991n';
    const intHigh = ints === 'exact' ? '9223372036854775807n' : '9007199254740991n';
    // Signed zero survives JSON only as a marker, and a default keeps the sign it was written with.
    const shapeJson = JSON.stringify(shape, (_key, value) =>
        typeof value === 'number' && Object.is(value, -0) ? '-0' : value,
    );
    return `// Generated from the checked schema of ${typeName.slice(0, -'Input'.length) || typeName}.
const __shape = ${shapeJson};

const __hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const __error = (path, code, expected) => ({ path: path, code: code, expected: expected });

// A record is an ordinary or null-prototype object, never an array or class instance.
const __isRecord = (value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    return Object.getOwnPropertySymbols(value).length === 0;
};

const __data = (object, key) => {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (descriptor === undefined) return { missing: true };
    if (!("value" in descriptor)) return { accessor: true };
    return { value: descriptor.value };
};

const __put = (object, key, value) => {
    // Define rather than assign so a key such as __proto__ stays ordinary data.
    Object.defineProperty(object, key, {
        value: value,
        enumerable: true,
        configurable: true,
        writable: true,
    });
};

const __canonicalInteger = (text, unsigned) => {
    if (typeof text !== "string") return "type";
    if (unsigned ? !/^(?:0|[1-9][0-9]*)$/.test(text) : !/^(?:0|-?[1-9][0-9]*)$/.test(text))
        return "canonical-integer";
    return "ok";
};

const __integerRange = (text, low, high) => {
    const value = BigInt(text);
    return value >= low && value <= high;
};

const __expected = (shape) => {
    switch (shape.kind) {
        case "scalar": return shape.name;
        case "record": return "record";
        case "enum": return "enum";
        case "option": return "option";
        case "nominal": return shape.name;
    }
};

// A canonical default as the external input value its own decoder admits.
const __defaultValue = (value) => {
    switch (value.kind) {
        case "bool":
        case "string":
            return value.value;
        case "float":
            return value.value === "-0" ? -0 : value.value;
        case "int":
            return value.scalar === "U8" || value.scalar === "U32"
                ? Number(value.text)
                : value.text;
        case "enum":
            return value.name;
        case "option":
            return value.value === null
                ? { tag: "None" }
                : { tag: "Some", value: __defaultValue(value.value) };
        case "record": {
            const output = {};
            for (const field of value.fields) __put(output, field.key, __defaultValue(field.value));
            return output;
        }
    }
};

const __decode = (value, shape, path, stack) => {
    switch (shape.kind) {
        case "scalar": {
            switch (shape.name) {
                case "Bool":
                    return typeof value === "boolean"
                        ? { ok: true, value: value }
                        : { ok: false, errors: [__error(path, "type", "Bool")] };
                case "String":
                    return typeof value === "string"
                        ? { ok: true, value: value }
                        : { ok: false, errors: [__error(path, "type", "String")] };
                case "Float":
                    if (typeof value !== "number")
                        return { ok: false, errors: [__error(path, "type", "Float")] };
                    if (!Number.isFinite(value))
                        return { ok: false, errors: [__error(path, "non-finite", "a finite value")] };
                    return { ok: true, value: value };
                case "U8":
                case "U32": {
                    if (typeof value !== "number" || !Number.isInteger(value))
                        return { ok: false, errors: [__error(path, "type", shape.name)] };
                    if (!Number.isFinite(value))
                        return { ok: false, errors: [__error(path, "non-finite", "a finite value")] };
                    const high = shape.name === "U8" ? 255 : 4294967295;
                    if (value < 0 || value > high)
                        return { ok: false, errors: [__error(path, "integer-range", "value out of range")] };
                    return { ok: true, value: value === 0 ? 0 : value };
                }
                case "Int": {
                    const kind = __canonicalInteger(value, false);
                    if (kind === "type")
                        return { ok: false, errors: [__error(path, "type", "Int")] };
                    if (kind === "canonical-integer")
                        return { ok: false, errors: [__error(path, "canonical-integer", "canonical base-10 text")] };
                    if (!__integerRange(value, ${intLow}, ${intHigh}))
                        return { ok: false, errors: [__error(path, "integer-range", "value out of range")] };
                    return { ok: true, value: value };
                }
                case "U64": {
                    const kind = __canonicalInteger(value, true);
                    if (kind === "type")
                        return { ok: false, errors: [__error(path, "type", "U64")] };
                    if (kind === "canonical-integer")
                        return { ok: false, errors: [__error(path, "canonical-integer", "canonical base-10 text")] };
                    if (!__integerRange(value, 0n, 18446744073709551615n))
                        return { ok: false, errors: [__error(path, "integer-range", "value out of range")] };
                    return { ok: true, value: value };
                }
            }
            break;
        }
        case "enum": {
            if (typeof value !== "string")
                return { ok: false, errors: [__error(path, "type", "enum")] };
            if (!shape.cases.some((one) => one.name === value))
                return {
                    ok: false,
                    errors: [
                        __error(path, "enum-case", shape.cases.map((one) => one.name).join("|")),
                    ],
                };
            return { ok: true, value: value };
        }
        case "option":
            return __decodeOption(value, shape, path, stack);
        case "record":
            return __decodeRecord(value, shape, path, stack);
        case "nominal":
            break;
    }
    return { ok: false, errors: [__error(path, "shape", __expected(shape))] };
};

const __enter = (value, path, stack, expected) => {
    if (!__isRecord(value))
        return { failure: { ok: false, errors: [__error(path, "shape", expected)] } };
    if (stack.indexOf(value) >= 0)
        return { failure: { ok: false, errors: [__error(path, "shape", "a non-cyclic value")] } };
    return { stack: stack.concat([value]) };
};

const __decodeOption = (value, shape, path, stack) => {
    const entered = __enter(value, path, stack, "option");
    if (entered.failure) return entered.failure;
    const inner = entered.stack;
    const tag = __data(value, "tag");
    if (tag.missing || tag.accessor || (tag.value !== "None" && tag.value !== "Some"))
        return { ok: false, errors: [__error(path, "option-tag", "None or Some")] };
    const names = Object.getOwnPropertyNames(value).filter((name) => name !== "tag");
    if (tag.value === "None") {
        const errors = names
            .sort()
            .map((name) => __error(path.concat([name]), "unknown", "no such field"));
        return errors.length
            ? { ok: false, errors: errors }
            : { ok: true, value: { tag: "None" } };
    }
    const unknown = names
        .filter((name) => name !== "value")
        .sort()
        .map((name) => __error(path.concat([name]), "unknown", "no such field"));
    const field = __data(value, "value");
    if (field.missing)
        return {
            ok: false,
            errors: unknown.concat([__error(path, "missing", __expected(shape.inner))]),
        };
    if (field.accessor)
        return {
            ok: false,
            errors: unknown.concat([__error(path, "shape", "a data property")]),
        };
    const decoded = __decode(field.value, shape.inner, path, inner);
    if (!decoded.ok) return { ok: false, errors: unknown.concat(decoded.errors) };
    return unknown.length
        ? { ok: false, errors: unknown }
        : { ok: true, value: { tag: "Some", value: decoded.value } };
};

const __decodeRecord = (value, shape, path, stack) => {
    const entered = __enter(value, path, stack, "record");
    if (entered.failure) return entered.failure;
    const inner = entered.stack;
    const known = shape.fields.map((field) => field.key);
    const fieldErrors = [];
    const output = {};
    for (const field of shape.fields) {
        const at = path.concat([field.key]);
        const found = __data(value, field.key);
        if (found.missing) {
            if (field.default !== undefined) {
                const decoded = __decode(__defaultValue(field.default), field.shape, at, inner);
                if (decoded.ok) __put(output, field.key, decoded.value);
                else fieldErrors.push(...decoded.errors);
            } else if (field.shape.kind === "option") __put(output, field.key, { tag: "None" });
            else fieldErrors.push(__error(at, "missing", __expected(field.shape)));
            continue;
        }
        if (found.accessor) {
            fieldErrors.push(__error(at, "shape", "a data property"));
            continue;
        }
        const decoded = __decode(found.value, field.shape, at, inner);
        if (decoded.ok) __put(output, field.key, decoded.value);
        else fieldErrors.push(...decoded.errors);
    }
    const unknown = Object.getOwnPropertyNames(value)
        .filter((name) => !known.includes(name))
        .sort()
        .map((name) => __error(path.concat([name]), "unknown", "no such field"));
    const errors = fieldErrors.concat(unknown);
    return errors.length ? { ok: false, errors: errors } : { ok: true, value: output };
};

const __run = (value) => {
    try {
        return __decode(value, __shape, [], []);
    } catch (_) {
        // Reflective failures and hostile prototypes surface as one shape failure.
        return { ok: false, errors: [__error([], "shape", __expected(__shape))] };
    }
};

function ${decode}(value) {
    return __run(value);
}

// The canonical external encoding has the same admitted domain as its input, so encoding
// validates and normalizes exactly as decoding does.
function ${encode}(value) {
    return __run(value);
}

// ---- Canonical binary transport (version ${schemaTransportVersion}) ----
//
// The encoder validates first, so it admits exactly the same values and reports the same
// stable codes and paths as the validator. It then writes the canonical Input bytes read by
// the Laminar \`Schema.decodeBytes\`: little-endian u32 lengths/counts, UTF-8 text, IEEE-754
// binary64 floats. Record keys follow declaration order, and options carry explicit tags.
const __TRANSPORT_LIMIT = 1048576;
const __TRANSPORT_DEPTH = 64;

const __pushU32 = (out, value) => {
    out.push(value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255);
};

const __pushText = (out, text) => {
    const bytes = new TextEncoder().encode(text);
    __pushU32(out, bytes.length);
    for (let index = 0; index < bytes.length; index++) out.push(bytes[index]);
};

const __pushFloat = (out, value) => {
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, value, true);
    for (let index = 0; index < 8; index++) out.push(view.getUint8(index));
};

const __encodeValue = (out, value, shape, depth) => {
    if (depth > __TRANSPORT_DEPTH)
        throw { transport: "transport-depth", expected: "nested at most 64 deep" };
    switch (shape.kind) {
        case "scalar":
            switch (shape.name) {
                case "Bool":
                    out.push(1, value ? 1 : 0);
                    return;
                case "String":
                    out.push(2);
                    __pushText(out, value);
                    return;
                case "U8":
                case "U32":
                    out.push(3);
                    __pushText(out, String(value));
                    return;
                case "Int":
                case "U64":
                    out.push(3);
                    __pushText(out, value);
                    return;
                case "Float":
                    out.push(4);
                    __pushFloat(out, value);
                    return;
            }
            return;
        case "enum":
            out.push(6);
            __pushText(out, value);
            return;
        case "option":
            if (value.tag === "None") {
                out.push(7);
                return;
            }
            out.push(8);
            __encodeValue(out, value.value, shape.inner, depth + 1);
            return;
        case "record":
            out.push(5);
            __pushU32(out, shape.fields.length);
            for (const field of shape.fields) {
                __pushText(out, field.key);
                __encodeValue(out, value[field.key], field.shape, depth + 1);
            }
            return;
        case "nominal":
            throw { transport: "transport-malformed", expected: "an inlined shape" };
    }
};

function ${encodeInput}(value) {
    const checked = __decode(value, __shape, [], []);
    if (!checked.ok) return checked;
    try {
        const out = [];
        __encodeValue(out, checked.value, __shape, 0);
        if (out.length > __TRANSPORT_LIMIT)
            return {
                ok: false,
                errors: [__error([], "transport-too-large", "at most 1048576 bytes")],
            };
        return { ok: true, bytes: Uint8Array.from(out) };
    } catch (error) {
        if (error && typeof error === "object" && "transport" in error)
            return { ok: false, errors: [__error([], error.transport, error.expected)] };
        return { ok: false, errors: [__error([], "transport-malformed", "a canonical value")] };
    }
}
`;
}
