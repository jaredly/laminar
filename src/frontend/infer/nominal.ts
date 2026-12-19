import type { Spot } from '../mismatch.ts';
import { isBuiltinTypeName } from '../type-names.ts';
import { comparableUnions } from '../constraints.ts';
import { stronglyConnected, typeNames } from '../dependencies.ts';
import { constructorKey, typeOf, tagOf, decodeDeclarationIdentity } from '../identity.ts';
import { isLinear } from '../linear.ts';
import { nonLiteral, type LiteralValue } from '../literal-data.ts';
import { vectorImports } from '../normalize-vectors.ts';
import type { Linear, Term, Type, TypeDecl } from '../ast.ts';
import type { NominalDefinition } from '../nominal.ts';
import {
    TypeDiagnostic,
    con,
    fn,
    plain,
    reads,
    mapType,
    tuple,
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
    /** A fresh checker over `typeDefinitions` and `constructors`, for one field default. */
    defaultChecker(
        typeDefinitions: ReadonlyMap<string, TypeDefinition | TypeHeader>,
        constructors: Map<string, Scheme>,
    ): DefaultChecker;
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
    /** Every constructor of every nominal type, by its type and tag. */
    readonly constructors: Map<string, Scheme>;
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
     * The type whose cases each bare pattern means, going by the other arms of its match:
     * the one a qualified arm names, or the prelude's for a `Some` or `None`.
     */
    readonly patternHints = new WeakMap<object, { type: string; tag?: string }>();
    constructor(
        private readonly context: InferContext,
        private readonly host: NominalHost,
        private readonly annotationsOf: () => AnnotationResolver,
        typeDefinitions: TypeDefinitions,
        constructors: Map<string, Scheme>,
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
                this.requireClosed(backing, loc, 'A `:=` type');
                nominals.push({ node, params, backing, loc, defaults });
                this.annotations.inferOmitted = true;
            }
            this.requireUniform(nominals);
            const constructors = new Map<string, Scheme>();
            for (const { node, params, backing, loc } of nominals) {
                const name = node.name.text;
                definitions.set(
                    name,
                    this.nominalDefinition(node, params, backing, loc, constructors),
                );
            }
            // Defaults are checked once, with every type and constructor of the group known.
            const checkedTypes = new Map<string, TypeDefinition | TypeHeader>([
                ...reserved,
                ...definitions,
            ]);
            const checkedConstructors = new Map([...this.constructors, ...constructors]);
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
                            const found = checkedTypes.get(name);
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
                        checkedTypes,
                        checkedConstructors,
                    );
                }
                definition.defaults = checked;
            }
            const summaries = comparableUnions(
                [...this.constructors, ...constructors].map(([name, s]) => ({
                    definition: `constructor/${name}`,
                    type: s.body,
                })),
                this.abstractCapabilities,
                [
                    ...this.nominalIdentities,
                    ...[...definitions].map(([name, definition]) => ({
                        name,
                        ...definition,
                    })),
                ],
            );
            for (const { node } of nominals)
                if (node.deriveEq && summaries.get(node.name.text)?.equalityImpossible)
                    this.context.error(
                        'impossible-derive',
                        node.deriveEq.loc,
                        'Cannot derive eq: the backing contains functions or opaque data without derived equality',
                    );
            this.refuseLinearResults(constructors);
            return { definitions, constructors };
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

    get nominalIdentities() {
        return [...this.typeDefinitions].flatMap(([name, definition]) =>
            definition.kind !== 'alias' ? [{ name, ...definition }] : [],
        );
    }

    /** Abstract imports supply the same structural facts as their hidden constructors. */
    get abstractCapabilities() {
        return new Map(
            [...this.typeDefinitions].flatMap(([name, definition]) =>
                definition.kind === 'abstract'
                    ? [
                          [
                              name,
                              {
                                  impossible: definition.capabilities.impossible,
                                  required: new Set(definition.capabilities.required),
                                  equalityImpossible:
                                      definition.capabilities.equalityImpossible ?? true,
                                  equalityRequired:
                                      definition.capabilities.equalityRequired &&
                                      new Set(definition.capabilities.equalityRequired),
                              },
                          ] as const,
                      ]
                    : [],
            ),
        );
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
                `The name of a \`:=\` type starts with a capital letter, since \`${name}.\` would be read as a field of \`${name}\``,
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
                `A type alias cannot expand to itself: ${shown}. Declare one of them with \`:=\``,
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
        typeDefinitions: ReadonlyMap<string, TypeDefinition | TypeHeader>,
        constructors: Map<string, Scheme>,
    ): LiteralValue {
        const checker = this.host.defaultChecker(typeDefinitions, constructors);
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

    /** \`type Name := Backing\`, once every type in its backing type is known. */
    private nominalDefinition(
        node: TypeDecl & { type: 'nominal' },
        params: Map<string, Ty>,
        backing: Ty,
        loc: number,
        constructors: Map<string, Scheme>,
    ): NominalDefinition {
        const name = node.name.text;
        // Reading the backing type takes fresh effect variables that say what these do.
        const held = this.solver.generalize(backing, []);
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
                this.solver.generalize(fn(args.map(reads), result), []),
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
    private refuseLinearResults(declared: Map<string, Scheme>): void {
        this.solver.finishBounds(
            { quantified: [], body: tuple() },
            new Map(),
            comparableUnions(
                [...this.constructors, ...declared].map(([name, s]) => ({
                    definition: `constructor/${name}`,
                    type: s.body,
                })),
                this.abstractCapabilities,
                this.nominalIdentities,
            ),
            this.declaredLinear,
        );
    }
}
