import { isHostService } from '../host-services.ts';
import { verifyIR } from '../verification.ts';
import { definitionIdentity } from './identity.ts';
import type { Bound } from './constraints.ts';
import { freezeTree } from './elaborated.ts';
import {
    isTypeDecl,
    type Decl,
    type File,
    type Linear,
    type TestItem,
    type TypeDecl,
} from './ast.ts';
import { linearToExpr, type Scope } from '../decompose.ts';
import type { Expr } from '../expr.ts';
import {
    Group,
    Inferencer,
    constructorKey,
    tagOf,
    typeOf,
    type ExpressionRecovery,
    type Inference,
    type TypeDefinition,
    type TypeDefinitions,
    type TypeEnvironment,
} from './infer.ts';
import { preludeConstructors, preludeTypes } from './builtins.ts';
import type { ResolvedPlatformSelection } from '../runtime-services.ts';
import { builtinSourceBindings } from './builtin-modules.ts';
import { resolveMethod, type MethodTarget } from './methods.ts';
import { isBuiltinTypeName, isPreludeTypeName } from './type-names.ts';
import {
    TypeDiagnostic,
    Solver,
    NOWHERE,
    mapType,
    printType,
    type Scheme,
    type Ty,
} from './types.ts';
import { desugarRecords } from './desugar-records.ts';
import { literalToLinear } from './literal-data.ts';
import { verifyElaboration } from '../backend/verify-elaboration.ts';
import {
    OPENED,
    UNWRAP,
    type DefinitionId,
    type Elaboration,
    type SemanticType,
    type Step,
} from './elaborated.ts';
import type { ThrowSighting } from '../throws.ts';
import type { EffectSightings } from '../effect-sightings.ts';
import type { Spot } from './mismatch.ts';
import type { EffectEntry } from '../effects.ts';
import { importScheme } from '../core/ir-scheme.ts';
import { lowerTypedProgram, lowerTypedUnit } from '../typed-ir/lower-typed.ts';
import {
    nominalCase,
    type IRScheme,
    type IRNominalType,
    type IRUnit,
    type TypedProgram,
} from '../typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../typed-ir/verify-ir.ts';
import { pureMode, type Policy } from './mode.ts';
import { isLinear } from './linear.ts';
import { desugarPlain } from './desugar-plain.ts';
import { normalizeNeeds } from './normalize-needs.ts';
import { normalizeAssignments } from './normalize-assignments.ts';
import { checkingOrder, prepareFile } from './dependencies.ts';
import type { Names } from './impls.ts';

/** Checked metadata, separate from implementation elaborations. Names are supplied by a coordinator.
 * Visibility, imported spelling and alias closure are resolved by the module layer. */
export type CheckedInterface = {
    values: ReadonlyMap<string, { scheme: Scheme; definition: string }>;
    types: TypeDefinitions;
    constructors: ReadonlyMap<string, Scheme>;
    /** Compiler-only definitions; never installed in the source resolver. */
    implementation?: {
        types: TypeDefinitions;
        constructors: ReadonlyMap<string, Scheme>;
    };
};

export type CheckedExpression = Inference & { readonly ast: Linear };
/** A definition or expression to check, with its signature if it has one. */
export type CheckBody = { ast: Linear; declaration?: Decl };
/** A valid declared interface, sufficient to construct a trapping implementation later. */
export type RecoveredSignature = {
    id: DefinitionId;
    item: Linear & { type: 'fn' };
    declaration: Decl;
    scheme: Scheme;
};

/**
 * What checking one group of top-level definitions changed in a checker: enough for `restore` to
 * leave another checker as this one is, without checking the group again. Positions in it are
 * offsets of the file it was checked in.
 */
export type GroupDelta =
    | {
          kind: 'types';
          types: [string, TypeDefinition][];
          constructors: [string, Scheme][];
          /** Where each type was declared, by `type X`. */
          declarations: [string, Spot][];
      }
    | {
          kind: 'functions';
          /** As published: the scheme, the identity of the definition, and where it was written. */
          values: { name: string; scheme: Scheme; definition: DefinitionId; loc: number }[];
          throwSightings: [DefinitionId, ReadonlyMap<string, readonly ThrowSighting[]>][];
          /** Worked out when the group was checked, since the thunks that find them cannot be kept. */
          effectSightings: [DefinitionId, EffectSightings][];
      }
    /** A top-level expression, which gets the next number and no name. */
    | {
          kind: 'expression';
          throwSightings: [DefinitionId, ReadonlyMap<string, readonly ThrowSighting[]>][];
          effectSightings: [DefinitionId, EffectSightings][];
      }
    /** A test, checked on a copy, which changes nothing. */
    | { kind: 'test' };

/**
 * A copy of what another file declared, where its effect bounds were written no longer
 * meaning anything: offsets belong to their own file.
 */
