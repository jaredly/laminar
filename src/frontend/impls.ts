// An `impl` is name resolution, so it is removed before anything else looks at a file. Each
// member becomes a definition whose name is the string `Type.member`, and each reference is
// rewritten to the full name it resolves to. No name in the source can contain a dot, so
// these collide with nothing the programmer writes. A constant, at the top of a file or in
// an `impl`, is checked as a function of no arguments, and each reference to it as a read of
// its value.
// Nothing is checked here beyond the rules of `impl` and `const` themselves.
import {
    isTypeDecl,
    mapAlternatives,
    loopNames,
    names,
    type ArmPat,
    type AsyncCall,
    type EffectTerm,
    type ConstItem,
    type Decl,
    type FlatTopItem,
    type Id,
    type ImplItem,
    type Lens,
    type Linear,
    type LinearCase,
    type LensCase,
    type Loc,
    type MethodCandidate,
    type Pat,
    type RecordItem,
    type Term,
    type TopItem as SourceTopItem,
    type Type,
    type TypeDecl,
} from './ast.ts';
import { constantView, notAPlace } from './infer/lens-mode.ts';
import { similarName } from './similar-name.ts';
import { stronglyConnected } from './strongly-connected.ts';
import { isBuiltinTypeName, isPreludeTypeName } from './type-names.ts';
import { TypeDiagnostic } from './types.ts';
import {
    deriveSchema,
    schemaCycleMessage,
    type SchemaDeriveContext,
    type SchemaDerivation,
    type SchemaSummary,
} from './schema-derive.ts';
import { deriveOrd } from './order-derive.ts';
import { descriptionAt, type DocIndex } from './doc-comments.ts';
import { parseSource } from '../parse.ts';

type TopItem = Exclude<SourceTopItem, { type: 'import' } | import('./ast.ts').HeaderItem>;

/** What a file declares by name, each with where it is first declared. */
export type Names = {
    /** The types at the top of the file, and the nested ones by their full names. */
    types: ReadonlyMap<string, number>;
    /** The definitions at the top of the file. */
    values: ReadonlyMap<string, number>;
    /** The members of every `impl`, by their full names. */
    members: ReadonlyMap<string, number>;
    /** Which of `values` and `members` are constants. */
    constants: ReadonlySet<string>;
};
export const noNames: Names = {
    types: new Map(),
    values: new Map(),
    members: new Map(),
    constants: new Set(),
};

/** Something wrong with an `impl` or a constant, and what it left out of the program. */
export type ImplError = {
    error: TypeDiagnostic;
    /** The position, among the items as written, of the item that is refused. */
    source: number;
    /** What is not defined because of it, whose uses say nothing more. */
    lost: { values: string[]; types: string[] };
    /** A top-level expression or test that was left out, and so would never run. */
    dropped?: FlatTopItem;
};

export type Expansion = {
    /** The items with each `impl` replaced by its members, in the order of the source. */
    items: FlatTopItem[];
    /** For each of `items`, the position of the item it was written as, or in. */
    sources: number[];
    /** In the order of the source. */
    errors: ImplError[];
    names: Names;
    /**
     * Each accepted `derive schema`, by the type's full local name. The compiler keeps this
     * so external declarations and validators come from the same checked shape as the codec.
     */
    schemaShapes?: ReadonlyMap<string, SchemaSummary>;
};

/** What each plain name of a member means, where it is visible. */
export type Scope = {
    values: ReadonlyMap<string, string>;
    types: ReadonlyMap<string, string>;
    /**
     * The member names that a `receiver.name(args)` candidate may mean here, by the name
     * written after the dot. A candidate is not a value use, so it is rewritten separately.
     */
    methods?: ReadonlyMap<string, string>;
};
const noScope: Scope = { values: new Map(), types: new Map() };

/** The file, or an `impl`, and what a block nested in it can see. */
type Block = {
    /** What the full name of a type declared here starts with: `''`, or `Point.`. */
    prefix: string;
    /** The types declared right here, by their plain names. */
    types: ReadonlyMap<string, TypeDecl>;
    /** The types declared here whose names are refused. */
    refused: ReadonlySet<string>;
    scope: Scope;
    /** The members of this `impl` and those around it, with where each is declared. */
    members: { values: ReadonlyMap<string, number>; types: ReadonlyMap<string, number> };
    /** The plain names of the types declared in the scopes around this one. */
    outerTypes: ReadonlySet<string>;
};

type Lost = { values: string[]; types: string[] };

/** An item of the result before its references are resolved, which takes every constant. */
type Entry = {
    /** The position of the item it was written as, or in. */
    source: number;
    /** The signature written for it, which goes wherever it goes. */
    signature?: Entry;
} & (
    | { item: FlatTopItem; scope?: undefined }
    /** An expression, function or test, in which names are yet to be resolved. */
    | { item: Linear | (TopItem & { type: 'test' }); scope: Scope; name?: string }
    | { item: ConstItem; scope: Scope; name: string }
);

/** How the references of one item to constants are rewritten and judged. */
export type Constants = {
    /** The constants, by their full names. */
    names: ReadonlySet<string>;
    /** A constant is used, as a value. */
    used?: (name: string, at: { loc: Loc; end?: Loc }) => void;
    /** A constant is used as a place that is written or handed out, which it is not. */
    refuse?: (error: TypeDiagnostic) => void;
};
const noConstants: Constants = { names: new Set() };

/** A name that starts with a capital letter is a tag, so no constant can be called it. */
const isTagName = (name: string): boolean => /^[A-Z]/.test(name);
function constantName(item: ConstItem, full: string): TypeDiagnostic {
    const error = new TypeDiagnostic(
        'constant-name',
        item.name.loc,
        `The name of a constant starts with a lowercase letter or \`_\`, since \`${full}\` would be read as a tag`,
    );
    const name = item.name.text;
    error.help.push(`rename it, as to \`${name[0]!.toLowerCase()}${name.slice(1)}\``);
    return error;
}

function functionName(item: Linear & { type: 'fn' }, full: string): TypeDiagnostic {
    const name = item.name!;
    const error = new TypeDiagnostic(
        'function-name',
        item.loc,
        `The name of a function starts with a lowercase letter or \`_\`, since \`${full}\` would be read as a tag, a case or a type, and could never be used`,
    );
    error.help.push(`rename it, as to \`${name[0]!.toLowerCase()}${name.slice(1)}\``);
    return error;
}

/** The name `item` defines a value under, if it defines one. */
const definedName = (item: TopItem): string | undefined =>
    item.type === 'fn' && item.name
        ? isTagName(item.name)
            ? undefined
            : item.name
        : item.type === 'const' && !isTagName(item.name.text)
          ? item.name.text
          : undefined;

/**
 * The signature of a constant, as one of the function that stands for it. A lens or `mut` is
 * no type of a value, and is left for the checker to refuse as written.
 */
const constantSignature = (declared: Decl): Decl =>
    declared.ann.type === 'lens' || declared.ann.type === 'mut'
        ? declared
        : {
              ...declared,
              ann: { type: 'fn', args: [], body: declared.ann, loc: declared.loc },
          };

/** A refused derive request, with the first request for the same capability where there is one. */
function invalidDerive(loc: number, why: string, first?: number): TypeDiagnostic {
    const error = new TypeDiagnostic('invalid-derive', loc, why);
    if (first !== undefined) error.related.push({ loc: first, label: 'the first derive is here' });
    return error;
}

/**
 * Replace each `impl` with its members. `outer` is what an enclosing scope declares: for a
 * `rejects` block, the names of the file that it sees.
 */
