import { explainMismatch, type Reason, type Spot } from '../mismatch.ts';
import {
    coversPattern,
    coversPatterns,
    coveredConstructors,
    type CoveragePattern,
} from '../../pattern-coverage.ts';
import { sourceDomain, sourcePattern } from '../../lowering/pattern-coverage.ts';
import { caseHints, known as knownHint, payloadMatcher, type Hint } from '../hints.ts';
import { isBuiltinTypeName } from '../type-names.ts';
import type { Capabilities, DeclaredTypes } from '../capabilities.ts';
import { stronglyConnected, typeNames } from '../dependencies.ts';
import { constructorKey, typeOf, tagOf, decodeDeclarationIdentity } from '../identity.ts';
import { isLinear } from '../linear.ts';
import { nonLiteral, type LiteralValue } from '../literal-data.ts';
import { vectorImports } from '../normalize-vectors.ts';
import { alternatives } from '../ast.ts';
import type { ArmPat, Id, Linear, Pat, Term, Type, TypeDecl } from '../ast.ts';
import type { NominalDefinition } from '../nominal.ts';
import {
    TypeDiagnostic,
    NOWHERE,
    con,
    endingAt,
    printType,
    fn,
    plain,
    reads,
    mapType,
    tuple,
    type Mismatch,
    type PathStep,
    type Scheme,
    type Solver,
    type Ty,
    type FlowTy,
} from '../types.ts';
import type { AnnotationResolver, TypeScope } from './annotations.ts';
import type {
    InferContext,
    InferOptions,
    TypeDefinition,
    TypeDefinitions,
    TypeHeader,
} from './context.ts';
import { listed } from './context.ts';
import type { ImportTable } from './imports.ts';

/** The tags that mean a case of a builtin type where nothing says what they are. */
const preludeDefaults: Record<string, string> = Object.assign(Object.create(null), {
    Some: 'Option',
    None: 'Option',
});

/**
 * A checker for one field default, which has a state of its own so that it adds nothing to the
 * definition being made.
 */
export interface DefaultChecker {
    infer(ast: Linear): void;
    /** The canonical value of the function inferred, which is the default as a plain value. */
    literal(): LiteralValue;
}

/** What the nominal resolver asks of the inferencer it serves, which it never names. */
export interface NominalHost {
    /** The type `node` was checked at, if it has been. */
    valueType(node: object): Ty | undefined;
    /** The fields that construction at `node` filled from their defaults. */
    recordDefaults(node: Term): readonly { name: string; value: LiteralValue }[];
    /** The type each node was checked at, which may be a lens or a read. */
    nodeType(node: object): FlowTy | undefined;
    /** Run `check` once every type is known. */
    defer(check: () => void): void;
    /** The type of the constructor `name` at `node`, with fresh variables. */
    instantiate(name: string, scheme: Scheme, node: object, constructor: boolean): Ty;
    /** `value` held to the kind that `expected` says, if it may be. */
    fitKind(value: Ty, expected: Ty | undefined): Ty;
    /** Do `work`, and if two types turn out to differ, say why they had to match. */
    matching<T>(why: (mismatch: Mismatch) => Reason | undefined, work: () => T): T;
    /** A fresh checker over these types and constructors, for one field default. */
    defaultChecker(declared: DeclaredTypes, capabilities: Capabilities): DefaultChecker;
}

/**
 * Declared types, aliases and constructors. It owns the tables that say what each name stands
 * for, and the record of which constructor each node turned out to use.
 */