function elsewhere<T extends object>(declared: T): T {
    const copy = structuredClone(declared);
    const { effects } = copy as { effects?: EffectEntry[] };
    for (const entry of effects ?? []) for (const limit of entry.limits) limit.loc = NOWHERE;
    return copy;
}
/** Owns persistent definition schemes. A failed check never publishes a definition. */
export class Checker {
    private environment: Map<string, Scheme>;
    /** Where each definition and type in the source was written. */
    private definedAt = new Map<string, number>();
    private declaredAt: ReadonlyMap<string, { loc: number; end?: number }> = new Map();
    /** What each type's declaration derives to build and match it, by type and tag. */
    private constructors = preludeConstructors();
    private types = new Map<string, TypeDefinition>(preludeTypes());
    private implementationTypes = new Map<string, TypeDefinition>();
    private implementationConstructors = new Map<string, Scheme>();
    private definitionIds = new Map<string, string>();
    /** Every place each checked body saw a thrown case, keyed by elaboration id. */
    private throwSightings = new Map<DefinitionId, ReadonlyMap<string, readonly ThrowSighting[]>>();
    /** The types and members of the source, whether or not they have been checked. */
    private declaredNames = {
        types: new Set<string>(),
        members: new Set<string>(),
    };
    private nextExpression = 0;
    private recovery?: ExpressionRecovery;
    private localTypes = new Set<string>();
    private localConstructors = new Set<string>();
    private checked = new WeakMap<
        CheckedExpression,
        {
            ast: Linear;
            names: string[];
            scheme: Scheme;
            definitionId: string;
            elaboration: Elaboration;
            imports: IRScheme[];
            /** Everything checked together with this, which is published together. */
            group: CheckedExpression[];
        }
    >();
    private preludeDefinitions = new Set<string>();
    readonly platformSelection?: ResolvedPlatformSelection;
    /** Short effect spellings a test platform supplies; never set by production checking. */
    readonly effectAliases?: ReadonlyMap<string, string>;
    constructor(
        environment: TypeEnvironment | undefined = undefined,
        private unitId = 'unit',
        /** Where the pure and dual languages differ; the checker consults it in later phases. */
        readonly policy: Policy = pureMode,
        readonly serviceBindings: import('../runtime-services.ts').CompilerServiceBindings = new Map(),
        selection?: ResolvedPlatformSelection,
        /** Defer mode: a top-level expression may throw beyond the entry's empty row. */
        readonly allowEntryThrows = false,
        effectAliases?: ReadonlyMap<string, string>,
        private readonly selectedByPlatform = false,
    ) {
        this.platformSelection = selection;
        this.effectAliases = effectAliases ?? selection?.effectAliases;
        // An explicit environment retains the legacy custom-native API: each supplied name
        // is its native name. Only the default prelude installs public aliases with targets.
        const bindings: Map<string, { scheme: Scheme; definition: string }> =
            environment === undefined
                ? builtinSourceBindings(policy.linearTypes)
                : new Map(
                      // Effectful services are never custom natives; they exist only as
                      // checked platform operations.
                      [...environment]
                          .filter(([name]) => !isHostService(name))
                          .map(
                              ([name, scheme]) =>
                                  [name, { scheme, definition: `native/${name}` }] as const,
                          ),
                  );
        for (const [name, binding] of this.platformSelection?.bindings ?? [])
            bindings.set(name, binding);
        for (const [name, binding] of serviceBindings) bindings.set(name, binding);
        this.preludeDefinitions = new Set([...bindings.values()].map((b) => b.definition));
        this.environment = structuredClone(
            new Map([...bindings].map(([name, { scheme }]) => [name, scheme])),
        );
        for (const [name, { definition }] of bindings) this.definitionIds.set(name, definition);
    }
    /** Whether checking happens under a platform's authority rather than a bare program. */
    private get platformSelected(): boolean {
        return (
            this.selectedByPlatform ||
            this.platformSelection !== undefined ||
            this.serviceBindings.size > 0
        );
    }
    private get spawnOperations(): ReadonlySet<string> {
        return new Set([
            ...[...this.serviceBindings]
                .filter(([name, binding]) => name === 'spawn' || binding.service === 'task.spawn')
                .map(([, binding]) => binding.definition),
            ...(this.platformSelection?.authority.bindings
                .filter((b) => b.service === 'task.spawn')
                .map((b) => b.operation) ?? []),
        ]);
    }
    get definitions(): TypeEnvironment {
        return structuredClone(this.environment);
    }

    /**
     * The member a dot call on a value of nominal type `owner` selects. `owner` is the type's
     * canonical identity; only visible bindings take part, so an imported type exposes its
     * public members and a builtin keeps its native definition. Never returns a bound method:
     * the result is the ordinary function that a qualified call names.
     */
    methodMember(owner: string, member: string, loc: number): MethodTarget {
        return resolveMethod(owner, member, loc, {
            bindings: this.environment,
            definitions: this.definitionIds,
            isType: (name) =>
                this.types.has(name) ||
                this.implementationTypes.has(name) ||
                this.declaredNames.types.has(name) ||
                isBuiltinTypeName(name) ||
                isPreludeTypeName(name),
            declaredMembers: this.declaredNames.members,
        });
    }

    /** Import checked schemes with their declaration IDs, never as native functions. */
    importInterface(checked: CheckedInterface): void {
        for (const name of checked.values.keys())
            if (this.environment.has(name)) throw this.duplicate(name, NOWHERE);
        for (const [name, value] of checked.values) {
            const scheme = elsewhere(value.scheme);
            this.environment.set(name, scheme);
            this.definitionIds.set(name, value.definition);
        }
        for (const [name, type] of checked.implementation?.types ?? [])
            this.implementationTypes.set(name, elsewhere(type));
        for (const [name, scheme] of checked.implementation?.constructors ?? [])
            this.implementationConstructors.set(name, elsewhere(scheme));
        for (const [name, type] of checked.types) this.types.set(name, elsewhere(type));
        for (const [name, scheme] of checked.constructors)
            this.constructors.set(name, elsewhere(scheme));
    }
    private effectSightings = new Map<DefinitionId, () => EffectSightings>();
    /** A snapshot of where each checked body performs effects, by elaboration id. */
    get effectSightingsSnapshot(): ReadonlyMap<DefinitionId, () => EffectSightings> {
        return new Map(this.effectSightings);
    }
    /** A snapshot of where each checked body saw its thrown cases, by elaboration id. */
    get throwSightingsSnapshot(): ReadonlyMap<
        DefinitionId,
        ReadonlyMap<string, readonly ThrowSighting[]>
    > {
        return new Map(this.throwSightings);
    }
    /** A snapshot of local declarations only. The coordinator selects the public interface. */
    get checkedInterface(): CheckedInterface {
        return structuredClone({
            values: new Map(
                [...this.environment].flatMap(([name, scheme]) => {
                    const definition = this.definitionIds.get(name)!;
                    return definition.startsWith(`${this.unitId}/definition/`)
                        ? [[name, { scheme, definition }] as const]
                        : [];
                }),
            ),
            types: new Map([...this.types].filter(([name]) => this.localTypes.has(name))),
            constructors: new Map(
                [...this.constructors].filter(([name]) => this.localConstructors.has(name)),
            ),
        });
    }

