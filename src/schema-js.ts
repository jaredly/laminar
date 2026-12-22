// External JavaScript artifacts generated from a checked schema
// (docs/done/derive-schema-plan.md, stage 4).
//
// A TypeScript annotation never validates a value. The declaration, descriptor and the runtime
// interpreter below come from the same checked shape as the generated Laminar codec (through the
// target-neutral `SchemaPlan`), so a browser form or POJO decoder admits the same values and
// reports the same stable codes and paths. The validator produces the canonical external
// encoding; the compiled schema operation then constructs the nominal value through its checked
// decoder.
import {
    declarationIdentity,
    decodeDeclarationIdentity,
    definitionIdentity,
    unitIdentity,
} from './frontend/identity.ts';
import type { ModuleInterface } from './module-check.ts';
import {
    collectSchemaShapes,
    expandSchemaSpec,
    visitSchemaSpec,
    type CheckedSchema,
    type ExpandedSchemaSpec,
    type SchemaDefault,
} from './schema/spec.ts';
import {
    planSchema,
    schemaConventions,
    schemaErrorCodes,
    schemaExpectedText,
    schemaFloatRules,
    schemaLimits,
    schemaTransportVersion,
    type PlanNode,
    type PortableSchemaDefault,
    type SchemaErrorSpec,
    type SchemaPlan,
} from './schema/plan.ts';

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
                code: 'schema-unsupported',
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

    // A recursive type is a finite tree with back-edges: the shared expansion inlines the first
    // nominal on a path, keeps a repeated one as a reference and labels the expansion a
    // back-edge points at with the identities it stands for.
    const shape = expandSchemaSpec(identity, shapes);
    const plan = planSchema(identity, shapes, { ints: options.ints ?? 'default' });
    // The planner's expanded view is the one source of the descriptor and the runtime plan table.
    const descriptorShape = planDescriptor(plan.root);
    const typeName = options.typeName ?? `${identifier(root.name)}Input`;
    const decode = `decode${typeName}`;
    const encode = `encode${typeName}`;
    const encodeInput = 'encodeInput';
    const declaration = declarationText(typeName, shape, shapes);
    const runtime = runtimeSource(typeName, decode, encode, encodeInput, plan, descriptorShape);
    const exported = `export const descriptor = __shape;\nexport { ${decode}, ${encode}, ${encodeInput} };`;
    return {
        typeName,
        declaration,
        runtime,
        decode,
        encode,
        encodeInput,
        descriptor: descriptorShape,
        transportVersion: plan.transportVersion,
        // The runtime is plain generated JavaScript; `@ts-nocheck` keeps a strict TypeScript
        // host build from demanding annotations for it while its exported declaration stays
        // importable.
        module: ['// @ts-nocheck', declaration, '', runtime, exported, ''].join('\n'),
        jsModule: [
            `// Generated canonical binary transport for ${typeName} (version ${plan.transportVersion}).`,
            runtime,
            exported,
            '',
        ].join('\n'),
    };
}

/**
 * The exported declaration of the artifact. A type with a cycle needs a named alias for each
 * node a back-edge names (the root's is `typeName`), so the text can say it again.
 */
function declarationText(
    typeName: string,
    root: ExpandedSchemaSpec,
    shapes: ReadonlyMap<string, CheckedSchema>,
): string {
    const aliases = new Map<string, string>();
    const definitions: { name: string; node: ExpandedSchemaSpec }[] = [];
    const used = new Set<string>([typeName]);
    const collect = (shape: ExpandedSchemaSpec): void => {
        if (shape.rec?.length) {
            const known = shape.rec.find((one) => aliases.has(one));
            if (known !== undefined) {
                // Another copy of a type already named: it is spelled by that name.
                for (const one of shape.rec)
                    if (!aliases.has(one)) aliases.set(one, aliases.get(known)!);
            } else {
                const base = identifier(shapes.get(shape.rec[0]!)?.name ?? 'Node');
                let name = shape === root ? typeName : `${typeName}_${base}`;
                for (let n = 2; shape !== root && used.has(name); n++)
                    name = `${typeName}_${base}${n}`;
                used.add(name);
                for (const one of shape.rec) aliases.set(one, name);
                definitions.push({ name, node: shape });
            }
        }
        visitSchemaSpec<void>(shape, {
            scalar: () => undefined,
            enum: () => undefined,
            option: (node) => collect(node.inner),
            list: (node) => collect(node.item),
            union: (node) => node.cases.forEach((one) => one.payload.forEach(collect)),
            record: (node) => node.fields.forEach((field) => collect(field.shape)),
            nominal: () => undefined,
        });
    };
    collect(root);
    const lines: string[] = [];
    if (!definitions.some((one) => one.node === root))
        lines.push(`export type ${typeName} = ${typeText(root, aliases)};`);
    for (const { name, node } of definitions)
        lines.push(`export type ${name} = ${typeText(node, aliases, true)};`);
    return lines.join('\n');
}