export function expandImpls(
    raw: readonly SourceTopItem[],
    outer: Names = noNames,
    imported: Scope = noScope,
    /** Imported type identities that publish a schema, with their `schema` member identity. */
    importedSchema: ReadonlyMap<string, string> = new Map(),
    /** Whether the coordinator supplies the Schema capability module. */
    schemaModule = true,
    /** The file's documentation index, for descriptions in generated schemas. */
    docs?: DocIndex,
    /** A compiler-supplied bundled module may add members to a prelude type. */
    preludeImpl = false,
): Expansion {
    const source = raw.map((item) => {
        if (
            item.type === 'import' ||
            item.type === 'app-header' ||
            item.type === 'platform-header' ||
            item.type === 'requires-header' ||
            item.type === 'uses-header' ||
            item.type === 'exposes-header'
        )
            throw new TypeDiagnostic(
                'import-loader-required',
                item.loc,
                'Imports require an explicit module coordinator',
            );
        return item;
    });
    const types = new Map<string, TypeDecl>(),
        values = new Map<string, number>(),
        members = new Map<string, number>(),
        /** The nested types that are defined, by their full names. */
        nested = new Map<string, number>(),
        /** The constants at the top of the file, by what their names are first defined as. */
        topConstants = new Set<string>();
    for (const item of source) {
        if (isTypeDecl(item)) {
            if (!types.has(item.name.text)) types.set(item.name.text, item);
            continue;
        }
        const name = definedName(item);
        if (name === undefined) continue;
        if (values.has(name)) continue;
        values.set(name, (item as { loc: number }).loc);
        if (item.type === 'const') topConstants.add(name);
    }
    /** What a plain name means at the top of the file, where that has to be said. */
    const plain = new Map(
        [...outer.constants]
            .filter((name) => !name.includes('.') && !values.has(name))
            .concat([...topConstants])
            .map((name) => [name, name]),
    );
    const errors: ImplError[] = [];
    const refuse = (
        error: TypeDiagnostic,
        source: number,
        lost: Partial<Lost> = {},
        dropped?: FlatTopItem,
    ) =>
        errors.push({
            error,
            source,
            lost: { values: [], types: [], ...lost },
            ...(dropped ? { dropped } : {}),
        });

    /** Each item of the result, with where it came from. */
    let output: Entry[] = [];
    /** The signatures at the top of the file that are still waiting for what comes next. */
    let waiting: (Entry & { item: Decl })[] = [];
    /** The first `impl` of each type, by its full name. */
    const implemented = new Map<string, number>();
    // Collect by resolved name: an impl may precede its declaration, including nested ones.
    // Each capability has its own bookkeeping, so `eq` and `schema` coexist and report
    // duplicate requests separately.
    const derivesEq = new Map<string, { loc: number }>();
    const derivesOrd = new Map<string, { loc: number }>();
    const derivesSchema = new Map<string, { loc: number; wire?: Type }>();
    /**
     * Accepted schema requests, generated only after every `impl` has expanded: a nested type
     * whose own derive is refused must not leave a dangling `N.schema` reference behind.
     */
    const schemaRequests: {
        type: string;
        declared: TypeDecl & { type: 'nominal' };
        impl: ImplItem;
        block: Block;
        source: number;
        request: { loc: number; wire?: Type };
    }[] = [];
    /** Every type declaration seen, by full name, for following same-file aliases. */
    const schemaDecls = new Map<string, TypeDecl>();
    for (const [name, declaration] of types) schemaDecls.set(name, declaration);

    const file: Block = {
        prefix: '',
        types,
        refused: new Set(),
        scope: { values: new Map([...imported.values, ...plain]), types: imported.types },
        members: { values: new Map(), types: new Map() },
        outerTypes: new Set(),
    };

    /** Why `impl`, written in `block`, cannot be given to the type it names, if it cannot. */
    const refusal = (impl: ImplItem, block: Block): TypeDiagnostic | undefined => {
        const name = impl.name.text,
            full = block.prefix + name,
            declared = block.types.get(name);
        if (!declared) {
            // Only the bundled standard-library source may attach members to a prelude or
            // built-in type.
            if (
                preludeImpl &&
                block.prefix === '' &&
                (isPreludeTypeName(name) || isBuiltinTypeName(name))
            )
                return undefined;
            const meant = similarName(name, block.types.keys());
            const why = imported.types.has(name)
                ? `\`${name}\` is imported; an imported type can only be implemented in its declaring file`
                : block.outerTypes.has(name) || outer.types.has(name)
                  ? `\`${name}\` is declared in an outer scope, and an \`impl\` goes in the same scope as its \`type\``
                  : isBuiltinTypeName(name)
                    ? `\`${name}\` is a built-in type, so it cannot have an \`impl\``
                    : isPreludeTypeName(name)
                      ? `\`${name}\` is a type of the prelude, so it cannot have an \`impl\``
                      : `No type \`${name}\` is declared here, so it cannot have an \`impl\`${meant ? `. Did you mean ${meant}?` : ''}`;
            return new TypeDiagnostic('impl-without-type', impl.loc, why);
        }
        if (declared.type === 'type-alias') {
            const foreign = (alias: TypeDecl, seen = new Set<string>()): boolean => {
                if (alias.type !== 'type-alias' || seen.has(alias.name.text)) return false;
                seen.add(alias.name.text);
                const target =
                    alias.alias.type === 'id'
                        ? alias.alias.text
                        : alias.alias.type === 'constr'
                          ? alias.alias.name.text
                          : undefined;
                if (!target) return false;
                if (imported.types.has(target) || imported.types.has(target.split('.')[0]!))
                    return true;
                const next = block.types.get(target);
                return !!next && foreign(next, seen);
            };
            if (foreign(declared))
                return new TypeDiagnostic(
                    'impl-without-type',
                    impl.loc,
                    `\`${full}\` aliases an imported type; its implementation belongs in the declaring file`,
                );
            const error = new TypeDiagnostic(
                'impl-alias',
                impl.loc,
                `\`${full}\` is an alias, which is not a type of its own, so it cannot have an \`impl\``,
            );
            error.related.push({ loc: declared.loc, label: 'the alias is declared here' });
            error.help.push('declare it with `type Name = ...` to make it a type of its own');
            return error;
        }
        const first = implemented.get(full);
        if (first === undefined) return undefined;
        const error = new TypeDiagnostic(
            'duplicate-impl',
            impl.loc,
            `There is already an \`impl ${full}\``,
        );
        error.related.push({ loc: first, label: 'the first one is here' });
        error.help.push('put all the members in one `impl`');
        return error;
    };

    const orphan = (declaration: Decl, source: number) =>
        refuse(
            new TypeDiagnostic(
                'orphan-declaration',
                declaration.loc,
                'Declaration has no implementation',
            ),
            source,
        );

    /**
     * Why a member called `name` would silently capture what its plain name already means,
     * if it would. Values and types have their own names.
     */
    const shadowing = (
        kind: 'values' | 'types',
        name: string,
        full: string,
        loc: number,
        around: Block,
    ): TypeDiagnostic | undefined => {
        const top =
            kind === 'values'
                ? (values.get(name) ?? outer.values.get(name))
                : (types.get(name)?.loc ?? outer.types.get(name));
        const shadowed = top ?? around.members[kind].get(name);
        if (shadowed === undefined) return undefined;
        const error = new TypeDiagnostic(
            'member-shadows',
            loc,
            top !== undefined
                ? `The member \`${full}\` would hide the top-level \`${name}\` inside its \`impl\``
                : `The member \`${full}\` would hide the member \`${around.scope[kind].get(name)}\` of an enclosing \`impl\``,
        );
        error.related.push({
            loc: shadowed,
            label: `the ${top !== undefined ? 'top-level' : 'enclosing'} one is here`,
        });
        error.help.push('rename one of them');
        return error;
    };

    /** Why a type cannot be declared in an `impl` under this name, if it cannot. */
    const typeNameRefusal = (declared: TypeDecl, full: string): TypeDiagnostic | undefined => {
        const name = declared.name.text;
        const why =
            isBuiltinTypeName(name) || isPreludeTypeName(name)
                ? `A nested type cannot be called \`${name}\`, which would change what a plain \`${name}\` means in its \`impl\``
                : /^[A-Z]/.test(name)
                  ? undefined
                  : `The name of a nested type starts with a capital letter, since \`${full}\` would be read as a value`;
        return why === undefined
            ? undefined
            : new TypeDiagnostic('type-name-case', declared.name.loc, why);
    };

    /** The block that `impl` opens inside `around`, and which of its types are refused. */
    const open = (impl: ImplItem, full: string, around: Block) => {
        const prefix = `${full}.`;
        const declared = new Map<string, TypeDecl>(),
            refusals = new Map<TypeDecl, TypeDiagnostic>(),
            refused = new Set<string>();
        const scope = {
                values: new Map(around.scope.values),
                types: new Map(around.scope.types),
                methods: new Map<string, string>(around.scope.methods ?? []),
            },
            own = { values: new Map<string, number>(), types: new Map<string, number>() };
        // Order within a block does not matter, so all of its names come first.
        for (const item of impl.items) {
            const value = definedName(item);
            if (value !== undefined) {
                scope.values.set(value, prefix + value);
                if (!own.values.has(value)) own.values.set(value, (item as { loc: number }).loc);
                // A dot call inside the block may name this member.
                if (item.type !== 'const') scope.methods.set(value, prefix + value);
            } else if (isTypeDecl(item)) {
                const name = item.name.text;
                const first = !declared.has(name);
                if (first) {
                    declared.set(name, item);
                    schemaDecls.set(prefix + name, item);
                }
                const misnamed = typeNameRefusal(item, prefix + name);
                const error =
                    misnamed ??
                    (item.type === 'type-alias' && item.effectDeclaration && full === name
                        ? undefined
                        : shadowing('types', name, prefix + name, item.name.loc, around));
                if (error) {
                    refusals.set(item, error);
                    if (first) refused.add(name);
                }
                // A built-in name that is refused goes on meaning the built-in.
                if (isBuiltinTypeName(name) || isPreludeTypeName(name)) continue;
                scope.types.set(name, prefix + name);
                if (!own.types.has(name)) own.types.set(name, item.name.loc);
            }
        }
        const block: Block = {
            prefix,
            types: declared,
            refused,
            scope,
            members: {
                values: new Map([...around.members.values, ...own.values]),
                types: new Map([...around.members.types, ...own.types]),
            },
            outerTypes: new Set([...around.outerTypes, ...around.types.keys()]),
        };
        return { block, refusals };
    };

    /** `around` is the block `impl` is written in, and `source` the item of the file it is in. */
    const expand = (impl: ImplItem, around: Block, source: number): void => {
        const type = around.prefix + impl.name.text;
        // The type is refused already, and its `impl` goes with it.
        if (around.refused.has(impl.name.text)) {
            refusedImpls.push({ type, lost: definedBy(impl, type) });
            return;
        }
        const refused = refusal(impl, around);
        if (refused) {
            refuse(refused, source, definedBy(impl, type));
            return;
        }
        implemented.set(type, impl.loc);
        // A nominal record with a field and a method of one name would make `value.m`
        // mean two things. The backing fields are known even when the type is opaque.
        const declared = around.types.get(impl.name.text);
        const fields = new Map<string, number>();
        if (declared?.type === 'nominal' && declared.backing.type === 'record')
            for (const field of declared.backing.fields)
                if (!fields.has(field.name)) fields.set(field.name, field.loc);
        const { block, refusals } = open(impl, type, around);
        for (const item of impl.items) {
            const name = definedName(item);
            if (name !== undefined && !members.has(block.prefix + name))
                members.set(block.prefix + name, (item as { loc: number }).loc);
        }
        // A signature is for the function right after it, in this block.
        let pending: Decl | undefined;
        const interrupt = () => {
            if (pending) orphan(pending, source);
            pending = undefined;
        };
        /** A `compare` written here, beside which none can be derived. */
        const written = impl.items.find((item) => definedName(item) === 'compare');
        for (const item of impl.items) {
            if (item.type === 'decl') {
                interrupt();
                pending = item;
            } else if (isTypeDecl(item)) {
                interrupt();
                const full = block.prefix + item.name.text;
                const error = refusals.get(item);
                if (error) refuse(error, source, { types: [full] });
                else {
                    if (!nested.has(full)) nested.set(full, item.name.loc);
                    output.push({ item: resolveDecl(item, full, block.scope.types), source });
                }
            } else if (item.type === 'derive') {
                interrupt();
                const declared = around.types.get(impl.name.text)!;
                const capability = item.name.text;
                if (capability === 'eq') {
                    const first = derivesEq.get(type);
                    const why =
                        declared.type !== 'nominal' || !declared.opaque
                            ? 'Only an opaque nominal type can request `derive eq`'
                            : first
                              ? 'Equality is already requested for this type'
                              : undefined;
                    if (why) refuse(invalidDerive(item.loc, why, first?.loc), source);
                    else derivesEq.set(type, { loc: item.loc });
                } else if (capability === 'ord') {
                    const first = derivesOrd.get(type);
                    const why =
                        declared.type !== 'nominal'
                            ? 'Only a nominal type can request `derive ord`'
                            : declared.resource
                              ? 'Cannot derive an order for a resource type'
                              : item.clauses.length
                                ? '`derive ord` takes no clauses'
                                : first
                                  ? 'An order is already requested for this type'
                                  : written
                                    ? `\`${type}.compare\` is generated by \`derive ord\`, so the member \`compare\` cannot be defined too`
                                    : fields.has('compare')
                                      ? `\`derive ord\` would give \`${type}\` a method \`compare\` beside its field \`compare\``
                                      : undefined;
                    if (why) {
                        refuse(invalidDerive(item.loc, why, first?.loc), source);
                        continue;
                    }
                    derivesOrd.set(type, { loc: item.loc });
                    const derived = deriveOrd(declared as TypeDecl & { type: 'nominal' }, {
                        loc: item.loc,
                        end: (item as { end?: Loc }).end ?? item.loc,
                    });
                    if ('error' in derived) {
                        refuse(invalidDerive(item.loc, derived.error), source);
                        continue;
                    }
                    const name = `${type}.compare`;
                    members.set(name, item.loc);
                    const signature: Entry = {
                        item: {
                            ...derived.signature,
                            name: { ...derived.signature.name, text: name },
                            ann: resolveType(derived.signature.ann, block.scope.types),
                            constraints: resolveConstraints(derived.signature, block.scope.types),
                        },
                        source,
                    };
                    output.push(signature, {
                        item: derived.fn,
                        scope: block.scope,
                        name,
                        source,
                        signature,
                    });
                } else if (capability === 'schema') {
                    const wire = item.clauses.find((clause) => clause.type === 'wire');
                    const first = derivesSchema.get(type);
                    const why =
                        declared.type !== 'nominal'
                            ? 'Only a nominal type can request `derive schema`'
                            : declared.resource
                              ? 'Cannot derive schema for a resource type'
                              : declared.linear
                                ? 'Cannot derive schema for a linear type'
                                : declared.args?.length
                                  ? 'Cannot derive schema for a parameterized type yet'
                                  : item.clauses.length > 1 || (item.clauses.length && !wire)
                                    ? `Unknown schema clause; the supported clause is \`wire\``
                                    : wire && !declared.opaque
                                      ? 'A `wire` conversion belongs on an opaque type'
                                      : first
                                        ? 'A schema is already requested for this type'
                                        : undefined;
                    if (why) refuse(invalidDerive(item.loc, why, first?.loc), source);
                    else
                        derivesSchema.set(type, {
                            loc: item.loc,
                            ...(wire ? { wire: wire.target } : {}),
                        });
                } else
                    refuse(
                        invalidDerive(
                            item.loc,
                            `Unknown derive \`${capability}\`; the supported derives are \`eq\`, \`ord\` and \`schema\``,
                        ),
                        source,
                    );
            } else if (item.type === 'impl') {
                interrupt();
                expand(item, block, source);
            } else if (item.type !== 'const' && (item.type !== 'fn' || !item.name)) {
                // The refused item takes any signature waiting for it along.
                pending = undefined;
                const error = new TypeDiagnostic(
                    'impl-item',
                    item.loc,
                    item.type === 'fn'
                        ? 'A function in an `impl` needs a name'
                        : 'An expression cannot be written in an `impl`',
                );
                error.help.push(
                    'an `impl` holds signatures, constants, named functions, types and `impl`s',
                );
                refuse(error, source);
            } else {
                const plain = item.type === 'const' ? item.name.text : item.name!;
                const name = block.prefix + plain;
                if (item.type === 'fn' && isTagName(plain)) {
                    pending = undefined;
                    refuse(functionName(item, name), source, { values: [name] });
                    continue;
                }
                if (item.type === 'const' && isTagName(plain)) {
                    pending = undefined;
                    refuse(constantName(item, plain), source, {
                        values: [name],
                        types: [name],
                    });
                    continue;
                }
                const field = item.type === 'fn' ? fields.get(plain) : undefined;
                if (field !== undefined) {
                    pending = undefined;
                    const error = new TypeDiagnostic(
                        'member-field-collision',
                        item.loc,
                        `The method \`${name}\` has the same name as the field \`${plain}\` of \`${type}\`, so \`value.${plain}\` could mean either`,
                    );
                    error.related.push({ loc: field, label: `the field \`${plain}\` is here` });
                    error.help.push('rename the method or the field');
                    refuse(error, source, { values: [name] });
                    continue;
                }
                const shadowed = shadowing('values', plain, name, item.loc, around);
                if (shadowed) {
                    pending = undefined;
                    refuse(shadowed, source, { values: [name] });
                    continue;
                }
                let signature: Entry | undefined;
                if (pending) {
                    signature = {
                        item: {
                            ...pending,
                            name: { ...pending.name, text: block.prefix + pending.name.text },
                            ann: resolveType(pending.ann, block.scope.types),
                            constraints: resolveConstraints(pending, block.scope.types),
                        },
                        source,
                    };
                    output.push(signature);
                }
                pending = undefined;
                output.push({
                    item,
                    scope: block.scope,
                    name,
                    source,
                    ...(signature ? { signature } : {}),
                } as Entry);
            }
        }
        // Generation waits until every `impl` has expanded: see `schemaRequests`.
        const schemaRequest = derivesSchema.get(type);
        const schemaDecl = around.types.get(impl.name.text);
        if (schemaRequest && schemaDecl?.type === 'nominal')
            schemaRequests.push({
                type,
                declared: schemaDecl,
                impl,
                block,
                source,
                request: schemaRequest,
            });
        interrupt();
    };
    /** The `impl`s of refused types, which have no errors of their own. */
    const refusedImpls: { type: string; lost: Lost }[] = [];

    source.forEach((item, at) => {
        if (item.type === 'derive') {
            refuse(
                new TypeDiagnostic(
                    'invalid-derive',
                    item.loc,
                    'A derive item belongs in the impl of its type',
                ),
                at,
            );
            return;
        }
        if (item.type === 'impl') {
            // An `impl` takes no signature, and one before it reaches nothing beyond it.
            if (waiting.length) {
                orphan(waiting.at(-1)!.item, at);
                output = output.filter((entry) => !(waiting as Entry[]).includes(entry));
                waiting = [];
            }
            expand(item, file, at);
            return;
        }
        if (item.type === 'rejects' || isTypeDecl(item)) {
            output.push({
                item: isTypeDecl(item) ? resolveDecl(item, item.name.text, imported.types) : item,
                source: at,
            });
            return;
        }
        if (item.type === 'decl') {
            const entry = {
                item: {
                    ...item,
                    ann: resolveType(item.ann, imported.types),
                    constraints: resolveConstraints(item, imported.types),
                },
                source: at,
            };
            output.push(entry);
            waiting.push(entry);
            return;
        }
        const signature = waiting.at(-1);
        waiting = [];
        if (item.type === 'const' && isTagName(item.name.text)) {
            output = output.filter((entry) => entry !== signature);
            const name = item.name.text;
            refuse(constantName(item, name), at, { values: [name], types: [name] });
            return;
        }
        if (item.type === 'fn' && item.name && isTagName(item.name)) {
            output = output.filter((entry) => entry !== signature);
            refuse(functionName(item, item.name), at, { values: [item.name] });
            return;
        }
        const name = definedName(item);
        output.push({
            item,
            // No plain name means a member out here, and only a constant needs rewriting.
            scope: file.scope,
            ...(name === undefined ? {} : { name }),
            source: at,
            ...(signature ? { signature } : {}),
        } as Entry);
    });

    // Generate accepted schemas once every impl is known. A user member named `schema` is a
    // declaration error. Cycles are reported for every participant from the declared set; a
    // dependent of a type whose derivation fails then fails as a missing permission rather
    // than leaving a dangling `N.schema` reference.
    const declaredSchemaTypes = new Set(derivesSchema.keys());
    const usableSchemaTypes = new Set(declaredSchemaTypes);
    const failedSchemaTypes = new Set<string>();
    const requestOf = new Map(schemaRequests.map((pending) => [pending.type, pending]));
    const wireTypes = new Set(
        schemaRequests.flatMap((pending) => (pending.request.wire ? [pending.type] : [])),
    );
    // A type may be recursive (through a union case, a list or an option); a cycle with no way
    // out has no finite value and is refused below.
    const contextOf = (pending: (typeof schemaRequests)[number]): SchemaDeriveContext => ({
        resolve: (name: string) => resolveName(name, pending.block.scope.types),
        localTypes: schemaDecls,
        localSchemaTypes: usableSchemaTypes,
        declaredSchemaTypes,
        imported: importedSchema,
        docs,
        wireTypes,
        peer: (typeName: string) => {
            const other = requestOf.get(typeName);
            if (!other) return undefined;
            const description = docs ? descriptionAt(docs, other.declared.loc) : undefined;
            return {
                context: contextOf(other),
                backing: other.declared.backing,
                ...(description !== undefined ? { description } : {}),
            };
        },
    });
    for (const pending of schemaRequests) {
        if (!usableSchemaTypes.has(pending.type)) continue;
        const cycle = schemaCycleMessage(pending.type, {
            resolve: (name: string) => resolveName(name, pending.block.scope.types),
            localTypes: schemaDecls,
            localSchemaTypes: declaredSchemaTypes,
            imported: importedSchema,
            wireTypes,
        });
        if (!cycle) continue;
        refuse(new TypeDiagnostic('schema-cycle', pending.request.loc, cycle), pending.source, {
            values: [`${pending.type}.schema`],
        });
        failedSchemaTypes.add(pending.type);
        usableSchemaTypes.delete(pending.type);
        derivesSchema.delete(pending.type);
    }
    for (const pending of schemaRequests) {
        const named = pending.impl.items.find((item) => definedName(item) === 'schema');
        if (!named || !usableSchemaTypes.has(pending.type)) continue;
        const error = new TypeDiagnostic(
            'schema-member-collision',
            (named as { loc: number }).loc,
            `\`${pending.type}.schema\` is generated by \`derive schema\`, so the member \`schema\` cannot be defined too`,
        );
        error.help.push('rename this member, or remove `derive schema`');
        refuse(error, pending.source, { values: [`${pending.type}.schema`] });
        failedSchemaTypes.add(pending.type);
        usableSchemaTypes.delete(pending.type);
        derivesSchema.delete(pending.type);
    }
    let derivations = new Map<string, SchemaDerivation>();
    for (let changed = true; changed;) {
        changed = false;
        derivations = new Map();
        for (const pending of schemaRequests) {
            if (failedSchemaTypes.has(pending.type) || !usableSchemaTypes.has(pending.type))
                continue;
            // The type's description is the documentation comment on its declaration; the
            // derive item's own block, if any, is tooling metadata and does not replace it.
            const description = docs ? descriptionAt(docs, pending.declared.loc) : undefined;
            const derivation = deriveSchema(
                {
                    typeName: pending.type,
                    name: pending.type.slice(pending.type.lastIndexOf('.') + 1),
                    ...(description !== undefined ? { description } : {}),
                    backing: pending.declared.backing,
                    ...(pending.request.wire ? { wire: pending.request.wire } : {}),
                    opaque: !!pending.declared.opaque,
                    loc: pending.request.loc,
                },
                contextOf(pending),
            );
            derivations.set(pending.type, derivation);
            if ('error' in derivation) {
                refuse(derivation.error, pending.source, { values: [`${pending.type}.schema`] });
                failedSchemaTypes.add(pending.type);
                usableSchemaTypes.delete(pending.type);
                derivesSchema.delete(pending.type);
                changed = true;
            }
        }
    }
    const schemaShapes = new Map<string, SchemaSummary>();
    for (const pending of schemaRequests) {
        const derivation = derivations.get(pending.type);
        if (!derivation || 'error' in derivation || failedSchemaTypes.has(pending.type)) continue;
        if (!schemaModule) {
            refuse(
                invalidDerive(
                    pending.request.loc,
                    '`derive schema` needs a module host, which supplies the Schema capability module',
                ),
                pending.source,
                { values: [`${pending.type}.schema`] },
            );
            derivesSchema.delete(pending.type);
            continue;
        }
        const name = `${pending.type}.schema`;
        members.set(name, pending.request.loc);
        // A published library states every export's signature, so the generated member says
        // its own rather than leaving even the empty parameter list to inference.
        output.push({
            item: {
                type: 'decl',
                name: { type: 'id', text: name, loc: pending.request.loc },
                ann: schemaSignature(pending.type),
                loc: pending.request.loc,
            },
            source: pending.source,
        });
        output.push({
            item: generatedFunction(derivation),
            scope: pending.block.scope,
            name,
            source: pending.source,
        });
        // The published shape is the same one the generated codec checks. A wire conversion
        // publishes the wire type's shape, which is what its descriptor describes.
        const description = docs ? descriptionAt(docs, pending.declared.loc) : undefined;
        schemaShapes.set(pending.type, {
            name: pending.type.slice(pending.type.lastIndexOf('.') + 1),
            ...(description !== undefined ? { description } : {}),
            shape: derivation.shape,
            placeholders: derivation.placeholders,
        });
    }

    // What the `impl` of a refused type would define goes with the error about the type.
    for (const { type, lost } of refusedImpls) {
        const found = errors.find((e) => e.lost.types.includes(type))!.lost;
        found.values.push(...lost.values);
        found.types.push(...lost.types);
    }
    const { items, sources, constants } = finish(output, {
        outer,
        refuse,
    });
    // A name that something else defines is not lost.
    const defined = new Set(
        items.flatMap((item) => (item.type === 'fn' && item.name ? [item.name] : [])),
    );
    for (const { lost } of errors) {
        lost.values = lost.values.filter((name) => !defined.has(name));
        lost.types = lost.types.filter((name) => !types.has(name) && !nested.has(name));
    }
    return {
        items: items.map((item) => {
            if (item.type !== 'nominal') return item;
            const eq = derivesEq.get(item.name.text);
            const schema = derivesSchema.get(item.name.text);
            if (!eq && !schema) return item;
            return {
                ...item,
                ...(eq ? { deriveEq: eq } : {}),
                ...(schema
                    ? {
                          deriveSchema: {
                              loc: schema.loc,
                              ...(schema.wire ? { wire: true as const } : {}),
                          },
                      }
                    : {}),
            };
        }),
        sources,
        errors: errors.sort((a, b) => a.source - b.source || a.error.loc - b.error.loc),
        ...(schemaShapes.size ? { schemaShapes } : {}),
        names: {
            types: new Map([
                ...[...types].map(([name, item]) => [name, item.loc] as const),
                ...nested,
            ]),
            values,
            members,
            constants,
        },
    };
}