    /** Includes uninhabited types, which intentionally have no constructor import. */
    get nominalTypes(): IRNominalType[] {
        return [...new Map([...this.types, ...this.implementationTypes])].flatMap(
            ([name, definition]) =>
                definition.kind === 'nominal'
                    ? [
                          {
                              name,
                              parameters: definition.params.length,
                              cases: [...definition.cases],
                              ...(definition.linear ? { linear: true as const } : {}),
                              ...(definition.opaque ? { opaque: true as const } : {}),
                              ...(definition.resource ? { resource: true as const } : {}),
                              ...(definition.deriveEq ? { deriveEq: definition.deriveEq } : {}),
                          },
                      ]
                    : [],
        );
    }
    private constructorImports(): IRScheme[] {
        return [...new Map([...this.implementationConstructors, ...this.constructors])].map(
            ([name, scheme]) => {
                const entry = importScheme(`constructor/${name}`, scheme);
                const t = entry.type;
                if (
                    t.tag === 'fn' &&
                    t.result.tag === 'plain' &&
                    t.result.value.tag === 'con' &&
                    this.declaredLinear(t.result.value.name)
                )
                    entry.linearResult = true;
                if (t.tag === 'fn' && t.result.tag === 'plain' && t.result.value.tag === 'con') {
                    const definition =
                        this.types.get(t.result.value.name) ??
                        this.implementationTypes.get(t.result.value.name);
                    if (definition && definition.kind !== 'alias' && definition.opaque)
                        entry.opaqueResult = true;
                }
                return entry;
            },
        );
    }
    get hostedImports(): IRScheme[] {
        return this.valueImports().filter((entry) => this.hostedDefinitions.has(entry.definition));
    }
    private hostedDefinitions = new Set<string>();
    declareHosted(item: Linear & { type: 'fn' }, declaration: Decl): void {
        const signature = this.recoverSignature(item, declaration);
        // A read-only runtime borrow accepts either permission. This implicit capability
        // parameter is supplied by the selected compiler template, not a source native ID.
        const template = [...this.serviceBindings.values()].find(
            (b) => b.definition === signature.id,
        )?.scheme;
        if (template?.body.tag === 'fn' && signature.scheme.body.tag === 'fn') {
            template.body.args.forEach((expected, index) => {
                const actual =
                    signature.scheme.body.tag === 'fn'
                        ? signature.scheme.body.args[index]
                        : undefined;
                if (
                    expected.tag === 'flow' &&
                    expected.replaceable.tag === 'meta' &&
                    actual?.tag === 'flow' &&
                    actual.replaceable.tag === 'con' &&
                    actual.replaceable.name === '$replaceable'
                ) {
                    const permission = new Solver().fresh();
                    if (permission.tag !== 'meta') throw Error('Expected fresh permission');
                    actual.replaceable = permission;
                    signature.scheme.quantified.push(permission.id);
                }
            });
            if (template.callsOnce) signature.scheme.callsOnce = template.callsOnce;
            this.installSignature(signature);
        }
        this.hostedDefinitions.add(signature.id);
    }
    /** Typed-IR imports: the natives this checker started with, plus every constructor. */
    get imports(): IRScheme[] {
        return [
            ...this.valueImports().filter(
                (entry) =>
                    this.preludeDefinitions.has(entry.definition) ||
                    [...this.serviceBindings.values()].some(
                        (b) => b.definition === entry.definition,
                    ) ||
                    this.hostedDefinitions.has(entry.definition),
            ),
            ...this.constructorImports(),
        ];
    }
    /** Public aliases share one IR contract, keyed by runtime identity. */
    private valueImports(): IRScheme[] {
        return [
            ...new Map(
                [...this.environment].map(([name, scheme]) => {
                    const definition = this.definitionIds.get(name)!;
                    const entry = importScheme(definition, scheme);
                    if (
                        !this.hostedDefinitions.has(definition) &&
                        [...this.serviceBindings.values()].some(
                            (b) => b.definition === definition && !b.validated,
                        )
                    )
                        entry.serviceTemplate = true;
                    return [definition, entry];
                }),
            ).values(),
        ];
    }
    private declaredLinear = (name: string): boolean => {
        const definition = this.types.get(name) ?? this.implementationTypes.get(name);
        return !!definition && definition.kind !== 'alias' && !!definition.linear;
    };

    /** Variables whose values can be discarded along an exit path. */
    private dropRequirements(elaboration: Elaboration): Set<string> {
        const loc = (node: string) => elaboration.nodes.find((n) => n.id === node)?.loc ?? NOWHERE;
        /** Refuse what happens at `node`, which recovery then knows to replace. */
        const refused = (node: string, error: TypeDiagnostic) =>
            Object.assign(error, { siteId: node });
        const lost = new Set<string>();
        const imports = this.constructorImports();
        for (const scope of elaboration.scopes) {
            const owned = new Set(
                elaboration.bindings
                    .filter(
                        (b) =>
                            scope.bindings.includes(b.id) && b.kind === 'local' && !b.path.length,
                    )
                    .map((b) => b.place),
            );
            for (const state of scope.exit) {
                if (!owned.has(state.place) || state.empty.some((path) => !path.length)) continue;
                if (isLinear(state.type, this.declaredLinear))
                    throw refused(
                        scope.node,
                        new TypeDiagnostic(
                            'linear-unconsumed',
                            loc(scope.node),
                            'A linear value must be consumed before its scope ends',
                        ),
                    );
                // Left behind here, so it cannot turn out to be linear where this is used.
                variables(state.type).forEach((id) => lost.add(id));
            }
        }
        // `_` drops what it matches.
        for (const node of elaboration.nodes) {
            if (node.kind !== 'drop' || node.type?.tag !== 'plain') continue;
            if (isLinear(node.type.value, this.declaredLinear))
                throw refused(
                    node.id,
                    new TypeDiagnostic(
                        'linear-unconsumed',
                        node.loc ?? NOWHERE,
                        '`_` drops a linear value; bind it and consume it',
                    ),
                );
            variables(node.type.value).forEach((id) => lost.add(id));
        }
        // Consumed on one path is not consumed on all of them.
        // A lens branch is compared twice. Its cleanups start from the joined setup, where an
        // arm that kept a value already looks as if it had consumed it.
        const joins = elaboration.branches.flatMap((branch) => [
            {
                node: branch.node,
                joined: branch.output,
                arms: branch.arms.filter((a) => !a.trapped).map((a) => a.output),
            },
            ...(branch.restored
                ? [
                      {
                          node: branch.node,
                          joined: branch.restored,
                          arms: branch.arms.filter((a) => !a.trapped).map((a) => a.restored!),
                      },
                  ]
                : []),
        ]);
        for (const { node, joined, arms } of joins) {
            for (const after of joined)
                for (const arm of arms) {
                    const state = arm.find((s) => s.place === after.place)!;
                    for (const path of after.empty) {
                        if (state.empty.some((p) => p.every((v, i) => path[i] === v))) continue;
                        const type = project(state.type, path, imports);
                        if (!type) continue;
                        variables(type).forEach((id) => lost.add(id));
                        if (isLinear(type, this.declaredLinear))
                            throw refused(
                                node,
                                new TypeDiagnostic(
                                    'linear-unconsumed',
                                    loc(node),
                                    'A linear value consumed by one branch must be consumed by all of them',
                                ),
                            );
                    }
                }
        }
        // A closure that is not linear may be dropped, so what it holds must not be.
        for (const capture of elaboration.captures) {
            const closure = elaboration.nodes.find((n) => n.id === capture.node)?.type;
            if (
                closure?.tag !== 'plain' ||
                closure.value.tag !== 'fn' ||
                closure.value.capture === 'linear'
            )
                continue;
            if (isLinear(capture.type, this.declaredLinear))
                throw refused(
                    capture.node,
                    new TypeDiagnostic(
                        'linear-unconsumed',
                        loc(capture.node),
                        'This closure holds a linear value that was only known to be linear after the closure was checked; annotate its type',
                    ),
                );
            variables(capture.type).forEach((id) => lost.add(id));
        }
        // A parameter the function owns and never consumes is dropped, so it cannot be linear:
        // a concrete linear type is an error here, and a type variable is bound like a copy's.

        for (const f of elaboration.functions) {
            const owned = new Set(f.parameterPlaces.filter((_, i) => f.ownedParameters[i]).flat());
            for (const state of f.exit) {
                if (!owned.has(state.place) || state.empty.some((path) => path.length === 0))
                    continue;
                if (isLinear(state.type, this.declaredLinear))
                    throw refused(
                        f.node,
                        new TypeDiagnostic(
                            'linear-unconsumed',
                            loc(f.node),
                            'A linear parameter must be consumed before the function ends',
                        ),
                    );
                variables(state.type).forEach((id) => lost.add(id));
            }
        }
        return lost;
    }