/** The public external shape of one checked schema node, as TypeScript. */
function typeText(
    shape: ExpandedSchemaSpec,
    aliases: ReadonlyMap<string, string>,
    definition = false,
): string {
    // A node that a back-edge names is spelled by its alias everywhere but its own definition.
    if (!definition && shape.rec?.length) return aliases.get(shape.rec[0]!)!;
    const text = (one: ExpandedSchemaSpec) => typeText(one, aliases);
    return visitSchemaSpec<string>(shape, {
        scalar: (node) =>
            node.name === 'Bool'
                ? 'boolean'
                : node.name === 'String'
                  ? 'string'
                  : // U8/U32 are numbers; Int/U64 keep canonical decimal text.
                    node.name === 'U8' || node.name === 'U32' || node.name === 'Float'
                    ? 'number'
                    : 'string',
        enum: (node) => node.cases.map((one) => JSON.stringify(one.name)).join(' | ') || 'never',
        option: (node) =>
            `{ readonly tag: "None" } | { readonly tag: "Some"; readonly value: ${text(
                node.inner,
            )} }`,
        record: (node) =>
            node.fields.length
                ? `{ ${node.fields
                      .map((field) => `${JSON.stringify(field.key)}: ${text(field.shape)}`)
                      .join('; ')} }`
                : '{}',
        list: (node) => {
            // A union type (and a nested array type) needs parentheses as an array element.
            const wrap =
                node.item.kind === 'option' ||
                node.item.kind === 'union' ||
                node.item.kind === 'list' ||
                (node.item.kind === 'enum' && node.item.cases.length > 1);
            const item = text(node.item);
            return `readonly ${wrap ? `(${item})` : item}[]`;
        },
        // `items` is absent for a nullary case, and positional otherwise.
        union: (node) =>
            node.cases
                .map((one) =>
                    one.payload.length
                        ? `{ readonly tag: ${JSON.stringify(one.name)}; readonly items: readonly [${one.payload
                              .map(text)
                              .join(', ')}] }`
                        : `{ readonly tag: ${JSON.stringify(one.name)} }`,
                )
                .join(' | ') || 'never',
        nominal: (node) => {
            const alias = aliases.get(node.identity);
            if (alias === undefined) throw Error(`The schema of ${node.name} is not defined here`);
            return alias;
        },
    });
}

/**
 * The published descriptor of one plan node. The plan has already expanded nominals with the
 * shared recursion rule; this view drops the rule metadata and keeps only the descriptor fields
 * (defaults back to their signed-zero-preserving form), so it matches `expandSchemaSpec`.
 */
function planDescriptor(node: PlanNode): ExpandedSchemaSpec {
    let descriptor: ExpandedSchemaSpec;
    switch (node.kind) {
        case 'scalar':
            descriptor = { kind: 'scalar', name: node.name };
            break;
        case 'enum':
            descriptor = {
                kind: 'enum',
                cases: node.cases.map((one) => ({
                    name: one.name,
                    ...(one.description !== undefined ? { description: one.description } : {}),
                })),
            };
            break;
        case 'option':
            descriptor = { kind: 'option', inner: planDescriptor(node.inner) };
            break;
        case 'list':
            descriptor = { kind: 'list', item: planDescriptor(node.item) };
            break;
        case 'record':
            descriptor = {
                kind: 'record',
                fields: node.fields.map((field) => ({
                    key: field.key,
                    ...(field.description !== undefined ? { description: field.description } : {}),
                    ...(field.default !== undefined
                        ? { default: defaultFromPortable(field.default) }
                        : {}),
                    shape: planDescriptor(field.shape),
                })),
            };
            break;
        case 'union':
            descriptor = {
                kind: 'union',
                cases: node.cases.map((one) => ({
                    name: one.name,
                    ...(one.description !== undefined ? { description: one.description } : {}),
                    payload: one.payload.map(planDescriptor),
                })),
            };
            break;
        case 'nominal':
            descriptor = { kind: 'nominal', identity: node.identity, name: node.name };
            break;
    }
    return node.rec ? { ...descriptor, rec: [...node.rec] } : descriptor;
}