/**
 * Resolve the names of each entry, now that every constant is known. A constant's initializer
 * is an ordinary expression, so a use of a constant in it becomes a read like any other.
 */
function finish(
    entries: readonly Entry[],
    {
        outer,
        refuse,
    }: {
        outer: Names;
        refuse: (
            error: TypeDiagnostic,
            source: number,
            lost?: Partial<Lost>,
            dropped?: FlatTopItem,
        ) => void;
    },
): { items: FlatTopItem[]; sources: number[]; constants: Set<string> } {
    /** The first definition of each name, which is what the name means. */
    const first = new Map<string, Entry>();
    for (const entry of entries) {
        const name = 'name' in entry ? entry.name : undefined;
        if (name !== undefined && !first.has(name)) first.set(name, entry);
    }
    const constants = new Set(
        [...first].flatMap(([name, entry]) => (entry.item.type === 'const' ? [name] : [])),
    );
    // A definition here hides what an outer scope has under the same name.
    const visible = new Set([
        ...[...outer.constants].filter((name) => !first.has(name)),
        ...constants,
    ]);

    const finished = new Map<Entry, FlatTopItem>(),
        dropped = new Set<Entry>();
    const drop = (entry: Entry) => {
        dropped.add(entry);
        if (entry.signature) dropped.add(entry.signature);
    };
    type Reference = { name: string; loc: Loc; end?: Loc };
    /** The constants that are defined, with what each refers to directly. */
    const defined = new Map<string, { entry: Entry; references: Reference[] }>();
    for (const entry of entries) {
        if (!entry.scope) continue;
        const { scope, source } = entry;
        const references: Reference[] = [];
        const refused: TypeDiagnostic[] = [];
        const context: Constants = {
            names: visible,
            used: (name, { loc, end }) => references.push({ name, loc, end }),
            refuse: (error) => refused.push(error),
        };
        const item = entry.item;
        if (item.type === 'const') {
            const full = entry.name!;
            const body = resolveItem(item.value, scope, context);
            if (refused.length) {
                refuse(refused[0]!, source, { values: [full] });
                drop(entry);
                continue;
            }
            const signature = entry.signature?.item as Decl | undefined;
            if (signature) finished.set(entry.signature!, constantSignature(signature));
            finished.set(entry, {
                type: 'fn',
                name: full,
                args: [],
                body,
                loc: item.loc,
                ...(item.end === undefined ? {} : { end: item.end }),
                constant: true,
            } as Linear);
            // A second definition of the name is refused as one, and is part of no cycle.
            if (first.get(full) === entry) defined.set(full, { entry, references });
            continue;
        }
        const resolved =
            item.type === 'test'
                ? { ...item, body: resolveItem(item.body, scope, context) }
                : resolveItem(item, scope, context);
        const name = 'name' in entry ? entry.name : undefined;
        if (refused.length) {
            if (name === undefined) refuse(refused[0]!, source, {}, resolved);
            else refuse(refused[0]!, source, { values: [name] });
            drop(entry);
        } else
            finished.set(entry, name === undefined ? resolved : ({ ...resolved, name } as Linear));
    }

    // As functions, constants that need each other would check, and never return.
    const nodes = [...defined];
    const position = new Map(nodes.map(([name], i) => [name, i]));
    const edges = nodes.map(([, { references }]) =>
        references.flatMap((r) => position.get(r.name) ?? []),
    );
    for (const component of stronglyConnected(nodes.length, (i) => edges[i]!)) {
        const start = component[0]!;
        if (component.length === 1 && !edges[start]!.includes(start)) continue;
        const cycle = shortestCycle(start, edges);
        const steps = cycle.map((from, i) => {
            const [name, { references }] = nodes[from]!;
            const to = nodes[cycle[(i + 1) % cycle.length]!]![0];
            return { name, to, at: references.find((r) => r.name === to)! };
        });
        const [opening, ...rest] = steps;
        const error = new TypeDiagnostic(
            'recursive-constant',
            opening!.at.loc,
            `The constant \`${opening!.name}\` is defined in terms of itself: ${[...steps, opening!]
                .map((step) => `\`${step.name}\``)
                .join(' -> ')}`,
        );
        error.end = opening!.at.end;
        for (const { name, to, at } of rest)
            error.related.push({
                loc: at.loc,
                end: at.end,
                label: `\`${name}\` refers to \`${to}\` here`,
            });
        error.help.push('write what has to refer to itself as a function, with `fn`');
        const members = component.map((i) => nodes[i]!);
        members.forEach(([, { entry }]) => drop(entry));
        // The last of them as written is what completes the cycle, for a `rejects` block.
        refuse(error, Math.max(...members.map(([, { entry }]) => entry.source)), {
            values: members.map(([name]) => name),
        });
    }

    const kept = entries.filter((entry) => !dropped.has(entry));
    return {
        items: kept.map((entry) => finished.get(entry) ?? (entry.item as FlatTopItem)),
        sources: kept.map((entry) => entry.source),
        constants,
    };
}