    get typeDefinitions(): TypeDefinitions {
        return structuredClone(this.types);
    }

    /** Note what the source declares, so that errors can speak of it before it is checked. */
    noteNames({ types, members }: Names): void {
        for (const name of types.keys()) this.declaredNames.types.add(name);
        for (const name of members.keys()) this.declaredNames.members.add(name);
    }

    /** Declare a type alias or union. A failed declaration publishes nothing. */
    addType(node: TypeDecl): void {
        this.addTypes([node]);
    }

    /**
     * Declare types that may refer to each other. All of them are published, or none is:
     * a failure leaves this checker as it was. What it changed is returned, by reference.
     */
    addTypes(incoming: readonly TypeDecl[]): GroupDelta & { kind: 'types' } {
        // `type resource Name` is surface sugar: a linear opaque nominal over a compiler-owned
        // handle scalar. Normalize before the shared checks so every later phase sees the
        // implied `linear`/`opaque` flags.
        const nodes = incoming.map((node): TypeDecl => {
            if (node.type !== 'nominal' || !node.resource) return node;
            if (node.args?.length)
                throw new TypeDiagnostic(
                    'resource-parameterized',
                    node.loc,
                    'A resource type cannot take type parameters',
                );
            return { ...node, linear: true, opaque: true };
        });
        for (const node of nodes) {
            if (node.opaque && node.type === 'type-alias')
                throw new TypeDiagnostic(
                    'opaque-alias',
                    node.loc,
                    'An opaque type must be a type of its own, declared with `:=`: an alias exposes its representation',
                );
            if (node.linear && !this.policy.linearTypes)
                throw new TypeDiagnostic('dual-only', node.loc, '`type linear` needs dual mode');
            if (node.linear && node.type === 'type-alias')
                throw new TypeDiagnostic(
                    'linear-alias',
                    node.loc,
                    'A linear type must be a type of its own, declared with `:=`: an alias is transparent, so it cannot keep its own linearity',
                );
        }
        const inferencer = new Inferencer(
            this.environment,
            this.constructors,
            undefined,
            this.types,
            {
                linearTypes: this.policy.linearTypes,
                effectAliases: this.effectAliases,
                platformSelected: this.platformSelected,
                spawnOperations: this.spawnOperations,
                aliasDefinitions: this.implementationTypes,
                declarations: this.declaredAt,
                allowEntryThrows: this.allowEntryThrows,
            },
        );
        const { definitions, constructors } = inferencer.typeDeclarations(nodes);
        this.refuseCaseNamedTypes(nodes, definitions, constructors, inferencer.declarations);
        if (this.policy.linearTypes) {
            // A member of the group may hold one declared after it, so all flags count.
            const linear = (name: string) =>
                this.declaredLinear(name) || !!nodes.find((n) => n.name.text === name)?.linear;
            for (const [key, scheme] of constructors) {
                const node = nodes.find((n) => n.name.text === typeOf(key))!;
                if (
                    !node.linear &&
                    scheme.body.tag === 'fn' &&
                    scheme.body.args.some((a) => a.tag === 'plain' && isLinear(a.value, linear))
                )
                    throw new TypeDiagnostic(
                        'linear-field',
                        node.loc,
                        `Type ${node.name.text} holds a linear value, so it must be declared \`type linear ${node.name.text}\``,
                    );
            }
        }
        const declarations = [...inferencer.declarations].filter(
            ([key, spot]) => this.declaredAt.get(key) !== spot,
        );
        this.declaredAt = inferencer.declarations;
        for (const [name, definition] of definitions) {
            this.types.set(name, definition);
            this.localTypes.add(name);
        }
        for (const [name, scheme] of constructors) {
            this.constructors.set(name, scheme);
            this.localConstructors.add(name);
        }
        return {
            kind: 'types',
            types: [...definitions],
            constructors: [...constructors],
            declarations,
        };
    }

    /**
     * What publishing the members of a group that `checkGroup` just returned changed, which
     * `restore` can do again. The effect sightings are worked out now: they are found by
     * thunks over the state of the inference, which a delta cannot keep.
     */
    functionsDelta(members: readonly CheckedExpression[]): GroupDelta & { kind: 'functions' } {
        return {
            kind: 'functions',
            values: members.map((member) => {
                const stored = this.checked.get(member)!;
                const ast = stored.ast as Linear & { type: 'fn' };
                return {
                    name: ast.name!,
                    scheme: structuredClone(stored.scheme),
                    definition: stored.definitionId,
                    loc: ast.loc,
                };
            }),
            throwSightings: members.flatMap((member) =>
                member.throwSightings
                    ? [[member.elaboration.id, member.throwSightings] as const]
                    : [],
            ),
            effectSightings: members.flatMap((member) =>
                member.effectSightings
                    ? [[member.elaboration.id, member.effectSightings()] as const]
                    : [],
            ),
        };
    }

    /**
     * The identity the next top-level expression, or the test at `loc`, is elaborated under. A
     * test is checked on a copy of its own, in which it is the first expression.
     */
    useId(kind: 'expression' | 'test', loc: number): string {
        return kind === 'test'
            ? `${this.unitId}/test/${loc}/expression/0`
            : `${this.unitId}/expression/${this.nextExpression}`;
    }

    /** What checking a top-level expression changed, which `restore` can do again. */
    expressionDelta(member: CheckedExpression): GroupDelta & { kind: 'expression' } {
        return {
            kind: 'expression',
            throwSightings: member.throwSightings
                ? [[member.elaboration.id, member.throwSightings]]
                : [],
            effectSightings: member.effectSightings
                ? [[member.elaboration.id, member.effectSightings()]]
                : [],
        };
    }