export class NominalResolver implements TypeScope {
    private readonly solver: Solver;
    private readonly options: InferOptions;
    /**
     * The types declared so far. A group's own declarations extend it while they resolve, so
     * what reads it must read it live.
     */
    typeDefinitions: ReadonlyMap<string, TypeDefinition | TypeHeader>;
    /** The finished definitions, for what reads whole types. */
    readonly declared: TypeDefinitions;
    /** Every constructor of every nominal type declared so far, by its type and tag. */
    readonly constructors: ImportTable;
    /**
     * The constructor each node that builds or matches a nominal type has turned out to use.
     * A node that is a case of a structural union is there too, with none.
     */
    readonly resolved = new WeakMap<object, string | undefined>();
    /**
     * The nominal record an explicit `Name.{...}` wrapper builds. Its inner record fills the
     * type's defaults itself; the wrapper constructor is recorded on the outer node only.
     */
    readonly recordNominal = new WeakMap<object, string>();
    /**
     * The type a match prefix names, or the type a bare pattern means based on sibling arms:
     * the one a qualified arm names, or the prelude's for a `Some` or `None`.
     */
    readonly patternHints = new WeakMap<object, { type: string; tag?: string; prefix?: Id }>();
    constructor(
        private readonly context: InferContext,
        private readonly host: NominalHost,
        private readonly annotationsOf: () => AnnotationResolver,
        typeDefinitions: TypeDefinitions,
        constructors: ImportTable,
        /** What is known of the types in scope before any that are being declared. */
        private readonly capabilities: () => Capabilities,
        /** Where each type was declared, by `type X`. */
        private readonly declarations: Map<string, Spot>,
    ) {
        this.solver = context.solver;
        this.options = context.options;
        this.typeDefinitions = typeDefinitions;
        this.declared = typeDefinitions;
        this.constructors = constructors;
    }
    private get annotations(): AnnotationResolver {
        return this.annotationsOf();
    }
    declaredLinear = (name: string): boolean => {
        const definition = this.typeDefinitions.get(name);
        return !!definition && definition.kind !== 'alias' && !!definition.linear;
    };
    /**
     * Validate declarations that may refer to each other, against themselves and the
     * definitions already in scope. Each is known by its header while the others resolve,
     * and nothing is returned unless all of them hold.
     */
    typeDeclarations(nodes: readonly TypeDecl[]): {
        definitions: Map<string, TypeDefinition>;
        constructors: Map<string, Scheme>;
        /** Of these types and of every other in scope. */
        capabilities: Capabilities;
    } {
        const previous = this.typeDefinitions;
        const reserved = new Map(previous);
        const headers = nodes.map((node) => {
            const header = this.reserveType(node, reserved);
            reserved.set(
                node.name.text,
                node.type === 'nominal'
                    ? {
                          kind: 'header',
                          params: [...header.params.keys()],
                          ...(node.linear ? { linear: true } : {}),
                          ...(node.opaque ? { opaque: true } : {}),
                          ...(node.resource ? { resource: true } : {}),
                          ...(node.deriveEq ? { deriveEq: node.deriveEq } : {}),
                          ...(node.deriveSchema ? { deriveSchema: node.deriveSchema } : {}),
                      }
                    : {
                          kind: 'alias',
                          params: [...header.params.keys()],
                          body: node.alias,
                          ...(node.effectId
                              ? {
                                    effectId: node.effectId,
                                    effectLocation: {
                                        sourceId: decodeDeclarationIdentity(node.effectId)!
                                            .sourceId,
                                        loc: node.loc,
                                    },
                                }
                              : {}),
                      },
            );
            return header;
        });
        // Every expansion below then ends: at a type of its own, or at a type with no alias.
        this.refuseRecursiveAliases(nodes);
        this.typeDefinitions = reserved;
        try {
            const definitions = new Map<string, TypeDefinition>();
            const nominals: {
                node: TypeDecl & { type: 'nominal' };
                params: Map<string, Ty>;
                backing: Ty;
                loc: number;
                defaults: { name: string; type: Type; value: Linear }[];
            }[] = [];
            for (const { node, params } of headers) {
                if (node.type !== 'nominal') {
                    this.annotations.annotation(node.alias, params, true);
                    definitions.set(node.name.text, {
                        kind: 'alias',
                        params: [...params.keys()],
                        body: node.alias,
                        ...(node.effectId
                            ? {
                                  effectId: node.effectId,
                                  effectLocation: {
                                      sourceId: decodeDeclarationIdentity(node.effectId)!.sourceId,
                                      loc: node.loc,
                                  },
                              }
                            : {}),
                    });
                    continue;
                }
                // Nothing here has needs to infer, so a bare arrow needs nothing.
                this.annotations.inferOmitted = false;
                const loc = node.backing.loc ?? node.loc;
                // The fields whose defaults this declaration carries. They belong to the
                // nominal type rather than the backing record, so the backing keeps none.
                const defaults =
                    node.backing.type === 'record'
                        ? node.backing.fields.flatMap((f) =>
                              'name' in f && f.default !== undefined
                                  ? [{ name: f.name, type: f.type, value: f.default }]
                                  : [],
                          )
                        : [];
                if (defaults.length) {
                    const [first] = defaults;
                    if (node.args?.length)
                        this.context.error(
                            'default-generic',
                            first!.value.loc,
                            `A parameterized type cannot declare a field default: \`${node.name.text}\` would need to substitute its parameters into it`,
                        );
                    if (node.linear)
                        this.context.error(
                            'default-linear',
                            first!.value.loc,
                            'A linear type cannot declare a field default: building its value from that literal again would duplicate it',
                        );
                    if (node.backing.type === 'record' && node.backing.rest)
                        this.context.error(
                            'default-position',
                            first!.value.loc,
                            'A field default is not allowed in an open record, whose fields are not all known',
                        );
                }
                // The backing's own record drops the defaults, which are checked below.
                const backingType =
                    node.backing.type === 'record'
                        ? {
                              ...node.backing,
                              fields: node.backing.fields.map((f) => ({
                                  ...f,
                                  default: undefined,
                              })),
                          }
                        : node.backing;
                const backing = this.annotations.valueAnnotation(backingType, params, true);
                this.requireClosed(backing, loc, 'A nominal type');
                nominals.push({ node, params, backing, loc, defaults });
                this.annotations.inferOmitted = true;
            }
            this.requireUniform(nominals);
            const constructors = new Map<string, Scheme>();
            for (const { node, params, backing } of nominals) {
                const name = node.name.text;
                definitions.set(name, this.nominalDefinition(node, params, backing, constructors));
            }
            let whole: Required<DeclaredTypes> | undefined;
            /** Every type and constructor in scope, with those of the group. */
            const everything = () =>
                (whole ??= {
                    types: new Map<string, TypeDefinition | TypeHeader>([
                        ...reserved,
                        ...definitions,
                    ]),
                    constructors: new Map([...this.constructors.published, ...constructors]),
                });
            const capabilities = this.capabilities().extended(
                { types: definitions, constructors },
                everything,
            );
            // Defaults are checked once, with every type and constructor of the group known.
            for (const { node, backing, defaults } of nominals) {
                if (!defaults.length) continue;
                const definition = definitions.get(node.name.text);
                if (definition?.kind !== 'nominal') continue;
                const record = this.solver.prune(backing);
                const checked: Record<string, LiteralValue> = {};
                for (const field of defaults) {
                    const fieldType =
                        record.tag === 'record'
                            ? record.fields.find((f) => f.name === field.name)?.type
                            : undefined;
                    if (
                        fieldType &&
                        isLinear(fieldType, (name) => {
                            const found = everything().types.get(name);
                            return found !== undefined && found.kind !== 'alias' && !!found.linear;
                        })
                    )
                        throw new TypeDiagnostic(
                            'default-literal',
                            field.value.loc,
                            `The default for field \`${field.name}\` cannot be literal data: its type is linear, so the same value could not be built again`,
                        );
                    const problem = nonLiteral(field.value);
                    if (problem) {
                        const error = new TypeDiagnostic(
                            'default-literal',
                            problem.node.loc,
                            `The default for field \`${field.name}\` must be literal data, but ${problem.reason}`,
                        );
                        error.end = (problem.node as { end?: number }).end;
                        error.help.push(
                            'write a value such as a number, string, or constructor of literals',
                        );
                        throw error;
                    }
                    checked[field.name] = this.checkedDefault(
                        field.name,
                        field.value,
                        field.type,
                        everything(),
                        capabilities,
                    );
                }
                definition.defaults = checked;
            }
            for (const { node } of nominals)
                if (node.deriveEq && capabilities.get(node.name.text)?.equalityImpossible)
                    this.context.error(
                        'impossible-derive',
                        node.deriveEq.loc,
                        'Cannot derive eq: the backing contains functions or opaque data without derived equality',
                    );
            this.refuseLinearResults(capabilities);
            return { definitions, constructors, capabilities };
        } finally {
            this.typeDefinitions = previous;
            this.annotations.inferOmitted = true;
        }
    }
    /** Expand an already checked alias in its defining scope, including unused parameters. */
    aliasBody(name: string): FlowTy {
        const definition = this.typeDefinitions.get(name);
        if (!definition || definition.kind !== 'alias') throw Error(`Not an alias: ${name}`);
        const params = new Map(definition.params.map((param) => [param, this.solver.fresh()]));
        return this.expandAlias(definition, params);
    }
    expandAlias(definition: TypeDefinition & { kind: 'alias' }, params: Map<string, Ty>): FlowTy {
        const previous = this.annotations.resolvingAlias;
        this.annotations.resolvingAlias = true;
        try {
            return this.annotations.annotation(definition.body, params, true);
        } finally {
            this.annotations.resolvingAlias = previous;
        }
    }