/** A shortest way from `start` back to itself, which there has to be one of. */
function shortestCycle(start: number, edges: readonly (readonly number[])[]): number[] {
    const from = new Map<number, number>();
    const waiting = [start];
    for (let i = 0; i < waiting.length; i++) {
        const node = waiting[i]!;
        for (const next of edges[node]!) {
            if (next === start) {
                const path = [node];
                while (path[0] !== start) path.unshift(from.get(path[0]!)!);
                return path;
            }
            if (from.has(next)) continue;
            from.set(next, node);
            waiting.push(next);
        }
    }
    throw new Error('A cycle that does not return');
}

/** The full names of what an `impl` of the type `type` would define. */
const definedBy = (impl: ImplItem, type: string): Lost => {
    const lost: Lost = { values: [], types: [] };
    for (const item of impl.items) {
        const name = `${type}.`;
        if (item.type === 'impl') {
            const inner = definedBy(item, name + item.name.text);
            lost.values.push(...inner.values);
            lost.types.push(...inner.types);
        } else if (isTypeDecl(item)) lost.types.push(name + item.name.text);
        else if (item.type === 'const') lost.values.push(name + item.name.text);
        else if (item.type === 'fn' && item.name) lost.values.push(name + item.name);
    }
    return lost;
};

/** A written type name, whose first part is a nested type where its plain name means one. */
function resolveName(name: string, types: Scope['types']): string {
    const exact = types.get(name);
    if (exact !== undefined) return exact;
    const dot = name.indexOf('.');
    const first = dot < 0 ? name : name.slice(0, dot);
    const full = types.get(first);
    return full === undefined ? name : full + name.slice(first.length);
}
const resolveId = (id: Id, types: Scope['types']): Id =>
    // An invented name always means the builtin of that name, so it is never re-qualified by
    // a source declaration that happens to share it.
    id.invented ? { ...id } : { ...id, text: resolveName(id.text, types) };