    /**
     * Leave this checker as checking and publishing the group `delta` came from would have, if
     * that is possible: it is not when this checker already has one of the names, where the
     * check itself would say so. Nothing is changed then. `nodes` are the group's declarations,
     * for the rule that a case and a nested type may not share a name.
     */
    restore(delta: GroupDelta, nodes: readonly TypeDecl[] = []): boolean {
        if (delta.kind === 'test') return true;
        if (delta.kind === 'expression') {
            this.nextExpression++;
            for (const [id, sightings] of delta.throwSightings)
                this.throwSightings.set(id, sightings);
            for (const [id, sightings] of delta.effectSightings)
                this.effectSightings.set(id, () => sightings);
            return true;
        }
        if (delta.kind === 'functions') {
            if (delta.values.some(({ name }) => this.environment.has(name))) return false;
            for (const { name, scheme, definition, loc } of structuredClone(delta.values)) {
                this.definedAt.set(name, loc);
                this.environment.set(name, scheme);
                this.definitionIds.set(name, definition);
            }
            for (const [id, sightings] of delta.throwSightings)
                this.throwSightings.set(id, sightings);
            for (const [id, sightings] of delta.effectSightings)
                this.effectSightings.set(id, () => sightings);
            return true;
        }
        if (
            delta.types.some(([name]) => this.types.has(name)) ||
            delta.constructors.some(([key]) => this.constructors.has(key))
        )
            return false;
        try {
            this.refuseCaseNamedTypes(
                nodes,
                new Map(delta.types),
                new Map(delta.constructors),
                new Map(delta.declarations),
            );
        } catch (error) {
            if (error instanceof TypeDiagnostic) return false;
            throw error;
        }
        const { types, constructors, declarations } = structuredClone(delta);
        this.declaredAt = new Map([...this.declaredAt, ...declarations]);
        for (const [name, definition] of types) {
            this.types.set(name, definition);
            this.localTypes.add(name);
        }
        for (const [name, scheme] of constructors) {
            this.constructors.set(name, scheme);
            this.localConstructors.add(name);
        }
        return true;
    }

    /**
     * `T.N` is the case `N` of `T`, so `T` cannot have a nested type `N` too. A case may
     * come from an alias, so this takes resolved types: those being added, which `nodes`
     * declare, against each other and the earlier ones.
     */
    private refuseCaseNamedTypes(
        nodes: readonly TypeDecl[],
        definitions: ReadonlyMap<string, TypeDefinition>,
        constructors: ReadonlyMap<string, Scheme>,
        declarations: ReadonlyMap<string, { loc: number; end?: number }>,
    ): void {
        const refuse = (node: TypeDecl, type: string, tag: string, other: string) => {
            const error = new TypeDiagnostic(
                'member-type-case',
                node.name.loc,
                `\`${type}\` has both a case \`${tag}\` and a nested type \`${tag}\`, so \`${type}.${tag}\` would be ambiguous`,
            );
            const at = declarations.get(`type ${other}`);
            if (at)
                error.related.push({
                    loc: at.loc,
                    end: at.end,
                    label:
                        other === type ? 'the case is declared here' : 'the type is declared here',
                });
            error.help.push('rename one of them');
            throw error;
        };
        for (const node of nodes) {
            const name = node.name.text;
            // As a nested type, against the cases of its parent.
            const dot = name.lastIndexOf('.');
            if (dot >= 0) {
                const type = name.slice(0, dot),
                    tag = name.slice(dot + 1),
                    key = constructorKey(type, tag);
                if (constructors.has(key) || this.constructors.has(key))
                    refuse(node, type, tag, type);
            }
            // As a parent, against the nested types of its cases' names.
            for (const key of constructors.keys()) {
                if (typeOf(key) !== name) continue;
                const nested = `${name}.${tagOf(key)}`;
                if (definitions.has(nested) || this.types.has(nested))
                    refuse(node, name, tagOf(key), nested);
            }
        }
    }

    /**
     * A copy that sees every definition so far, apart from the `hidden` ones and whatever
     * mentions a hidden type. Nothing checked by it is published here.
     */
    fork(
        unitId: string,
        hidden?: { values: Set<string>; types: Set<string> },
        /** `rejects` blocks stay strict, so an uncaught top-level throw still fails there. */
        overrides?: { allowEntryThrows?: boolean },
    ): Checker {
        const copy = new Checker(
            this.environment,
            unitId,
            this.policy,
            this.serviceBindings,
            this.platformSelection,
            overrides?.allowEntryThrows ?? this.allowEntryThrows,
            this.effectAliases,
            this.selectedByPlatform,
        );
        copy.constructors = structuredClone(this.constructors);
        copy.types = structuredClone(this.types);
        copy.implementationTypes = structuredClone(this.implementationTypes);
        copy.implementationConstructors = structuredClone(this.implementationConstructors);
        copy.definitionIds = new Map(this.definitionIds);
        copy.preludeDefinitions = new Set(this.preludeDefinitions);
        copy.declaredAt = new Map(this.declaredAt);
        copy.definedAt = new Map(this.definedAt);
        copy.declaredNames = structuredClone(this.declaredNames);
        if (hidden) copy.forget(hidden);
        return copy;
    }
    private forget({ values, types }: { values: Set<string>; types: Set<string> }): void {
        const mentions = (type: Ty): boolean => {
            let found = false;
            mapType(type, (t) => {
                if (t.tag === 'con' && types.has(t.name)) found = true;
                return undefined;
            });
            return found;
        };
        for (const name of values) this.declaredNames.members.delete(name);
        for (const name of types) {
            this.declaredNames.types.delete(name);
            this.types.delete(name);
            this.declaredAt = new Map(
                [...this.declaredAt].filter(([key]) => key !== `type ${name}`),
            );
        }
        for (const key of this.constructors.keys())
            if (types.has(typeOf(key))) this.constructors.delete(key);
        for (const [name, scheme] of this.environment)
            if (values.has(name) || mentions(scheme.body)) {
                this.environment.delete(name);
                this.definitionIds.delete(name);
                this.definedAt.delete(name);
            }
    }

    /**
     * A test body returns `()`, but its errors belong to the runner boundary. The entry
     * returns TestPassed on success, or TestFailed(error) on failure.
     * Check on a copy so definitions do not depend on whether tests are enabled.
     */
    checkTest(test: TestItem): {
        checked: CheckedExpression;
        imports: IRScheme[];
    } {
        const checker = this.fork(`${this.unitId}/test/${test.loc}`),
            unit: Linear = { type: 'tuple', items: [], loc: test.loc };
        checker.recovery = this.recovery;
        const body: Linear = {
            type: 'let',
            pat: { type: 'tuple', items: [], loc: test.loc },
            value: test.body,
            body: {
                type: 'constructor',
                name: 'TestPassed',
                args: [],
                loc: test.loc,
            },
            loc: test.loc,
        };
        const checked = checker.check({
            type: 'try',
            body,
            loc: test.loc,
            cases: [
                {
                    pat: { type: 'id', text: '$testError', loc: test.loc },
                    body: {
                        type: 'constructor',
                        name: 'TestFailed',
                        args: [{ type: 'id', text: '$testError', loc: test.loc }],
                        loc: test.loc,
                    },
                },
            ],
        });
        return { checked, imports: checker.imports };
    }

    /**
     * Do `work` with some expressions replaced by traps. A failed check publishes nothing,
     * so each attempt starts from the same state, with the same identities.
     */
    recovering<T>(recovery: ExpressionRecovery, work: () => T): T {
        const expression = this.nextExpression;
        this.recovery = recovery;
        try {
            return work();
        } catch (error) {
            this.nextExpression = expression;
            throw error;
        } finally {
            this.recovery = undefined;
        }
    }