    /** Check what a declaration says of itself, before anything it refers to is read. */
    private reserveType(
        node: TypeDecl,
        reserved: ReadonlyMap<string, unknown>,
    ): { node: TypeDecl; params: Map<string, Ty> } {
        const name = node.name.text;
        if (isBuiltinTypeName(name) || reserved.has(name))
            this.context.error(
                'duplicate-type',
                node.name.loc,
                `Type ${name} already exists`,
                this.context.labelled(this.declarations.get(`type ${name}`), 'it is declared here'),
            );
        this.declarations.set(`type ${name}`, node.name);
        const params = new Map<string, Ty>();
        for (const arg of node.args ?? []) {
            if (params.has(arg.text))
                this.context.error(
                    'duplicate-type-parameter',
                    arg.loc,
                    `Duplicate type parameter ${arg.text}`,
                    this.context.labelled(
                        node.args!.find((a) => a.text === arg.text),
                        'it is first here',
                    ),
                );
            params.set(arg.text, this.solver.fresh());
        }
        if (
            node.type === 'nominal' &&
            !/^[A-Z]/.test(decodeDeclarationIdentity(name)?.path[0] ?? name)
        )
            this.context.error(
                'type-name-case',
                node.name.loc,
                `The name of a nominal type starts with a capital letter, since \`${name}.\` would be read as a field of \`${name}\``,
            );
        return { node, params };
    }
    /** An alias stands for what it is written as, so it cannot be written in terms of itself. */
    private refuseRecursiveAliases(nodes: readonly TypeDecl[]): void {
        const aliases = nodes.flatMap((n) => (n.type === 'type-alias' ? [n] : []));
        const index = new Map(aliases.map((n, i) => [n.name.text, i]));
        const edges = aliases.map((node) => {
            const written: string[] = [];
            typeNames(node.alias, written);
            return written.flatMap((name) => (index.has(name) ? [index.get(name)!] : []));
        });
        for (const members of stronglyConnected(aliases.length, (i) => edges[i]!)) {
            const [first] = members;
            if (members.length === 1 && !edges[first!]!.includes(first!)) continue;
            // The shortest way from the first member back to itself.
            const from = new Map<number, number>();
            const queue = [first!];
            for (let at = 0; at < queue.length && !from.has(first!); at++)
                for (const to of edges[queue[at]!]!)
                    if (!from.has(to)) {
                        from.set(to, queue[at]!);
                        queue.push(to);
                    }
            const cycle = [first!];
            for (let at = from.get(first!)!; at !== first; at = from.get(at)!) cycle.unshift(at);
            cycle.unshift(first!);
            const shown = cycle.map((i) => aliases[i]!.name.text).join(' -> ');
            this.context.error(
                'recursive-alias',
                aliases[first!]!.name.loc,
                `A type alias cannot expand to itself: ${shown}. Declare one of them as a nominal type with \`type Name = ...\``,
                ...cycle.slice(1, -1).map((i) => ({
                    at: aliases[i]!.name as Spot,
                    label: 'which goes through this',
                })),
            );
        }
    }

    /** Nothing a declaration holds may be open: every value of it must have one layout. */
    private requireClosed(type: Ty, loc: number, holder: string): void {
        mapType(type, (t) => {
            if (t.tag === 'fn' && t.throws) {
                const thrown = this.solver.prune(t.throws);
                if (thrown.tag === 'record' && thrown.rest)
                    this.context.error(
                        'open-throws-in-union',
                        loc,
                        `A function that ${holder[0]!.toLowerCase()}${holder.slice(
                            1,
                        )} holds may throw listed errors or a type parameter, not both yet`,
                    );
            }
            if (t.tag === 'union') {
                const row = this.solver.prune(t.row);
                // A parameter stands for a whole union, and prints as one.
                if (row.tag !== 'record' || row.rest)
                    this.context.error(
                        'open-union-in-union',
                        loc,
                        `${holder} cannot hold an open structural union yet; make the whole union a type parameter`,
                    );
            }
            if (t.tag === 'record' && t.rest)
                this.context.error(
                    'open-record-in-union',
                    loc,
                    `${holder} cannot hold an open record yet; make the whole record a type parameter`,
                );
            return undefined;
        });
    }

    /**
     * Check one field default as a value of `field`, and canonicalize it to plain data. It is
     * checked in a checker of its own, so that it adds nothing to the definition being made.
     */
    private checkedDefault(
        name: string,
        value: Linear,
        field: Type,
        declared: DeclaredTypes,
        capabilities: Capabilities,
    ): LiteralValue {
        const checker = this.host.defaultChecker(declared, capabilities);
        try {
            checker.infer({
                type: 'fn',
                args: [],
                ann: field,
                body: value,
                loc: value.loc,
            });
        } catch (error) {
            // A mismatch is still at the value, but the field is why it had to match.
            if (error instanceof TypeDiagnostic && error.code === 'type-mismatch')
                error.message = error.message.replace(
                    /^the result of this function/,
                    `the default for field \`${name}\``,
                );
            throw error;
        }
        return checker.literal();
    }