/** A copy of `type` in which each nested type says its full name. */
/** The aliases among some `!` terms, as the scope names them. */
const resolveEffects = (terms: EffectTerm[], types: Scope['types']): EffectTerm[] =>
    terms.map((term) =>
        /^[A-Z]/.test(term.name.text) ? { ...term, name: resolveId(term.name, types) } : term,
    );

/** A field default with the type names of its constructors resolved. Other names are refused later. */
function resolveDefault(value: Linear, types: Scope['types']): Linear {
    switch (value.type) {
        case 'constructor':
            return {
                ...resolveConstructor(value, types),
                args: value.args.map((arg) => resolveDefault(arg, types)),
            };
        case 'tuple':
        case 'vector':
            return { ...value, items: value.items.map((item) => resolveDefault(item, types)) };
        case 'record':
            return {
                ...value,
                fields: value.fields.map((f) => ({ ...f, value: resolveDefault(f.value, types) })),
            };
        case 'string':
            return {
                ...value,
                interp: value.interp.map((item) => ({
                    ...item,
                    value: resolveDefault(item.value, types),
                })),
            };
        default:
            return value;
    }
}

export function resolveType(type: Type, types: Scope['types']): Type {
    const inner = (t: Type) => resolveType(t, types);
    switch (type.type) {
        case 'id':
            return resolveId(type, types);
        case 'constr':
            return {
                ...type,
                name: resolveId(type.name, types),
                ...(type.args ? { args: type.args.map(inner) } : {}),
            };
        case 'lens':
            return {
                ...type,
                left: inner(type.left),
                ...(type.right ? { right: inner(type.right) } : {}),
                ...(type.effects ? { effects: resolveEffects(type.effects, types) } : {}),
            };
        case 'mut':
            return { ...type, value: inner(type.value) };
        case 'borrows':
            return { ...type, result: inner(type.result) };
        case 'tuple':
            return { ...type, items: type.items.map(inner) };
        case 'record':
            return {
                ...type,
                fields: type.fields.map((f) => ({
                    ...f,
                    type: inner(f.type),
                    ...(f.default ? { default: resolveDefault(f.default, types) } : {}),
                })),
                ...(type.rest ? { rest: resolveId(type.rest, types) } : {}),
            };
        case 'union':
            return {
                ...type,
                cases: type.cases.map((c) => ({
                    ...c,
                    args: c.args.map(inner),
                    ...(types.has(c.effectReference ?? c.name)
                        ? { effectReference: types.get(c.effectReference ?? c.name)! }
                        : {}),
                })),
                ...(type.rest ? { rest: resolveId(type.rest, types) } : {}),
            };
        case 'fn':
            return {
                ...type,
                args: type.args.map(inner),
                ...(type.needs
                    ? {
                          needs: type.needs.map((need) =>
                              'effects' in need
                                  ? {
                                        ...need,
                                        effects: resolveEffects(need.effects, types),
                                    }
                                  : 'rest' in need
                                    ? { ...need, rest: resolveId(need.rest, types) }
                                    : 'name' in need
                                      ? { ...need, type: inner(need.type) }
                                      : { ...need, include: inner(need.include) },
                          ),
                      }
                    : {}),
                body: inner(type.body),
            };
    }
}