function defaultFromPortable(value: PortableSchemaDefault): SchemaDefault {
    switch (value.kind) {
        case 'bool':
            return { kind: 'bool', value: value.value };
        case 'string':
            return { kind: 'string', value: value.value };
        case 'int':
            return { kind: 'int', text: value.text, scalar: value.scalar };
        case 'float':
            return {
                kind: 'float',
                value: value.value === schemaFloatRules.signedZeroMarker ? -0 : value.value,
            };
        case 'option':
            return {
                kind: 'option',
                value: value.value === null ? null : defaultFromPortable(value.value),
            };
        case 'record':
            return {
                kind: 'record',
                fields: value.fields.map((field) => ({
                    key: field.key,
                    value: defaultFromPortable(field.value),
                })),
            };
        case 'enum':
            return { kind: 'enum', name: value.name };
    }
}

type ErrorSpecTable = readonly [string, string];
const errorSpecTable = (spec: SchemaErrorSpec): ErrorSpecTable => [spec.code, spec.expected];

/**
 * The compact rule/operation table the generated interpreter runs on: each plan operation and
 * its precomputed error code/expected text, with descriptions and other descriptor-only data
 * left out (they live in `__shape`). Encoding operations keep the planner's tags and modes.
 */
function runtimePlanNode(node: PlanNode): unknown {
    const table: Record<string, unknown> = { k: node.kind, e: node.expected };
    if (node.rec) table.r = node.rec;
    switch (node.kind) {
        case 'scalar': {
            const validation = node.validation;
            table.op = validation.op;
            table.tag = node.encoding.transportTag;
            if (validation.op === 'bool' || validation.op === 'string') {
                table.err = { t: errorSpecTable(validation.typeError) };
            } else if (validation.op === 'float') {
                table.err = {
                    t: errorSpecTable(validation.typeError),
                    f: errorSpecTable(validation.finiteError),
                };
            } else {
                table.num = validation.externalType === 'number';
                table.text = node.encoding.integerText;
                table.pattern = validation.canonical.pattern;
                table.min = validation.bounds.min;
                table.max = validation.bounds.max;
                table.err = {
                    t: errorSpecTable(validation.errors.type),
                    c: errorSpecTable(validation.errors.canonical),
                    r: errorSpecTable(validation.errors.range),
                };
            }
            return table;
        }
        case 'enum':
            table.cases = node.cases.map((one) => one.name);
            table.tag = node.encoding.transportTag;
            table.err = {
                t: errorSpecTable(node.validation.typeError),
                c: errorSpecTable(node.validation.caseError),
            };
            return table;
        case 'option':
            table.inner = runtimePlanNode(node.inner);
            table.tags = [node.validation.tags.none, node.validation.tags.some];
            table.enc = [node.encoding.noneTag, node.encoding.someTag];
            table.err = {
                tag: errorSpecTable(node.validation.tagError),
                shape: errorSpecTable(node.validation.shapeError),
                accessor: errorSpecTable(node.validation.accessorError),
                unknown: errorSpecTable(node.validation.unknownKeyError),
                missing: errorSpecTable(node.validation.missingValueError),
                cyclic: errorSpecTable(node.validation.cyclicError),
            };
            return table;
        case 'record':
            table.fields = node.fields.map((field) => {
                const entry: Record<string, unknown> = {
                    key: field.key,
                    missing: field.missing,
                };
                if (field.default !== undefined) entry.default = field.default;
                if (field.missingError !== null)
                    entry.missingError = errorSpecTable(field.missingError);
                entry.shape = runtimePlanNode(field.shape);
                return entry;
            });
            table.tag = node.encoding.transportTag;
            table.err = {
                shape: errorSpecTable(node.validation.shapeError),
                unknown: errorSpecTable(node.validation.unknownKeyError),
                accessor: errorSpecTable(node.validation.accessorError),
                cyclic: errorSpecTable(node.validation.cyclicError),
            };
            return table;
        case 'list':
            table.item = runtimePlanNode(node.item);
            table.max = node.validation.maxLength;
            table.tag = node.encoding.transportTag;
            table.err = {
                shape: errorSpecTable(node.validation.shapeError),
                hole: errorSpecTable(node.validation.holeError),
                accessor: errorSpecTable(node.validation.accessorError),
                extra: errorSpecTable(node.validation.extraKeyError),
                cyclic: errorSpecTable(node.validation.cyclicError),
                sparse: errorSpecTable(node.validation.sparseError),
            };
            return table;
        case 'union':
            table.cases = node.cases.map((one) => ({
                name: one.name,
                payload: one.payload.map(runtimePlanNode),
                arity: one.arity,
                arityError: errorSpecTable(one.arityError),
                missing: one.payloadMissingErrors.map(errorSpecTable),
            }));
            table.tag = node.encoding.transportTag;
            table.err = {
                shape: errorSpecTable(node.validation.shapeError),
                tag: errorSpecTable(node.validation.tagError),
                accessor: errorSpecTable(node.validation.accessorError),
                extra: errorSpecTable(node.validation.extraKeyError),
                itemsShape: errorSpecTable(node.validation.itemsShapeError),
                itemsAccessor: errorSpecTable(node.validation.itemsAccessorError),
                cyclic: errorSpecTable(node.validation.cyclicError),
            };
            return table;
        case 'nominal':
            table.i = node.identity;
            return table;
    }
}