    /** The value tree of a checked default, whose leaves are literals and constructors. */
    canonicalLiteral(node: Term): LiteralValue {
        switch (node.type) {
            case 'bool':
                return { kind: 'bool', value: node.value };
            case 'char':
                return { kind: 'char', value: node.value };
            case 'string':
                return { kind: 'string', value: node.head };
            case 'number': {
                if (node.int === undefined) return { kind: 'float', value: node.value };
                const type = this.host.valueType(node);
                const found = type && this.solver.resolve(type);
                const scalar = found?.tag === 'con' ? found.name : 'Int';
                return scalar === 'Float'
                    ? { kind: 'float', value: Number(node.int) }
                    : { kind: 'int', text: node.int, scalar };
            }
            case 'tuple':
                return {
                    kind: 'tuple',
                    items: node.items.map((item) => this.canonicalLiteral(item)),
                };
            case 'vector':
                return {
                    kind: 'vector',
                    items: node.items.map((item) => this.canonicalLiteral(item)),
                };
            case 'record': {
                // Construction inside a default applies defaults too, so the canonical value
                // has the fields that construction filled.
                const filled = this.host.recordDefaults(node);
                const fields = node.fields
                    .map((f) => ({ name: f.name, value: this.canonicalLiteral(f.value) }))
                    .sort((a, b) => (a.name < b.name ? -1 : 1));
                for (const field of filled)
                    if (!fields.some((f) => f.name === field.name))
                        fields.push({ name: field.name, value: field.value });
                return {
                    kind: 'record',
                    fields: fields.sort((a, b) => (a.name < b.name ? -1 : 1)),
                };
            }
            case 'constructor': {
                const key = this.resolved.get(node);
                if (key === undefined)
                    return {
                        kind: 'tag',
                        name: node.name,
                        args: node.args.map((arg) => this.canonicalLiteral(arg)),
                    };
                const type = typeOf(key),
                    tag = tagOf(key);
                const args = node.args.map((arg) => this.canonicalLiteral(arg));
                if (type === 'List') {
                    if (tag === 'nil') return { kind: 'list', items: [] };
                    if (tag === 'cons' && args[1]?.kind === 'list')
                        return { kind: 'list', items: [args[0]!, ...args[1].items] };
                }
                if (type === 'Option')
                    return { kind: 'option', value: tag === 'Some' ? args[0]! : null };
                return { kind: 'constructor', type, tag, args };
            }
            // A vector literal normalizes to the runtime's empty and push calls.
            case 'apply': {
                const callee = node.fn.type === 'id' ? node.fn.text : undefined;
                if (callee === vectorImports.empty) return { kind: 'vector', items: [] };
                const [base, item] = node.args;
                if (
                    callee === vectorImports.push &&
                    base?.type !== 'lens' &&
                    item?.type !== 'lens'
                ) {
                    const vector = this.canonicalLiteral(base);
                    if (vector.kind === 'vector')
                        return {
                            kind: 'vector',
                            items: [...vector.items, this.canonicalLiteral(item)],
                        };
                }
                throw new Error('A checked default is not literal data');
            }
            default:
                throw new Error('A checked default is not literal data');
        }
    }

    /** \`type Name = Backing\`, once every type in its backing type is known. */
    private nominalDefinition(
        node: TypeDecl & { type: 'nominal' },
        params: Map<string, Ty>,
        backing: Ty,
        constructors: Map<string, Scheme>,
    ): NominalDefinition {
        const name = node.name.text;
        // Reading the backing type takes fresh effect variables that say what these do.
        const held = this.solver.generalize(backing);
        const definition: NominalDefinition = {
            kind: 'nominal',
            ...(held.effects ? { effects: held.effects } : {}),
            params: [...params.keys()],
            ...(node.linear ? { linear: true } : {}),
            ...(node.opaque ? { opaque: true } : {}),
            ...(node.resource ? { resource: true } : {}),
            ...(node.deriveEq ? { deriveEq: node.deriveEq } : {}),
            ...(node.deriveSchema ? { deriveSchema: node.deriveSchema } : {}),
            quantified: [...params.values()].map((t) => (t as Ty & { tag: 'meta' }).id),
            backing: held.effects ? held.body : this.solver.resolve(backing),
            cases: [],
        };
        const found = this.solver.prune(backing);
        const result = plain(con(name, ...params.values()));
        const declare = (tag: string, args: Ty[]) =>
            constructors.set(
                constructorKey(name, tag),
                this.solver.generalize(fn(args.map(reads), result)),
            );
        if (found.tag !== 'union') {
            definition.wraps = true;
            definition.cases = [name];
            declare(name, [backing]);
        } else {
            const row = this.solver.prune(found.row);
            if (row.tag !== 'record') throw Error('Checked backing union is not closed');
            definition.cases = this.declaredOrder(node.backing);
            for (const tag of definition.cases) {
                const payload = this.solver.prune(row.fields.find((f) => f.name === tag)!.type);
                if (payload.tag !== 'tuple') throw new Error(`Case ${tag} lacks its arguments`);
                declare(tag, payload.items);
            }
        }
        return definition;
    }

    /**
     * Types that refer back to each other, once aliases are expanded, pass their parameters
     * on unchanged and in order: otherwise one would need a new layout at every depth.
     */
    private requireUniform(
        nominals: readonly {
            node: TypeDecl;
            params: Map<string, Ty>;
            backing: Ty;
            loc: number;
        }[],
    ): void {
        const index = new Map(nominals.map((n, i) => [n.node.name.text, i]));
        const mentions = nominals.map(({ backing }) => {
            const found: (Ty & { tag: 'con' })[] = [];
            mapType(this.solver.resolve(backing), (t) => {
                if (t.tag === 'con' && index.has(t.name)) found.push(t);
                return undefined;
            });
            return found;
        });
        const components = stronglyConnected(nominals.length, (i) =>
            mentions[i]!.map((t) => index.get(t.name)!),
        );
        const component = new Map(components.flatMap((c, at) => c.map((i) => [i, at] as const)));
        nominals.forEach(({ node, params, loc }, source) => {
            const quantified = [...params.values()].map((t) => (t as Ty & { tag: 'meta' }).id);
            for (const t of mentions[source]!) {
                const target = index.get(t.name)!;
                if (component.get(target) !== component.get(source)) continue;
                if (
                    t.args.length === quantified.length &&
                    t.args.every((a, i) => a.tag === 'meta' && a.id === quantified[i])
                )
                    continue;
                const name = node.name.text;
                this.context.error(
                    'changing-type-recursion',
                    loc,
                    target === source
                        ? `${name} can only mention itself with its own parameters, unchanged and in order`
                        : `${name} and ${t.name} refer to each other, so ${name} can only mention ${t.name} with its own parameters, all of them, unchanged and in order`,
                );
            }
        });
    }