/** The written type of a generated `schema` member: `() ={![]}> Schema(T)`. */
function schemaSignature(typeName: string): Type {
    return {
        type: 'fn',
        args: [],
        needs: [{ effects: [], loc: 0 }],
        body: {
            type: 'constr',
            name: { type: 'id', text: 'Schema', loc: 0 },
            args: [{ type: 'id', text: typeName, loc: 0 }],
            loc: 0,
        },
        loc: 0,
    };
}

/**
 * Parse a generated `schema` member and replace the placeholder calls for imported schemas
 * with their canonical member identities. A source file cannot spell those identities, but the
 * checker's environment is keyed by them.
 */
function generatedFunction(derivation: {
    source: string;
    placeholders: ReadonlyMap<string, string>;
}): Linear & { type: 'fn' } {
    const parsed = parseSource(derivation.source);
    const first = parsed.items[0];
    if (!first || first.kind !== 'valid' || first.value.type !== 'fn')
        throw new Error(
            `The compiler failed to parse a generated schema member:\n${derivation.source}\n${parsed.diagnostics
                .map((one) => one.message)
                .join('\n')}`,
        );
    return replaceIds(first.value, derivation.placeholders) as Linear & { type: 'fn' };
}

function replaceIds<T>(value: T, placeholders: ReadonlyMap<string, string>): T {
    if (Array.isArray(value)) return value.map((one) => replaceIds(one, placeholders)) as T;
    if (!value || typeof value !== 'object') return value;
    const node = value as Record<string, unknown>;
    if (node.type === 'id' && typeof node.text === 'string' && placeholders.has(node.text))
        return { ...node, text: placeholders.get(node.text) } as T;
    const copy: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(node)) copy[key] = replaceIds(child, placeholders);
    return copy as T;
}