function runtimeSource(
    typeName: string,
    decode: string,
    encode: string,
    encodeInput: string,
    plan: SchemaPlan,
    descriptorShape: ExpandedSchemaSpec,
): string {
    // Signed zero survives JSON only as a marker, and a default keeps the sign it was written with.
    const shapeJson = JSON.stringify(descriptorShape, (_key, value) =>
        typeof value === 'number' && Object.is(value, -0)
            ? schemaFloatRules.signedZeroMarker
            : value,
    );
    const planJson = JSON.stringify(runtimePlanNode(plan.root));
    const rules = {
        shape: schemaErrorCodes.shape,
        listWithoutHoles: [schemaErrorCodes.shape, schemaExpectedText.listWithoutHoles],
        maxListLength: schemaLimits.maxListLength,
        maxTransportBytes: schemaLimits.maxTransportBytes,
        maxTransportDepth: schemaLimits.maxTransportDepth,
        depth: [schemaErrorCodes.transportDepth, schemaExpectedText.transport.depth],
        tooLarge: [schemaErrorCodes.transportTooLarge, schemaExpectedText.transport.bytes],
        malformed: [
            schemaErrorCodes.transportMalformed,
            schemaExpectedText.transport.canonicalValue,
        ],
        signedZero: schemaFloatRules.signedZeroMarker,
        defaultNumberScalars: schemaConventions.defaults.externalNumbers,
        optionTagKey: schemaConventions.option.externalTagKey,
        optionValueKey: schemaConventions.option.externalValueKey,
        optionNone: schemaConventions.option.tags.none,
        optionSome: schemaConventions.option.tags.some,
        unionTagKey: schemaConventions.union.tagKey,
        unionItemsKey: schemaConventions.union.itemsKey,
    };
    return `// Generated from the checked schema of ${typeName.slice(0, -'Input'.length) || typeName}.
const __shape = ${shapeJson};
const __plan = ${planJson};
const __RULES = ${JSON.stringify(rules)};

// Append without spreading, so a very long error list cannot overflow the call stack.
const __append = (target, items) => {
    for (let index = 0; index < items.length; index++) target.push(items[index]);
};
const __error = (path, code, expected) => ({ path: path, code: code, expected: expected });
const __fail = (path, spec) => ({ path: path, code: spec[0], expected: spec[1] });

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

// Precompute, once per generated module, the compiled rules and the labelled expansions that
// nominal back-edges refer to. The plan table itself is plain data built by the planner.
const __refs = new Map();
const __prepare = (node) => {
    if (Array.isArray(node.r))
        for (const identity of node.r) if (!__refs.has(identity)) __refs.set(identity, node);
    switch (node.k) {
        case "scalar":
            if (node.op === "integer") {
                node._re = new RegExp(node.pattern, "u");
                if (node.num) {
                    node._low = Number(node.min);
                    node._high = Number(node.max);
                } else {
                    node._low = BigInt(node.min);
                    node._high = BigInt(node.max);
                }
            }
            return;
        case "enum":
            node._cases = new Set(node.cases);
            return;
        case "option":
            __prepare(node.inner);
            return;
        case "list":
            __prepare(node.item);
            return;
        case "record":
            node._keys = new Set(node.fields.map((field) => field.key));
            for (const field of node.fields) __prepare(field.shape);
            return;
        case "union":
            node._byName = new Map(node.cases.map((one) => [one.name, one]));
            for (const one of node.cases) for (const item of one.payload) __prepare(item);
            return;
        case "nominal":
            return;
    }
};
__prepare(__plan);

const __integerRange = (text, low, high) => {
    const value = BigInt(text);
    return value >= low && value <= high;
};

// A canonical default as the external input value its own decoder admits.
const __defaultValue = (value) => {
    switch (value.kind) {
        case "bool":
        case "string":
            return value.value;
        case "float":
            return value.value === __RULES.signedZero ? -0 : value.value;
        case "int":
            return __RULES.defaultNumberScalars.includes(value.scalar)
                ? Number(value.text)
                : value.text;
        case "enum":
            return value.name;
        case "option":
            return value.value === null
                ? { [__RULES.optionTagKey]: __RULES.optionNone }
                : {
                      [__RULES.optionTagKey]: __RULES.optionSome,
                      [__RULES.optionValueKey]: __defaultValue(value.value),
                  };
        case "record": {
            const output = {};
            for (const field of value.fields) __put(output, field.key, __defaultValue(field.value));
            return output;
        }
    }
};

const __decode = (value, node, path, stack) => {
    switch (node.k) {
        case "scalar": {
            if (node.op === "bool")
                return typeof value === "boolean"
                    ? { ok: true, value: value }
                    : { ok: false, errors: [__fail(path, node.err.t)] };
            if (node.op === "string")
                return typeof value === "string"
                    ? { ok: true, value: value }
                    : { ok: false, errors: [__fail(path, node.err.t)] };
            if (node.op === "float") {
                if (typeof value !== "number")
                    return { ok: false, errors: [__fail(path, node.err.t)] };
                if (!Number.isFinite(value))
                    return { ok: false, errors: [__fail(path, node.err.f)] };
                return { ok: true, value: value };
            }
            if (node.num) {
                if (typeof value !== "number" || !Number.isInteger(value))
                    return { ok: false, errors: [__fail(path, node.err.t)] };
                if (value < node._low || value > node._high)
                    return { ok: false, errors: [__fail(path, node.err.r)] };
                return { ok: true, value: value === 0 ? 0 : value };
            }
            if (typeof value !== "string")
                return { ok: false, errors: [__fail(path, node.err.t)] };
            if (!node._re.test(value))
                return { ok: false, errors: [__fail(path, node.err.c)] };
            if (!__integerRange(value, node._low, node._high))
                return { ok: false, errors: [__fail(path, node.err.r)] };
            return { ok: true, value: value };
        }
        case "enum":
            if (typeof value !== "string")
                return { ok: false, errors: [__fail(path, node.err.t)] };
            if (!node._cases.has(value))
                return { ok: false, errors: [__fail(path, node.err.c)] };
            return { ok: true, value: value };
        case "option":
            return __decodeOption(value, node, path, stack);
        case "record":
            return __decodeRecord(value, node, path, stack);
        case "list":
            return __decodeList(value, node, path, stack);
        case "union":
            return __decodeUnion(value, node, path, stack);
        case "nominal":
            return __decode(value, __refs.get(node.i), path, stack);
    }
    return { ok: false, errors: [__error(path, __RULES.shape, node.e)] };
};

const __enter = (value, path, stack, node) => {
    if (!__isRecord(value))
        return { failure: { ok: false, errors: [__fail(path, node.err.shape)] } };
    if (stack.indexOf(value) >= 0)
        return { failure: { ok: false, errors: [__fail(path, node.err.cyclic)] } };
    return { stack: stack.concat([value]) };
};

const __decodeOption = (value, node, path, stack) => {
    const entered = __enter(value, path, stack, node);
    if (entered.failure) return entered.failure;
    const inner = entered.stack;
    const none = node.tags[0];
    const some = node.tags[1];
    const tag = __data(value, __RULES.optionTagKey);
    if (tag.missing || tag.accessor || (tag.value !== none && tag.value !== some))
        return { ok: false, errors: [__fail(path, node.err.tag)] };
    const names = Object.getOwnPropertyNames(value).filter(
        (name) => name !== __RULES.optionTagKey,
    );
    if (tag.value === none) {
        const errors = names
            .sort()
            .map((name) => __fail(path.concat([name]), node.err.unknown));
        return errors.length
            ? { ok: false, errors: errors }
            : { ok: true, value: { [__RULES.optionTagKey]: none } };
    }
    const unknown = names
        .filter((name) => name !== __RULES.optionValueKey)
        .sort()
        .map((name) => __fail(path.concat([name]), node.err.unknown));
    const field = __data(value, __RULES.optionValueKey);
    if (field.missing)
        return { ok: false, errors: unknown.concat([__fail(path, node.err.missing)]) };
    if (field.accessor)
        return { ok: false, errors: unknown.concat([__fail(path, node.err.accessor)]) };
    const decoded = __decode(field.value, node.inner, path, inner);
    if (!decoded.ok) return { ok: false, errors: unknown.concat(decoded.errors) };
    return unknown.length
        ? { ok: false, errors: unknown }
        : {
              ok: true,
              value: {
                  [__RULES.optionTagKey]: some,
                  [__RULES.optionValueKey]: decoded.value,
              },
          };
};

const __decodeRecord = (value, node, path, stack) => {
    const entered = __enter(value, path, stack, node);
    if (entered.failure) return entered.failure;
    const inner = entered.stack;
    const fieldErrors = [];
    const output = {};
    for (const field of node.fields) {
        const at = path.concat([field.key]);
        const found = __data(value, field.key);
        if (found.missing) {
            if (field.default !== undefined) {
                const decoded = __decode(__defaultValue(field.default), field.shape, at, inner);
                if (decoded.ok) __put(output, field.key, decoded.value);
                else __append(fieldErrors, decoded.errors);
            } else if (field.missing === "none") {
                __put(output, field.key, { [__RULES.optionTagKey]: __RULES.optionNone });
            } else {
                fieldErrors.push(__fail(at, field.missingError));
            }
            continue;
        }
        if (found.accessor) {
            fieldErrors.push(__fail(at, node.err.accessor));
            continue;
        }
        const decoded = __decode(found.value, field.shape, at, inner);
        if (decoded.ok) __put(output, field.key, decoded.value);
        else __append(fieldErrors, decoded.errors);
    }
    const unknown = Object.getOwnPropertyNames(value)
        .filter((name) => !node._keys.has(name))
        .sort()
        .map((name) => __fail(path.concat([name]), node.err.unknown));
    const errors = fieldErrors.concat(unknown);
    return errors.length ? { ok: false, errors: errors } : { ok: true, value: output };
};

// A list is an array whose entries are all own data properties: no holes, no accessors, no
// extra own keys. Entries come back in index order; at is where the array itself is reported.
const __entries = (value, at, node, shapeError, sparseError, maxLength) => {
    const length = value.length;
    const names = Object.getOwnPropertyNames(value);
    if (Object.getOwnPropertySymbols(value).length > 0)
        return { failure: [__fail(at, shapeError)] };
    const unknown = [];
    let indexes = 0;
    for (const name of names) {
        if (name === "length") continue;
        if (/^(?:0|[1-9][0-9]*)$/.test(name) && Number(name) < length) indexes++;
        else unknown.push(name);
    }
    if (indexes < length && length > maxLength)
        return { failure: [__fail(at, sparseError)] };
    const entries = new Array(length);
    for (let index = 0; index < length; index++) entries[index] = __data(value, String(index));
    return {
        entries: entries,
        unknown: unknown
            .sort()
            .map((name) => __fail(at.concat([name]), node.err.extra)),
    };
};

const __decodeList = (value, node, path, stack) => {
    if (!Array.isArray(value))
        return { ok: false, errors: [__fail(path, node.err.shape)] };
    if (stack.indexOf(value) >= 0)
        return { ok: false, errors: [__fail(path, node.err.cyclic)] };
    const inner = stack.concat([value]);
    const found = __entries(value, path, node, node.err.shape, node.err.sparse, node.max);
    if (found.failure) return { ok: false, errors: found.failure };
    const errors = [];
    const output = [];
    for (let index = 0; index < found.entries.length; index++) {
        const at = path.concat([String(index)]);
        const entry = found.entries[index];
        if (entry.missing) {
            errors.push(__fail(at, node.err.hole));
            continue;
        }
        if (entry.accessor) {
            errors.push(__fail(at, node.err.accessor));
            continue;
        }
        const decoded = __decode(entry.value, node.item, at, inner);
        if (decoded.ok) output.push(decoded.value);
        else __append(errors, decoded.errors);
    }
    __append(errors, found.unknown);
    return errors.length ? { ok: false, errors: errors } : { ok: true, value: output };
};

// A union value is { tag, items }, with items absent for a nullary case. Payload item i is
// reported at the union's own path extended by its index, as the Laminar decoder does.
const __decodeUnion = (value, node, path, stack) => {
    const entered = __enter(value, path, stack, node);
    if (entered.failure) return entered.failure;
    const inner = entered.stack;
    const tag = __data(value, __RULES.unionTagKey);
    const chosen =
        tag.missing || tag.accessor || typeof tag.value !== "string"
            ? undefined
            : node._byName.get(tag.value);
    if (chosen === undefined)
        return { ok: false, errors: [__fail(path, node.err.tag)] };
    const unknown = Object.getOwnPropertyNames(value)
        .filter((name) => name !== __RULES.unionTagKey && name !== __RULES.unionItemsKey)
        .sort()
        .map((name) => __fail(path.concat([name]), node.err.extra));
    const arity = chosen.arity;
    const arityFailure = () => ({
        ok: false,
        errors: [__fail(path, chosen.arityError)].concat(unknown),
    });
    const items = __data(value, __RULES.unionItemsKey);
    const at = path.concat([__RULES.unionItemsKey]);
    let entries = [];
    let extra = [];
    if (items.accessor)
        return {
            ok: false,
            errors: [__fail(at, node.err.itemsAccessor)].concat(unknown),
        };
    if (!items.missing) {
        if (!Array.isArray(items.value))
            return { ok: false, errors: [__fail(at, node.err.itemsShape)].concat(unknown) };
        if (inner.indexOf(items.value) >= 0)
            return { ok: false, errors: [__fail(at, node.err.cyclic)].concat(unknown) };
        if (items.value.length !== arity) return arityFailure();
        const found = __entries(
            items.value,
            at,
            node,
            node.err.itemsShape,
            __RULES.listWithoutHoles,
            __RULES.maxListLength,
        );
        if (found.failure) return { ok: false, errors: found.failure.concat(unknown) };
        entries = found.entries;
        extra = found.unknown;
    } else if (arity !== 0) return arityFailure();
    const errors = [];
    const output = [];
    const deeper = items.missing ? inner : inner.concat([items.value]);
    for (let index = 0; index < arity; index++) {
        const itemPath = path.concat([String(index)]);
        const entry = entries[index];
        if (entry.missing) {
            errors.push(__fail(itemPath, chosen.missing[index]));
            continue;
        }
        if (entry.accessor) {
            errors.push(__fail(itemPath, node.err.accessor));
            continue;
        }
        const decoded = __decode(entry.value, chosen.payload[index], itemPath, deeper);
        if (decoded.ok) output.push(decoded.value);
        else __append(errors, decoded.errors);
    }
    __append(errors, extra);
    __append(errors, unknown);
    if (errors.length) return { ok: false, errors: errors };
    return arity === 0
        ? { ok: true, value: { [__RULES.unionTagKey]: chosen.name } }
        : {
              ok: true,
              value: {
                  [__RULES.unionTagKey]: chosen.name,
                  [__RULES.unionItemsKey]: output,
              },
          };
};

const __run = (value) => {
    try {
        return __decode(value, __plan, [], []);
    } catch (_) {
        // Reflective failures and hostile prototypes surface as one shape failure.
        return { ok: false, errors: [__error([], __RULES.shape, __plan.e)] };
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

// ---- Canonical binary transport (version ${plan.transportVersion}) ----
//
// The encoder validates first, so it admits exactly the same values and reports the same
// stable codes and paths as the validator. It then writes the canonical Input bytes read by
// the Laminar Schema.decodeBytes: little-endian u32 lengths/counts, UTF-8 text, IEEE-754
// binary64 floats. Record keys follow declaration order, and options carry explicit tags.
const __encoder = new TextEncoder();
const __floatView = new DataView(new ArrayBuffer(8));

const __pushU32 = (out, value) => {
    out.push(value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255);
};

const __pushText = (out, text) => {
    const bytes = __encoder.encode(text);
    __pushU32(out, bytes.length);
    for (let index = 0; index < bytes.length; index++) out.push(bytes[index]);
};

const __pushFloat = (out, value) => {
    __floatView.setFloat64(0, value, true);
    for (let index = 0; index < 8; index++) out.push(__floatView.getUint8(index));
};

const __encodeValue = (out, value, node, depth) => {
    if (depth > __RULES.maxTransportDepth)
        throw { transport: __RULES.depth[0], expected: __RULES.depth[1] };
    switch (node.k) {
        case "scalar": {
            if (node.op === "bool") {
                out.push(node.tag, value ? 1 : 0);
                return;
            }
            out.push(node.tag);
            if (node.op === "string") {
                __pushText(out, value);
                return;
            }
            if (node.op === "float") {
                __pushFloat(out, value);
                return;
            }
            __pushText(out, node.text === "number-to-decimal" ? String(value) : value);
            return;
        }
        case "enum":
            out.push(node.tag);
            __pushText(out, value);
            return;
        case "option":
            if (value[__RULES.optionTagKey] === node.tags[0]) {
                out.push(node.enc[0]);
                return;
            }
            out.push(node.enc[1]);
            __encodeValue(out, value[__RULES.optionValueKey], node.inner, depth + 1);
            return;
        case "record":
            out.push(node.tag);
            __pushU32(out, node.fields.length);
            for (const field of node.fields) {
                __pushText(out, field.key);
                __encodeValue(out, value[field.key], field.shape, depth + 1);
            }
            return;
        case "list":
            out.push(node.tag);
            __pushU32(out, value.length);
            for (let index = 0; index < value.length; index++)
                __encodeValue(out, value[index], node.item, depth + 1);
            return;
        case "union": {
            // Case identity on the wire is the name, never a position.
            const chosen = node._byName.get(value[__RULES.unionTagKey]);
            out.push(node.tag);
            __pushText(out, value[__RULES.unionTagKey]);
            const items =
                value[__RULES.unionItemsKey] === undefined ? [] : value[__RULES.unionItemsKey];
            __pushU32(out, items.length);
            for (let index = 0; index < items.length; index++)
                __encodeValue(out, items[index], chosen.payload[index], depth + 1);
            return;
        }
        case "nominal":
            __encodeValue(out, value, __refs.get(node.i), depth);
            return;
    }
};

function ${encodeInput}(value) {
    const checked = __run(value);
    if (!checked.ok) return checked;
    try {
        const out = [];
        __encodeValue(out, checked.value, __plan, 0);
        if (out.length > __RULES.maxTransportBytes)
            return { ok: false, errors: [__fail([], __RULES.tooLarge)] };
        return { ok: true, bytes: Uint8Array.from(out) };
    } catch (error) {
        if (error && typeof error === "object" && "transport" in error)
            return { ok: false, errors: [__error([], error.transport, error.expected)] };
        return { ok: false, errors: [__fail([], __RULES.malformed)] };
    }
}
`;
}