    check(ast: Linear, declaration?: Decl): CheckedExpression {
        return this.checkGroup([{ ast, declaration }])[0]!;
    }

    /**
     * Check definitions that may refer to each other. Each has one type wherever the others
     * use it, and all of them check or none does. One body alone may be an expression.
     */
    checkGroup(bodies: readonly CheckBody[]): CheckedExpression[] {
        const group = new Group();
        const names = new Map<string, number>();
        for (const { ast } of bodies) {
            if (ast.type !== 'fn' || !ast.name) {
                if (bodies.length > 1)
                    throw new Error('Only named definitions can be checked as a group');
                continue;
            }
            const first = names.get(ast.name) ?? this.definedAt.get(ast.name);
            if (names.has(ast.name) || this.environment.has(ast.name)) {
                const error = this.duplicate(ast.name, ast.loc);
                if (first !== undefined)
                    error.related.push({ loc: first, label: 'it is first defined here' });
                throw error;
            }
            names.set(ast.name, ast.loc);
        }
        const prepared = bodies.map(({ ast, declaration }) => {
            const id =
                ast.type === 'fn' && ast.name
                    ? definitionIdentity(this.unitId, ast.name)
                    : `${this.unitId}/expression/${this.nextExpression++}`;
            declaration &&= this.statedFor(ast, declaration);
            // Operator syntax follows native identity even for an explicit custom environment,
            // which deliberately does not install the qualified source prelude.
            const negate = [...this.definitionIds].find(([, id]) => id === 'native/not')?.[0];
            if (negate !== 'Bool.not') {
                const syntax = (node: any): any => {
                    if (!node || typeof node !== 'object') return node;
                    if (Array.isArray(node)) return node.map(syntax);
                    if (node.type === 'id' && node.invented && node.text === 'Bool.not')
                        return { ...node, text: negate ?? 'not' };
                    return Object.fromEntries(
                        Object.entries(node).map(([key, value]) => [key, syntax(value)]),
                    );
                };
                ast = syntax(ast);
            }
            ast = normalizeAssignments(
                normalizeNeeds(ast),
                this.policy.plainBindings,
                new Set(
                    [...this.definitionIds].flatMap(([name, definition]) =>
                        definition === 'native/dup' || definition === 'native/size' ? [name] : [],
                    ),
                ),
            );
            let plainBinders = new Set<number>();
            if (this.policy.plainBindings) ({ ast, plainBinders } = desugarPlain(ast));
            else {
                const mut = findMut(ast);
                if (mut !== undefined)
                    throw new TypeDiagnostic('dual-only', mut, '`mut` needs dual mode');
            }
            const inferencer = new Inferencer(
                this.environment,
                this.constructors,
                { id, definitions: this.definitionIds },
                this.types,
                {
                    linearTypes: this.policy.linearTypes,
                    effectAliases: this.effectAliases,
                    platformSelected: this.platformSelected,
                    spawnOperations: this.spawnOperations,
                    aliasDefinitions: this.implementationTypes,
                    plainBinders,
                    declaredNames: this.declaredNames,
                    definitions: this.definitionIds,
                    recovery: this.recovery,
                    methodMember: (owner, member, loc) => this.methodMember(owner, member, loc),
                    allowEntryThrows: this.allowEntryThrows,
                },
                group,
            );
            return { inferencer, ast, declaration };
        });
        const inference = Inferencer.inferGroup(group, prepared);
        let lost: Set<string>[], droppable: number[][] | undefined;
        try {
            inference.members.forEach(({ scheme }, i) =>
                this.refuseLinearConstant(bodies[i]!.ast, scheme),
            );
            lost = inference.members.map(({ elaboration }) => {
                if (verifyIR) verifyElaboration(elaboration);
                return this.policy.linearTypes
                    ? this.dropRequirements(elaboration)
                    : new Set<string>();
            });
            droppable = this.policy.linearTypes ? inference.droppable(lost) : undefined;
        } catch (error) {
            if (error instanceof TypeDiagnostic)
                error.regions = Inferencer.regionsFor(group, error);
            throw error;
        }
        const imports = [...this.valueImports(), ...this.constructorImports()];
        const checked: CheckedExpression[] = [];
        inference.members.forEach((member, i) => {
            const bounds: Bound[] = [...(member.scheme.bounds ?? [])];
            for (const parameter of droppable?.[i] ?? [])
                if (!bounds.some((b) => b.parameter === parameter && b.predicate === 'Droppable'))
                    bounds.unshift({ predicate: 'Droppable', parameter });
            const scheme = bounds.length ? { ...member.scheme, bounds } : member.scheme;
            const elaboration = bounds.length
                ? freezeTree({
                      ...member.elaboration,
                      signature: {
                          ...member.elaboration.signature,
                          bounds: structuredClone(bounds),
                      },
                  })
                : member.elaboration;
            const result = {
                ...member,
                scheme,
                elaboration,
                ast: elaboration.source,
            };
            checked.push(result);
            this.checked.set(result, {
                ast: member.elaboration.source,
                names: [...this.environment.keys()],
                scheme: structuredClone(scheme),
                definitionId: member.elaboration.id,
                elaboration,
                imports,
                group: checked,
            });
        });
        // A failed definition publishes nothing, which matches the scheme behavior above.
        for (const member of checked) {
            if (member.throwSightings)
                this.throwSightings.set(member.elaboration.id, member.throwSightings);
            if (member.effectSightings)
                this.effectSightings.set(member.elaboration.id, member.effectSightings);
        }
        return checked;
    }
    /**
     * `declaration` as the checker takes it. Each use of a constant makes a new value, which
     * is its user's own, so in dual mode the result of its function is not a shared one.
     */
    private statedFor(ast: Linear, declaration: Decl): Decl {
        const { ann } = declaration;
        if (!this.policy.linearTypes || ast.type !== 'fn' || !ast.constant || ann.type !== 'fn')
            return declaration;
        // A kind of function that cannot be shared says that it is owned by itself.
        if (ann.body.type === 'fn' && ann.body.kind) return declaration;
        return {
            ...declaration,
            ann: {
                ...ann,
                body: { type: 'mut', value: ann.body, loc: declaration.loc },
            },
        };
    }
    /**
     * Each use of a constant makes its value again, so the value cannot be one that has to be
     * used exactly once. Only the finished type of its function says whether it is.
     */
    private refuseLinearConstant(ast: Linear, { body }: Scheme): void {
        if (!this.policy.linearTypes || ast.type !== 'fn' || !ast.constant) return;
        if (body.tag !== 'fn' || body.result.tag !== 'plain') return;
        const value = body.result.value;
        if (!isLinear(value, this.declaredLinear)) return;
        const error = new TypeDiagnostic(
            'linear-constant',
            ast.loc,
            `The constant \`${ast.name}\` has the linear type \`${printType(
                value,
                undefined,
                true,
            )}\`. Each use of a constant makes its value again, so it cannot be linear`,
        );
        error.help.push('declare it as a function instead, with `fn`, and call that');
        throw error;
    }
    private duplicate(name: string, loc: number): TypeDiagnostic {
        return new TypeDiagnostic('duplicate-definition', loc, `Definition ${name} already exists`);
    }
    lower(expression: CheckedExpression): Expr {
        const stored = this.checked.get(expression);
        if (!stored) throw new Error('Expression was not checked by this checker');
        if (stored.group.length > 1)
            throw new Error('The legacy decomposition cannot express mutual recursion');
        const scope: Scope = Object.fromEntries(
            stored.names.map((name) => {
                const definition = this.definitionIds.get(name);
                return [
                    name,
                    {
                        type: 'builtin',
                        ...(definition?.startsWith('native/') ? { name: definition.slice(7) } : {}),
                    },
                ];
            }),
        );
        if (stored.ast.type === 'fn' && stored.ast.name)
            scope[stored.ast.name] = { type: 'builtin' };
        const types = new Map(stored.elaboration.nodes.map((n) => [n.id, n.type]));
        const fieldCount = (node: object) => {
            const type = types.get((node as { nodeId: string }).nodeId);
            if (type?.tag !== 'plain' || type.value.tag !== 'record') return undefined;
            return type.value.rest ? Infinity : type.value.fields.length;
        };
        const defaults = new Map(
            (stored.elaboration.recordDefaults ?? []).map((d) => [d.node, d.fields]),
        );
        const fieldDefaults = (node: object) => {
            const found = defaults.get((node as { nodeId: string }).nodeId);
            if (!found) return undefined;
            const loc = (node as { loc?: number }).loc ?? 0;
            return found.map((f) => ({ name: f.name, value: literalToLinear(f.value, loc) }));
        };
        return linearToExpr(
            { scope, counter: { current: 0 } },
            desugarRecords(stored.ast, fieldCount, fieldDefaults),
        );
    }
    lowerTyped(expression: CheckedExpression): IRUnit {
        const stored = this.checked.get(expression);
        if (!stored) throw new Error('Expression was not checked by this checker');
        // The members of a group refer to each other, so they are verified as one.
        const units = stored.group.map((member) =>
            lowerTypedUnit(this.checked.get(member)!.elaboration, stored.imports),
        );
        if (verifyIR)
            verifyTypedProgram({
                schemaVersion: 1,
                imports: stored.imports,
                units,
                nominalTypes: this.nominalTypes,
            });
        return units[stored.group.indexOf(expression)]!;
    }
    publish(expression: CheckedExpression): void {
        this.publishGroup([expression]);
    }
    /** Publish everything one `checkGroup` returned, or nothing. */
    publishGroup(expressions: readonly CheckedExpression[]): void {
        const definitions = expressions.map((expression) => {
            const stored = this.checked.get(expression);
            if (!stored || stored.ast.type !== 'fn' || !stored.ast.name)
                throw new Error('Expected an owned checked definition');
            if (
                stored.group.length !== expressions.length ||
                !stored.group.every((member) => expressions.includes(member))
            )
                throw new Error('A recursion group is published whole');
            return { stored, name: stored.ast.name, loc: stored.ast.loc };
        });
        for (const { name, loc } of definitions)
            if (this.environment.has(name)) throw this.duplicate(name, loc);
        for (const { stored, name, loc } of definitions) {
            this.definedAt.set(name, loc);
            this.environment.set(name, structuredClone(stored.scheme));
            this.definitionIds.set(name, stored.definitionId);
        }
    }
    /** Recovery only: validate and publish the interface, never a fabricated body. */
    recoverSignature(item: Linear & { type: 'fn' }, declaration: Decl): RecoveredSignature {
        if (!item.name || item.name !== declaration.name.text || this.environment.has(item.name))
            throw new TypeDiagnostic(
                'declaration-name',
                declaration.loc,
                'Declaration must name its implementation',
            );
        const recovered = this.signatureForRecovery(item, declaration);
        this.installSignature(recovered);
        return recovered;
    }