/**
 * A copy of the declaration of the type `full`, with the types it is written in terms of
 * resolved in the scope it is declared in. Its parameters hide any type of their names.
 */
export function resolveDecl(declared: TypeDecl, full: string, types: Scope['types']): TypeDecl {
    // A copy only when a parameter hides a name: the scope is read, never written, and copying it
    // for every declaration makes a file of types quadratic.
    let visible: Scope['types'] = types;
    if (declared.args?.length) {
        const hiding = new Map(types);
        for (const param of declared.args) hiding.delete(param.text);
        visible = hiding;
    }
    const name = { ...declared.name, text: full };
    return declared.type === 'nominal'
        ? { ...declared, name, backing: resolveType(declared.backing, visible) }
        : { ...declared, name, alias: resolveType(declared.alias, visible) };
}

/** A constructor's type, and its own name where that is the name of the type. */
function resolveConstructor<Node extends { name: string; of?: Id; wrapper?: true }>(
    node: Node,
    types: Scope['types'],
): Node {
    if (!node.of) return { ...node };
    const of = resolveId(node.of, types);
    return { ...node, of, ...(node.wrapper ? { name: of.text } : {}) };
}

/** A copy of `pat` in which each nested type says its full name. What it binds stays. */
function resolvePat(pat: Pat, types: Scope['types']): Pat {
    const inner = (p: Pat) => resolvePat(p, types);
    switch (pat.type) {
        case 'id':
        case 'bool':
        case 'char':
        case 'number':
        case 'drop':
        case 'string':
            return { ...pat };
        case 'tuple':
            return { ...pat, items: pat.items.map(inner) };
        case 'constructor':
            return { ...resolveConstructor(pat, types), args: pat.args.map(inner) };
        case 'record':
            return {
                ...pat,
                fields: pat.fields.map((f) => ({ ...f, pat: inner(f.pat) })),
                ...(pat.rest ? { rest: inner(pat.rest) } : {}),
            };
        case 'lens':
        case 'others':
            return { ...pat, inner: inner(pat.inner) };
    }
}

/**
 * The names of a type, as `T` or `T.U` is written before a member of it: a tag with no
 * arguments or a case that has none. The grammar reads what follows `!` as a variable and
 * its fields, and no variable starts with a capital, so those name a type too.
 */
function typePath(node: Linear | Lens): string | undefined {
    if (node.type === 'constructor') {
        if (node.wrapper || node.args.length) return undefined;
        if (!node.of) return isTagName(node.name) ? node.name : undefined;
        return `${node.of.text}.${node.name}`;
    }
    if (node.type === 'id') return !node.invented && isTagName(node.text) ? node.text : undefined;
    if (node.type !== 'field' || !isTagName(node.name)) return undefined;
    const target = typePath(node.target);
    return target === undefined ? undefined : `${target}.${node.name}`;
}

/**
 * The member that `T.name` or `T.U.name` refers to. Whether `T.U` is a type or a case is not
 * known here, and the checker says if it turns out to be a case.
 */
function memberReference(
    node: (Linear | Lens) & { type: 'field' },
    types: Scope['types'],
): string | undefined {
    // A member's name does not start with a capital.
    if (isTagName(node.name)) return undefined;
    const type = typePath(node.target);
    return type === undefined ? undefined : resolveName(`${type}.${node.name}`, types);
}

/**
 * A copy of `body` in which each reference to a member says its full name. A plain value
 * name is one of `scope`'s where no local binds it, by the scoping of `captureUses`. No
 * local hides a type. A reference to one of `constants` becomes a call of its function.
 */