    /**
     * The tags of a union in the order they are written, an alias or a spliced union in it
     * counting where it is named.
     */
    private declaredOrder(type: Type): string[] {
        if (type.type === 'union')
            return [
                ...type.cases.map((c) => c.name),
                ...(type.rest ? this.declaredOrder(type.rest) : []),
            ];
        const name = type.type === 'id' ? type.text : type.type === 'constr' ? type.name.text : '';
        const alias = this.typeDefinitions.get(name) ?? this.options.aliasDefinitions?.get(name);
        return alias?.kind === 'alias' ? this.declaredOrder(alias.body) : [];
    }

    /**
     * Check what the written types of a declaration require, which nothing else will. A type
     * parameter is checked where a value of it is made.
     */
    private refuseLinearResults(capabilities: Capabilities): void {
        this.solver.finishBounds(
            { quantified: [], body: tuple() },
            new Map(),
            capabilities,
            this.declaredLinear,
        );
    }
    /**
     * Rebuild a case a borrowed match took apart. The value goes back with the type it had,
     * the other cases of an open union included, so what the case holds keeps its types.
     */
    restoreCase(name: string, args: Ty[], type: Ty, loc: number): Ty {
        const matched = this.solver.prune(type);
        const row = matched.tag === 'union' && this.solver.prune(matched.row);
        const payload =
            row && row.tag === 'record'
                ? this.solver.prune(row.fields.find((f) => f.name === name)!.type)
                : undefined;
        if (payload?.tag !== 'tuple') throw new Error(`Rebuilt case ${name} was never matched`);
        args.forEach((a, i) => {
            try {
                this.solver.unify(payload.items[i]!, a, loc);
            } catch (e) {
                explainMismatch(this.solver, e, () => ({
                    subject: 'what the case holds',
                    expected: 0,
                    sentence: (held, put) => `it holds \`${held}\`, and would hold \`${put}\``,
                }));
                if (e instanceof TypeDiagnostic && e.code === 'type-mismatch')
                    this.context.error(
                        'union-borrow-retype',
                        loc,
                        `A borrowed match cannot change the types a case of a structural union holds, and this changes ${name}: ${e.message}`,
                    );
                throw e;
            }
        });
        return type;
    }
    /**
     * The declared constructor that `node`, which writes the tag `name`, builds or matches.
     * Without one it is a case of a structural union.
     */
    constructorFor(
        node: { of?: Id; loc?: number; tagAt?: Spot; wrapper?: true },
        name: string,
        /** What is already known of the type the node builds or matches. */
        expected?: Hint,
    ): string | undefined {
        // The first to ask knows what is expected there, so what it decides stands.
        if (this.resolved.has(node)) return this.resolved.get(node);
        const prefix = this.patternHints.get(node)?.prefix;
        // List syntax always means List, even at the root of a prefixed match.
        const key =
            prefix && !node.wrapper && (node.of || (name !== 'nil' && name !== 'cons'))
                ? this.prefixedCase(prefix, node, name)
                : node.of
                  ? this.qualified(node.of, name, !!node.wrapper)
                  : this.bare(node, name, expected);
        this.resolved.set(node, key);
        return key;
    }
    /**
     * A tag written without a type. It belongs to the nominal type that is already expected, or
     * that another arm of the same match names. Otherwise it is structural, apart from the
     * prelude's `Some` and `None`.
     */
    private bare(node: { loc?: number }, name: string, expected: Hint): string | undefined {
        this.requireRepresentation(knownHint(this.solver, expected), node.loc ?? NOWHERE);
        this.requireRepresentation(this.patternHints.get(node)?.type, node.loc ?? NOWHERE);
        // List syntax, which `[]`, `[x]` and `[x, ...rest]` are, always means `List`.
        if (name === 'nil' || name === 'cons') return constructorKey('List', name);
        const context = knownHint(this.solver, expected);
        const hint = context
            ? context.tag === 'con' && this.nominalUnion(context.name)
                ? { type: context.name }
                : undefined
            : this.patternHints.get(node);
        if (hint) {
            const key = constructorKey(hint.type, name);
            if (this.constructors.has(key)) return key;
            return this.missingCase(hint.type, name, node.loc ?? NOWHERE, hint.tag);
        }
        if (context) return undefined;
        // With nothing to say what they are, these are an `Option`'s.
        const fallback = constructorKey(preludeDefaults[name] ?? '', name);
        return this.constructors.has(fallback) ? fallback : undefined;
    }
    /**
     * Imported opaque identities are abstract in the source view. Full definitions only
     * enter inference in their declaring file; compiler layout metadata never grants access.
     */
    requireRepresentation(type: Ty | string | undefined, loc: number): void {
        const t = typeof type === 'string' ? con(type) : type && this.solver.shape(type);
        if (t?.tag !== 'con') return;
        const definition = this.typeDefinitions.get(t.name);
        if (definition?.kind !== 'abstract') return;
        const error = new TypeDiagnostic(
            'opaque-representation',
            loc,
            `The representation of opaque type ${t.name} is private to its declaring module`,
        );
        if (definition.declaration)
            error.related.push({
                ...definition.declaration,
                label: 'opaque type declared here',
                hideSource: true,
            });
        throw error;
    }
    nominalRecord(name: string): NominalDefinition | undefined {
        const definition = this.typeDefinitions.get(name);
        return definition?.kind === 'nominal' &&
            definition.wraps &&
            definition.backing.tag === 'record'
            ? definition
            : undefined;
    }
    /**
     * The nominal type over a record that a record written at \`node\` belongs to, if it is
     * already expected there or another arm of the match names it.
     */
    recordType(node: { loc?: number }, expected: Hint): string | undefined {
        const context = knownHint(this.solver, expected);
        const name = context
            ? context.tag === 'con'
                ? context.name
                : undefined
            : this.patternHints.get(node)?.type;
        this.requireRepresentation(name, node.loc ?? NOWHERE);
        return name !== undefined && this.nominalRecord(name) ? name : undefined;
    }
    /**
     * A record built with a spread cannot yet lean on defaults: the spread's field set has
     * to be statically known for that. Refuse only a defaulted field the expression neither
     * writes nor certainly receives from a closed spread.
     */
    refuseSpreadDefaults(n: Linear & { type: 'constructor' }): void {
        if (!(n as { wrapper?: true }).wrapper) return;
        const key = this.resolved.get(n);
        const name = key ? typeOf(key) : undefined;
        const definition = name ? this.typeDefinitions.get(name) : undefined;
        if (definition?.kind !== 'nominal' || !definition.defaults) return;
        const update = n.args.find((arg) => arg.type === 'update');
        if (update?.type !== 'update') return;
        const provided = new Set<string>();
        for (const item of update.items)
            if (item.kind === 'field' && item.name) provided.add(item.name);
        const type = this.host.valueType(update);
        const record = type && this.solver.prune(type);
        if (record?.tag === 'record') for (const f of record.fields) provided.add(f.name);
        const missing = Object.keys(definition.defaults).filter((field) => !provided.has(field));
        if (!missing.length) return;
        this.context.error(
            'default-spread',
            update.loc,
            `A record built with \`...\` cannot rely on field defaults yet; give ${listed(
                missing.map((field) => `\`${field}\``),
                'and',
            )} explicitly`,
        );
    }
    nominalUnion(name: string): NominalDefinition | undefined {
        const definition = this.typeDefinitions.get(name);
        return definition?.kind === 'nominal' && !definition.wraps ? definition : undefined;
    }
    /** The visible nominal union named by a match prefix, with fresh arguments for this match. */
    matchType(prefix: Id): Ty {
        try {
            this.requireRepresentation(prefix.text, prefix.loc);
            const definition = this.nominalUnion(prefix.text);
            if (definition)
                return con(prefix.text, ...definition.params.map(() => this.solver.fresh()));
            if (this.typeDefinitions.has(prefix.text) || isBuiltinTypeName(prefix.text))
                return this.context.error(
                    'not-nominal',
                    prefix.loc,
                    `A match prefix must name a type declared over a union with \`=\`, found ${prefix.text}`,
                );
            return this.context.error(
                'unknown-type',
                prefix.loc,
                `Unknown type ${prefix.text}${this.context.meant(prefix.text, this.typeDefinitions.keys())}`,
            );
        } catch (e) {
            throw endingAt(e, prefix);
        }
    }
    /** The cases of the nominal type `type` in the order they were declared, if it is one. */
    /**
     * Which fields of the constructor `key` are declared as the type it builds. Only the
     * declaration says so: a field that is a type variable is not one, whatever it stands for.
     */
    recursiveFields(key: string | undefined): boolean[] {
        const body = key && this.constructors.get(key)?.scheme.body;
        if (!key || !body || body.tag !== 'fn' || this.casesOf(typeOf(key)).length < 2) return [];
        const result = body.result.tag === 'plain' ? body.result.value : undefined;
        return body.args.map(
            (a) =>
                a.tag === 'plain' &&
                a.value.tag === 'con' &&
                result?.tag === 'con' &&
                a.value.name === result.name,
        );
    }
    casesOf(type: string): string[] {
        const definition = this.typeDefinitions.get(type);
        return definition?.kind === 'nominal'
            ? definition.cases.filter((tag) => this.constructors.has(constructorKey(type, tag)))
            : [];
    }
    /** A root case constrained by the explicit prefix, which was already resolved and checked. */
    private prefixedCase(prefix: Id, node: { loc?: number; tagAt?: Spot }, name: string): string {
        const key = constructorKey(prefix.text, name);
        if (this.constructors.has(key)) return key;
        const loc = node.loc ?? NOWHERE;
        const at = node.tagAt ?? { loc, end: loc + name.length };
        try {
            return this.missingCase(prefix.text, name, at.loc, undefined, prefix);
        } catch (e) {
            throw endingAt(e, at);
        }
    }
    /** `byDefault` is the tag whose prelude default is why `type` was expected. */
    private missingCase(
        type: string,
        name: string,
        loc: number,
        byDefault?: string,
        prefix?: Id,
    ): never {
        const tags = this.casesOf(type);
        return this.context.error(
            'unknown-constructor',
            loc,
            `${type} has no case ${name}; it has ${tags.length ? tags.join(', ') : 'no cases'}${this.context.meant(name, tags)}${
                byDefault
                    ? `. The bare \`${byDefault}\` of another arm makes this a match on an \`${type}\`; a signature can say it is something else`
                    : ''
            }`,
            this.context.labelled(prefix, 'the match type is named here'),
        );
    }
    /**
     * Before any arm of a match is checked: where one pattern names the type matched there,
     * the bare patterns at the same position mean its cases. Each position is judged apart
     * from the others.
     */
    hintPatterns(patterns: (Pat | undefined)[], prefix?: Id): void {
        let at = patterns.map((p) => (p?.type === 'lens' || p?.type === 'others' ? p.inner : p));
        const constructors = at.flatMap((p) => (p?.type === 'constructor' ? [p] : []));
        let named = prefix;
        for (const { of } of constructors) {
            if (!of) continue;
            if (named && named.text !== of.text) {
                const other = prefix
                    ? `the match prefix names ${prefix.text}`
                    : `another arm of the match names ${named.text} for the same value`;
                try {
                    this.context.error(
                        'conflicting-qualified',
                        of.loc,
                        `This pattern names ${of.text}, but ${other}`,
                        {
                            at: named,
                            label: prefix
                                ? 'the match type is named here'
                                : `${named.text} is named here`,
                        },
                    );
                } catch (e) {
                    throw prefix ? endingAt(e, of) : e;
                }
            }
            named = prefix ?? of;
        }
        // A match whose only hint is a `None` arm is a match on an `Option`.
        const byDefault = constructors.find((p) => preludeDefaults[p.name] !== undefined)?.name;
        const hint = named
            ? { type: named.text, prefix }
            : byDefault !== undefined && this.casesOf(preludeDefaults[byDefault]!).length
              ? { type: preludeDefaults[byDefault]!, tag: byDefault }
              : undefined;
        if (hint)
            for (const p of at)
                if (
                    (p?.type === 'constructor' && (prefix || !p.of)) ||
                    (p?.type === 'record' && !prefix)
                )
                    this.patternHints.set(p, hint);
        at = at.map((p) => this.wrappedPattern(p));
        const cases = at.flatMap((p) => (p?.type === 'constructor' ? [p] : []));
        for (const name of new Set(cases.map((p) => p.name))) {
            const same = cases.filter((p) => p.name === name);
            const arity = Math.max(...same.map((p) => p.args.length));
            for (let i = 0; i < arity; i++) this.hintPatterns(same.map((p) => p.args[i]));
        }
        const tuples = at.flatMap((p) => (p?.type === 'tuple' ? [p] : []));
        const width = Math.max(0, ...tuples.map((p) => p.items.length));
        for (let i = 0; i < width; i++) this.hintPatterns(tuples.map((p) => p.items[i]));
        const records = at.flatMap((p) => (p?.type === 'record' ? [p] : []));
        for (const name of new Set(records.flatMap((p) => p.fields.map((f) => f.name))))
            this.hintPatterns(records.map((p) => p.fields.find((f) => f.name === name)?.pat));
    }
    /** How a value of the nominal type `type` is built and matched. */
    private writtenAs(type: string, wraps: boolean): string {
        return wraps
            ? `${type} wraps one value, so it is written \`${type}.(x)\`, or \`${type}.{...}\` for a record`
            : `${type} is built from its cases, as in \`${type}.${this.casesOf(type)[0]}\``;
    }
    /** `Color.Red`: the case `Red` of the type `Color`. */
    private qualified(of: Id, name: string, wrapper: boolean): string {
        // `G.Id(x)` reads as a case of `G`, where it has none, but `G.Id` may be a type.
        this.requireRepresentation(of.text, of.loc);
        const full = `${of.text}.${name}`;
        this.requireRepresentation(full, of.loc);
        const nested = this.typeDefinitions.get(full);
        if (
            !wrapper &&
            nested?.kind === 'nominal' &&
            !this.constructors.has(constructorKey(of.text, name))
        )
            this.context.error('wrapper-form', of.loc, this.writtenAs(full, !!nested.wraps));
        const definition = this.typeDefinitions.get(of.text);
        const wraps = definition?.kind === 'nominal' && !!definition.wraps;
        if (definition?.kind === 'nominal' && wrapper !== wraps)
            this.context.error('wrapper-form', of.loc, this.writtenAs(of.text, wraps));
        if (definition?.kind === 'alias')
            this.context.error(
                'not-nominal',
                of.loc,
                `${of.text} is an alias, so its cases are written without it; declare it with \`type ${of.text} = ...\` to make it a type of its own`,
            );
        const key = constructorKey(of.text, name);
        if (this.constructors.has(key)) return key;
        if (!this.casesOf(of.text).length)
            this.context.error(
                'unknown-type',
                of.loc,
                `Unknown type ${of.text}${this.context.meant(of.text, this.typeDefinitions.keys())}`,
            );
        return this.missingCase(of.text, name, of.loc);
    }
    /** What each argument of the constructor is expected to be. */
    payloadHints(
        node: { of?: Id },
        name: string,
        expected: Hint,
    ): (index: number, earlier: readonly Ty[]) => Hint {
        const key = this.constructorFor(node, name, expected);
        if (key)
            return payloadMatcher(this.solver, this.constructors.get(key)!.scheme, expected).at;
        const items = caseHints(this.solver, expected, name);
        return (index) => items?.[index];
    }
    /**
     * What an expected structural union says a case holds states the kind of any function in
     * it, as a declared constructor does.
     */
    fitPayload(node: object, name: string, args: Ty[], expected: Hint): Ty[] {
        if (this.resolved.get(node)) return args;
        const items = caseHints(this.solver, expected, name);
        return items ? args.map((a, i) => this.host.fitKind(a, items[i])) : args;
    }
    /** The bound of a written `start..end` that a mismatch in the record it makes is about. */
    private rangeBound(node: object, step: PathStep | undefined) {
        const n = node as Linear;
        if (n.type !== 'constructor' || !n.of?.invented || step?.kind !== 'field') return undefined;
        const bounds = n.args[0];
        const bound =
            bounds?.type === 'record' ? bounds.fields.find((f) => f.name === step.name) : undefined;
        const type = bound && this.host.valueType(bound.value);
        return type && { ...bound, type };
    }
    /** Returns whether `name` is declared; an undeclared one makes `result` a structural union. */
    constructorType(
        name: string,
        args: Ty[],
        result: Ty,
        loc: number,
        node: object,
        /** The other cases of a structural union, if some other type must share them. */
        rest: Ty = this.solver.fresh(),
    ): boolean {
        const key = this.constructorFor(node as { of?: Id }, name);
        if (!key) {
            // Only a capitalized name is taken as new, so a misspelled `cons` is not one.
            if (!/^[A-Z]/.test(name))
                this.context.error(
                    'unknown-constructor',
                    loc,
                    `Unknown constructor ${name}${this.context.meant(
                        name,
                        this.solver.declaredConstructors(),
                    )}`,
                );
            this.solver.unify(result, this.solver.cases([{ name, args }], rest, loc), loc);
            return false;
        }
        const instance = this.host.instantiate(key, this.constructors.get(key)!.scheme, node, true);
        const made = this.solver.prune(instance);
        const used = fn(
            args.map((a, i) => {
                const field = made.tag === 'fn' ? made.args[i] : undefined;
                return plain(
                    field?.tag === 'plain' ? this.host.fitKind(a, field.value) : a,
                    this.solver.freshMode(),
                );
            }),
            plain(result),
        ) as Ty & { tag: 'fn' };
        try {
            this.host.matching(
                ({ path }) => {
                    const step = path[0],
                        known = this.solver.prune(instance);
                    if (known.tag !== 'fn' || !step) return undefined;
                    const value = (t: FlowTy) => (t.tag === 'plain' ? t.value : t.read);
                    const bound = this.rangeBound(node, path[1]);
                    if (bound)
                        return {
                            subject: `the ${bound.name} of \`..\``,
                            expected: 0,
                            at: bound.value,
                            within: {
                                whole: [con('Int'), bound.type],
                                steps: 2,
                            },
                        };
                    if (step.kind === 'parameter')
                        return {
                            subject:
                                name === 'cons'
                                    ? ['this element of the list', 'the rest of the list'][
                                          step.index
                                      ]!
                                    : `argument ${step.index + 1} of \`${name}\``,
                            expected: 0,
                            at: (node as { args?: Spot[] }).args?.[step.index],
                            within: {
                                whole: [value(known.args[step.index]!), args[step.index]!],
                                steps: 1,
                            },
                        };
                    return {
                        subject: `\`${name}\``,
                        expected: 1,
                        sentence: (needed, made) =>
                            `\`${name}\` makes \`${made}\`, but \`${needed}\` is needed here`,
                        within: { whole: [value(known.result), result], steps: 1 },
                    };
                },
                () => this.solver.unify(instance, used, loc),
            );
        } catch (e) {
            if (e instanceof TypeDiagnostic && e.code === 'arity-mismatch' && made.tag === 'fn') {
                const count = made.args.length;
                e.message = `\`${name}\` takes ${count} argument${
                    count === 1 ? '' : 's'
                }, but is given ${args.length}`;
            }
            throw e;
        }
        return true;
    }
    /** Close inferred union shapes, then independently validate whole-pattern coverage. */
    closeMatch(patterns: (Pat | undefined)[], loc: number, caught = false): void {
        this.closeShape(patterns, loc, caught);
        if (caught) return;
        const first = patterns.find((p) => p !== undefined);
        const root = first?.type === 'lens' ? first.inner : first;
        const type = root && this.host.nodeType(root);
        if (!type) return;
        const value = type.tag === 'plain' ? type.value : type.read;
        this.host.defer(() => {
            if (
                !coversPatterns(
                    sourceDomain(value, (t) => this.solver.resolve(t), this.declared),
                    patterns.map(sourcePattern),
                )
            )
                this.context.error(
                    'non-exhaustive-match',
                    loc,
                    'These patterns do not cover every value; add a catch-all or use an irrefutable binding',
                );
        });
    }
    /**
     * Refuse a pattern among several of an arm that matches nothing its earlier ones do not, and
     * such an arm that nothing reaches, its patterns all being covered by the arms before it. One
     * that is covered while others of its arm are not is fine.
     */
    requireUseful(arms: readonly { pat: ArmPat }[], type: Ty): void {
        if (!arms.some((arm) => arm.pat.type === 'or')) return;
        this.host.defer(() => {
            const domain = sourceDomain(type, (t) => this.solver.resolve(t), this.declared);
            const before: CoveragePattern[] = [];
            for (const { pat } of arms) {
                const own = alternatives(pat).map(sourcePattern);
                if (pat.type === 'or') {
                    own.forEach((p, i) => {
                        if (coversPattern(domain, own.slice(0, i), p))
                            this.context.error(
                                'repeated-pattern',
                                pat.alternatives[i]!.loc,
                                'The patterns before this one in its arm already match everything it does',
                            );
                    });
                    if (own.every((p) => coversPattern(domain, before, p)))
                        this.context.error(
                            'unreachable-arm',
                            pat.loc,
                            'Nothing reaches this arm: the arms before it already match everything its patterns do',
                        );
                }
                before.push(...own);
            }
        });
    }
    coveredCases(type: Ty, patterns: Pat[]): Set<string> {
        return coveredConstructors(
            sourceDomain(type, (t) => this.solver.resolve(t), this.declared),
            patterns.map(sourcePattern),
        );
    }
    /** Infer each union position's accepted tags without treating that as a coverage proof. */
    private closeShape(patterns: (Pat | undefined)[], loc: number, caught = false): void {
        // What a wrapper holds is judged as the whole of its position: there is one shape.
        const at = patterns.map((p) => this.wrappedPattern(p?.type === 'lens' ? p.inner : p));
        const open =
            caught ||
            at.some((p) => !p || p.type === 'id' || p.type === 'drop' || p.type === 'others');
        const constructors = at.flatMap((p) => (p?.type === 'constructor' ? [p] : []));
        if (constructors.length) {
            const type = this.host.nodeType(constructors[0]!);
            const t = type?.tag === 'plain' && this.solver.prune(type.value);
            const handled = new Set(constructors.map((p) => p.name));
            if (!open && t && t.tag === 'union')
                this.closeUnion(t, handled, constructors[0]!.loc ?? loc);
            if (!open && t && t.tag === 'con')
                this.closeNominal(t, handled, constructors[0]!.loc ?? loc);
            for (const name of new Set(constructors.map((p) => p.name))) {
                const named = constructors.filter((p) => p.name === name);
                named[0]!.args.forEach((_, i) =>
                    this.closeShape(
                        named.map((p) => p.args[i]),
                        loc,
                        open,
                    ),
                );
            }
        }
        const tuples = at.flatMap((p) => (p?.type === 'tuple' ? [p] : []));
        tuples[0]?.items.forEach((_, i) =>
            this.closeShape(
                tuples.map((p) => p.items[i]),
                loc,
                open,
            ),
        );
        const records = at.flatMap((p) => (p?.type === 'record' ? [p] : []));
        for (const name of new Set(records.flatMap((p) => p.fields.map((f) => f.name))))
            this.closeShape(
                // A record pattern that does not name a field matches anything there.
                records.map((p) => p.fields.find((f) => f.name === name)?.pat),
                loc,
                open,
            );
    }
    /** `UserId.(p)` as `p`, and any other pattern as it is. */
    private wrappedPattern(p: Pat | undefined): Pat | undefined {
        return p?.type === 'constructor' && p.wrapper ? this.wrappedPattern(p.args[0]) : p;
    }
    /** A match on a nominal type over a union handles every case it declares. */
    private closeNominal(type: Ty & { tag: 'con' }, handled: Set<string>, loc: number): void {
        const definition = this.typeDefinitions.get(type.name);
        if (definition?.kind !== 'nominal') return;
        const missing = definition.cases.filter((c) => !handled.has(c));
        if (missing.length)
            this.context.error(
                'non-exhaustive-match',
                loc,
                `This match does not handle ${missing.join(', ')} of ${
                    type.name
                }; add an arm for it, or a catch-all`,
            );
    }
    /** Nothing handles another case of `type`, so it has no cases but those in `handled`. */
    private closeUnion(type: Ty & { tag: 'union' }, handled: Set<string>, loc: number): void {
        const shown = () => printType(this.solver.resolve(type));
        let row: Ty | undefined = this.solver.prune(type.row);
        if (row.tag === 'record') {
            const missing = row.fields.filter((f) => !handled.has(f.name)).map((f) => f.name);
            if (missing.length)
                this.context.error(
                    'non-exhaustive-match',
                    loc,
                    `This match does not handle ${missing.join(
                        ', ',
                    )} of ${shown()}; add an arm for it, or a catch-all`,
                );
            row = row.rest && this.solver.prune(row.rest);
        }
        if (row && !this.solver.closeRow(row, loc))
            this.context.error(
                'non-exhaustive-match',
                loc,
                `${shown()} may have cases this match does not handle; add a catch-all`,
            );
    }
}