    private signatureForRecovery(
        item: Linear & { type: 'fn' },
        declaration: Decl,
    ): RecoveredSignature {
        if (!item.name || item.name !== declaration.name.text)
            throw new TypeDiagnostic(
                'declaration-name',
                declaration.loc,
                'Declaration must name its implementation',
            );
        const inferencer = new Inferencer(
            this.environment,
            this.constructors,
            undefined,
            this.types,
            {
                linearTypes: this.policy.linearTypes,
                effectAliases: this.effectAliases,
                platformSelected: this.platformSelected,
                spawnOperations: this.spawnOperations,
                aliasDefinitions: this.implementationTypes,
                allowEntryThrows: this.allowEntryThrows,
            },
        );
        const scheme = inferencer.recoverySignature(item, this.statedFor(item, declaration));
        if (scheme.body.tag !== 'fn' || scheme.body.args.length !== item.args.length)
            throw new TypeDiagnostic(
                'annotation-mismatch',
                declaration.loc,
                'Signature and definition must have the same number of arguments',
            );
        // A linear constant is refused whatever its signature says.
        this.refuseLinearConstant(item, scheme);
        return {
            id: definitionIdentity(this.unitId, item.name),
            item,
            declaration,
            scheme,
        };
    }

    private installSignature(recovered: RecoveredSignature): void {
        const name = recovered.item.name!;
        this.definedAt.set(name, recovered.item.loc);
        this.environment.set(name, structuredClone(recovered.scheme));
        this.definitionIds.set(name, recovered.id);
    }