export function resolveItem<Item extends Linear>(
    body: Item,
    scope: Scope,
    constants: Constants = noConstants,
): Item {
    const { types } = scope;
    /** A reference to the value `name`, in place of `node`. */
    const reference = (
        name: string,
        node: { loc: Loc; end?: Loc; sourceName?: Id['sourceName'] },
    ): Linear => {
        const at = { loc: node.loc, ...(node.end === undefined ? {} : { end: node.end }) };
        const id: Linear = {
            type: 'id',
            text: name,
            ...at,
            ...(node.sourceName && { sourceName: node.sourceName }),
        };
        if (!constants.names.has(name)) return id;
        constants.used?.(name, at);
        return { type: 'apply', fn: id, args: [], constant: name, ...at };
    };
    /** The constant that all of the lens `n` refers to, if it refers to one. */
    const constantAt = (n: Lens, visible: Visible): string | undefined => {
        const name =
            n.type === 'id'
                ? n.invented
                    ? undefined
                    : visible.get(n.text)
                : n.type === 'field'
                  ? memberReference(n, types)
                  : undefined;
        return name !== undefined && constants.names.has(name) ? name : undefined;
    };
    const pattern = (p: Pat) => resolvePat(p, types);
    const written = (t: Type) => resolveType(t, types);
    /** `scope`'s values without what a local of one of these names hides. */
    type Visible = Scope['values'];
    const without = (visible: Visible, bound: readonly string[]): Visible => {
        if (!bound.some((name) => visible.has(name))) return visible;
        const rest = new Map(visible);
        bound.forEach((name) => rest.delete(name));
        return rest;
    };
    const bind = (visible: Visible, pat: ArmPat) => without(visible, names(pat));
    /** What the body of a `let` sees. */
    const letScope = (n: (Linear | Lens) & { type: 'let' }, visible: Visible) =>
        n.pat.type === 'drop' && n.value.type === 'fn' && n.value.name
            ? without(visible, [n.value.name])
            : bind(visible, n.pat);
    const term = (n: Term, visible: Visible): Term =>
        n.type === 'lens' ? { ...n, lens: lens(n.lens, visible) } : linear(n, visible);
    const linearArm = (c: LinearCase, visible: Visible): LinearCase => ({
        ...c,
        pat: mapAlternatives(c.pat, pattern),
        body: linear(c.body, bind(visible, c.pat)),
    });
    const lensArm = (c: LensCase, visible: Visible): LensCase => ({
        ...c,
        pat: mapAlternatives(c.pat, pattern),
        body: lens(c.body, bind(visible, c.pat)),
    });
    const recordItem = (item: RecordItem, visible: Visible): RecordItem =>
        item.value ? { ...item, value: linear(item.value, visible) } : { ...item };
    /**
     * A dot call's member has the full name its plain name means here, if it means a
     * member. It is not a value use, so it goes through `methods`, not `visible`.
     */
    const method = (candidate: MethodCandidate): MethodCandidate => {
        const current = candidate.resolved ?? candidate.name;
        const full = scope.methods?.get(current);
        return full === undefined || full === current
            ? { ...candidate }
            : { ...candidate, resolved: full };
    };
    const linear = (n: Linear, visible: Visible): Linear => {
        switch (n.type) {
            case 'id': {
                const full = n.invented ? undefined : visible.get(n.text);
                return full === undefined ? { ...n } : reference(full, { ...n });
            }
            case 'op':
            case 'number':
            case 'char':
            case 'bool':
            case 'need':
                return { ...n };
            case 'string':
                return {
                    ...n,
                    interp: n.interp.map((v) => ({ ...v, value: linear(v.value, visible) })),
                };
            case 'tuple':
            case 'vector':
                return { ...n, items: n.items.map((v) => linear(v, visible)) };
            case 'index':
                return { ...n, target: linear(n.target, visible), index: term(n.index, visible) };
            case 'field': {
                const member = memberReference(n, types);
                return member === undefined
                    ? { ...n, target: linear(n.target, visible) }
                    : reference(member, n);
            }
            case 'constructor':
                return {
                    ...resolveConstructor(n, types),
                    args: n.args.map((v) => linear(v, visible)),
                };
            case 'record':
                return {
                    ...n,
                    fields: n.fields.map((f) => ({ ...f, value: linear(f.value, visible) })),
                };
            case 'update':
                return { ...n, items: n.items.map((v) => recordItem(v, visible)) };
            case 'throw':
                return { ...n, value: linear(n.value, visible) };
            case 'try':
                return {
                    ...n,
                    body: linear(n.body, visible),
                    cases: n.cases.map((c) => linearArm(c, visible)),
                };
            case 'inject':
                return {
                    ...n,
                    value: linear(n.value, visible),
                    body: linear(n.body, visible),
                };
            case 'assign':
                return { ...n, lens: place(n.lens, visible), value: linear(n.value, visible) };
            case 'apply': {
                return {
                    ...n,
                    fn: linear(n.fn, visible),
                    args: n.args.map((v) => term(v, visible)),
                    ...(n.method ? { method: method(n.method) } : {}),
                };
            }
            case 'fn':
                return {
                    ...n,
                    args: n.args.map((a) => ({
                        ...a,
                        pat: pattern(a.pat),
                        ...(a.typ ? { typ: written(a.typ) } : {}),
                    })),
                    ...(n.ann ? { ann: written(n.ann) } : {}),
                    body: functionBody(
                        n.body,
                        without(
                            visible,
                            n.args.flatMap((a) => names(a.pat)),
                        ),
                    ),
                };
            case 'let':
                return {
                    ...n,
                    pat: pattern(n.pat),
                    value: term(n.value, visible),
                    body: linear(n.body, letScope(n, visible)),
                };
            case 'for':
                return {
                    ...n,
                    ...(n.key ? { key: pattern(n.key) } : {}),
                    pat: pattern(n.pat),
                    source: term(n.source, visible),
                    body: linear(n.body, without(visible, loopNames(n))),
                };
            case 'case':
                return {
                    ...n,
                    value: term(n.value, visible),
                    ...(n.matchType ? { matchType: resolveId(n.matchType, types) } : {}),
                    cases: n.cases.map((c) => linearArm(c, visible)),
                };
        }
    };
    /** A lens that must be of a place, which no constant is. */
    const place = (n: Lens, visible: Visible): Lens => {
        let root: Lens = n;
        while (constantAt(root, visible) === undefined) {
            if (root.type !== 'field' && root.type !== 'index') return lens(n, visible);
            root = root.target;
        }
        constants.refuse?.(notAPlace(constantAt(root, visible)!, root as Id));
        return lens(n, visible);
    };
    /** A lens a function gives is of a place of its caller's, which no constant is. */
    const functionBody = (n: Term, visible: Visible): Term =>
        n.type === 'lens' ? { ...n, lens: place(n.lens, visible) } : linear(n, visible);
    /**
     * A lens of the constant `name`, which can only be read: it is of a plain binding of the
     * constant's value, which lasts as long as the lens does.
     */
    const ofConstant = (name: string, node: { loc: Loc; end?: Loc }): Lens => {
        const at = { loc: node.loc, ...(node.end === undefined ? {} : { end: node.end }) };
        const view: Id = { type: 'id', text: constantView(name), ...at };
        return {
            type: 'let',
            pat: { ...view },
            value: reference(name, node),
            body: view,
            constant: true,
            ...at,
        };
    };
    /** What `part` makes of the place `target`, inside the binding it is of if it has one. */
    const within = (target: Lens, part: (target: Lens) => Lens): Lens =>
        target.type === 'let' && target.constant
            ? { ...target, body: part(target.body) }
            : part(target);
    const lens = (n: Lens, visible: Visible): Lens => {
        switch (n.type) {
            case 'id': {
                const name = constantAt(n, visible);
                if (name !== undefined) return ofConstant(name, n);
                const full = n.invented ? undefined : visible.get(n.text);
                return full === undefined ? { ...n } : { ...n, text: full };
            }
            case 'tuple':
                return { ...n, items: n.items.map((v) => lens(v, visible)) };
            case 'constructor':
                return {
                    ...resolveConstructor(n, types),
                    args: n.args.map((v) => lens(v, visible)),
                };
            case 'index':
                return within(lens(n.target, visible), (target) => ({
                    ...n,
                    target,
                    index: term(n.index, visible),
                }));
            case 'field': {
                const member = memberReference(n, types);
                if (member === undefined)
                    return within(lens(n.target, visible), (target) => ({ ...n, target }));
                const name = constantAt(n, visible);
                if (name !== undefined) return ofConstant(name, n);
                const { target: _, name: __, type: ___, ...position } = n;
                return { ...position, type: 'id', text: member };
            }
            case 'apply':
                return {
                    ...n,
                    fn: linear(n.fn, visible),
                    args: n.args.map((v) => term(v, visible)),
                    ...(n.method ? { method: method(n.method) } : {}),
                };
            case 'async':
                return { ...n, call: linear(n.call, visible) as AsyncCall };
            case 'aslens':
                return {
                    ...n,
                    pat: pattern(n.pat),
                    value: linear(n.value, visible),
                    body: linear(n.body, bind(visible, n.pat)),
                };
            case 'let':
                return {
                    ...n,
                    pat: pattern(n.pat),
                    value: term(n.value, visible),
                    body: lens(n.body, letScope(n, visible)),
                };
            case 'case':
                return {
                    ...n,
                    value: term(n.value, visible),
                    ...(n.matchType ? { matchType: resolveId(n.matchType, types) } : {}),
                    cases: n.cases.map((c) => lensArm(c, visible)),
                };
        }
    };
    return linear(body, scope.values) as Item;
}

/** Rewrite types in a clause, preserving its receiver variable and source positions. */
export function resolveConstraints(declaration: Decl, types: ReadonlyMap<string, string>) {
    return declaration.constraints?.map((c) => ({
        ...c,
        receiver: resolveType(c.receiver, types),
        ann: resolveType(c.ann, types),
    }));
}