    /**
     * Recover a group that `checkGroup` refused with `cause`. Every declared interface is
     * validated first, and a TypeDiagnostic for one means nothing is published. In a mutual
     * group each body is then checked alone, by a worker that sees only the declared
     * interfaces of its siblings. A body is kept only if it checks and its contract is exactly
     * its declared one, which is what its siblings were checked against; every other member
     * is published as its declared interface alone.
     */
    recoverGroup(
        bodies: readonly CheckBody[],
        cause: TypeDiagnostic,
    ): (
        | { checked: CheckedExpression }
        | { recovered: RecoveredSignature; error: TypeDiagnostic }
    )[] {
        const names = new Set<string>();
        const named = bodies.map(({ ast, declaration }) => {
            if (ast.type !== 'fn' || !ast.name || !declaration)
                throw new Error('Executable group recovery requires declared definitions');
            if (names.has(ast.name) || this.environment.has(ast.name))
                throw this.duplicate(ast.name, ast.loc);
            names.add(ast.name);
            return { ast, declaration };
        });
        const signatures = named.map(({ ast, declaration }) =>
            this.signatureForRecovery(ast, declaration),
        );
        const contract = ({ body, quantified, bounds, rows, callsOnce }: Scheme) =>
            JSON.stringify(importScheme('contract', { body, quantified, bounds, rows, callsOnce }));
        type Result =
            | { checked: CheckedExpression }
            | { recovered: RecoveredSignature; error: TypeDiagnostic };
        const results = signatures.map((recovered, i): Result => {
            // A function alone has already been checked as far as it can be.
            if (bodies.length === 1) return { recovered, error: cause };
            const worker = this.fork(this.unitId);
            signatures.forEach((signature, sibling) => {
                if (sibling !== i) worker.installSignature(signature);
            });
            try {
                const checked = worker.checkGroup([named[i]!])[0]!;
                return contract(checked.scheme) === contract(recovered.scheme)
                    ? { checked }
                    : { recovered, error: cause };
            } catch (error) {
                if (!(error instanceof TypeDiagnostic)) throw error;
                return { recovered, error };
            }
        });
        // An error that only the group as a whole shows leaves no member to trust.
        const published: Result[] = results.every((result) => 'checked' in result)
            ? signatures.map((recovered) => ({ recovered, error: cause }))
            : results;
        published.forEach((result, i) => {
            this.installSignature(signatures[i]!);
            if ('checked' in result && result.checked.effectSightings)
                this.effectSightings.set(
                    result.checked.elaboration.id,
                    result.checked.effectSightings,
                );
            if ('checked' in result && result.checked.throwSightings)
                this.throwSightings.set(
                    result.checked.elaboration.id,
                    result.checked.throwSightings,
                );
        });
        return published;
    }

    define(
        ast: Linear & { type: 'fn' },
        declaration?: Decl,
    ): { checked: CheckedExpression; ir: Expr } {
        if (!ast.name)
            throw new TypeDiagnostic('unnamed-definition', ast.loc, 'Definition needs a name');
        const checked = this.check(ast, declaration);
        const ir = this.lower(checked);
        this.publish(checked);
        return { checked, ir };
    }
}

/**
 * Check the entire source file before decomposing any item. Its types and functions may
 * refer to each other in any order; the results are in the order of the file.
 */
export function checkFile(
    file: File,
    environment: TypeEnvironment | undefined = undefined,
    unitId = 'unit',
): {
    expressions: CheckedExpression[];
    ir: Expr[];
    definitions: TypeEnvironment;
} {
    const { checker, expressions, refersAhead } = checkItems(file, environment, unitId);
    return {
        expressions,
        // Lowered on demand: the legacy decomposition cannot express every checked program.
        get ir() {
            if (refersAhead)
                throw new Error(
                    'The legacy decomposition cannot express a reference to a later definition',
                );
            return expressions.map((e) => checker.lower(e));
        },
        definitions: checker.definitions,
    };
}

/** Checked, verified generic IR, with no legacy decomposition or source re-inference. */
export function checkTypedFile(
    file: File,
    environment: TypeEnvironment | undefined = undefined,
    unitId = 'unit',
): { program: TypedProgram; definitions: TypeEnvironment } {
    const { checker, expressions } = checkItems(file, environment, unitId);
    return {
        program: lowerTypedProgram(
            expressions.map((e) => e.elaboration),
            checker.imports,
            checker.nominalTypes,
            checker.platformSelection?.authority,
        ),
        definitions: checker.definitions,
    };
}

function checkItems(
    file: File,
    environment: TypeEnvironment | undefined,
    unitId: string,
): {
    checker: Checker;
    expressions: CheckedExpression[];
    refersAhead: boolean;
} {
    const checker = new Checker(environment, unitId);
    const orphaned = (declaration: Decl) =>
        new TypeDiagnostic(
            'orphan-declaration',
            declaration.loc,
            'Declaration has no implementation',
        );
    const prepared = prepareFile(file);
    if (prepared.errors.length) throw prepared.errors[0]!.error;
    checker.noteNames(prepared.names);
    for (const { item, pending } of prepared.items)
        if (pending && (item.type === 'decl' || item.type === 'test' || isTypeDecl(item)))
            throw orphaned(pending);
    if (prepared.orphan) throw orphaned(prepared.orphan);
    /** By the position of the item, whatever order they are checked in. */
    const checked: CheckedExpression[] = [];
    for (const unit of checkingOrder(prepared)) {
        if (unit.kind === 'types') checker.addTypes(unit.types.map((t) => t.item));
        else if (unit.kind === 'functions') {
            const members = checker.checkGroup(
                unit.functions.map((f) => ({ ast: f.item, declaration: f.declaration })),
            );
            checker.publishGroup(members);
            members.forEach((member, i) => (checked[unit.indices[i]!] = member));
        } else {
            // Only expressions and tests are steps of their own.
            const item = unit.entry.item as Linear | TestItem;
            if (item.type === 'test') checker.checkTest(item);
            else checked[unit.entry.index] = checker.check(item, unit.entry.pending);
        }
    }
    return {
        checker,
        // Holes are the items that give no expression.
        expressions: checked.filter(() => true),
        refersAhead: [...prepared.functions.values(), ...prepared.uses.values()].some((node) =>
            node.functions.some((to) => to > node.index),
        ),
    };
}

/** The offset of the first `mut` in a tree, which only dual mode accepts. */
function findMut(tree: unknown): number | undefined {
    if (!tree || typeof tree !== 'object') return undefined;
    if (Array.isArray(tree)) return tree.map(findMut).find((loc) => loc !== undefined);
    const node = tree as { mut?: boolean; loc?: number; pat?: { loc?: number } };
    if (node.mut === true) return node.loc ?? node.pat?.loc ?? NOWHERE;
    return Object.values(node)
        .map(findMut)
        .find((loc) => loc !== undefined);
}

function project(
    type: SemanticType,
    path: Step[],
    imports: readonly IRScheme[],
): SemanticType | undefined {
    if (!path.length) return type;
    const [step] = path;
    const item =
        step === UNWRAP
            ? type.tag !== 'con'
                ? undefined
                : type.name === OPENED
                  ? type.args[1]
                  : nominalCase(imports, type, type.name)?.[0]
            : typeof step === 'string'
              ? type.tag === 'record'
                  ? type.fields.find((f) => f.name === step)?.type
                  : undefined
              : type.tag === 'tuple'
                ? type.items[step!]
                : undefined;
    return item && project(item, path.slice(1), imports);
}

function variables(type: SemanticType): string[] {
    switch (type.tag) {
        case 'variable':
            return [type.id];
        case 'con':
            // Holding a channel holds nothing of what it carries.
            return type.name === 'Chan' ? [] : type.args.flatMap(variables);
        case 'tuple':
            return type.items.flatMap(variables);
        case 'record':
            return [
                ...type.fields.flatMap((f) => variables(f.type)),
                ...(type.rest ? variables(type.rest) : []),
            ];
        case 'union':
            return variables(type.row);
        case 'fn':
        case 'needs':
            return [];
    }
}
