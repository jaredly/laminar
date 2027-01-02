import { isHostService } from '../host-services.ts';
import { verifyIR } from '../verification.ts';
import { decodeDeclarationIdentity, definitionIdentity } from './identity.ts';
import { impliesPredicate, type Bound } from './constraints.ts';
import { firstBy, freezeChecked, freezeTree } from './elaborated.ts';
import { type Decl, type Linear, type TestItem, type TypeDecl } from './ast.ts';
import {
    Group,
    Inferencer,
    constructorKey,
    tagOf,
    typeOf,
    type ExpressionRecovery,
    type StructuralCompare,
    type Inference,
    type TypeDefinition,
    type TypeDefinitions,
    type TypeEnvironment,
} from './infer.ts';
import { Capabilities } from './capabilities.ts';
import type { Published } from './infer/imports.ts';
import { preludeConstructors, preludeTypes } from './builtins.ts';
import type { ResolvedPlatformSelection } from '../runtime-services.ts';
import { builtinSourceBindings, libraryBindings } from './builtin-modules.ts';
import { resolveMethod, takesBorrowedLens, type MethodTarget } from './methods.ts';
import { isBuiltinTypeName, isPreludeTypeName } from './type-names.ts';
import {
    CONSTANT_NOT_LINEAR,
    TypeDiagnostic,
    Solver,
    NOWHERE,
    mapType,
    openSignatureProblem,
    printType,
    type Scheme,
    type Ty,
} from './types.ts';
import { verifyElaboration } from './verify-elaboration.ts';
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
import { structuralEqual } from '../structural-equal.ts';
import { importScheme } from '../core/ir-scheme.ts';
import { lowerTypedUnit } from '../typed-ir/lower-typed.ts';
import {
    nominalCase,
    type IRScheme,
    type IRNominalType,
    type IRUnit,
} from '../typed-ir/typed-ir.ts';
import { verifyTypedProgram } from '../typed-ir/verify-ir.ts';
import { isLinear } from './linear.ts';
import { desugarPlain } from './desugar-plain.ts';
import { lensMembers } from './where-clauses.ts';
import { normalizeNeeds } from './normalize-needs.ts';
import { normalizeAssignments } from './normalize-assignments.ts';
import type { Names } from './impls.ts';
import { nativeDefinition, constructorDefinitionForKey } from '../definition-names.ts';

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
          values: {
              name: string;
              scheme: Scheme;
              definition: DefinitionId;
              loc: number;
          }[];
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
 * Every scheme and type definition a checker has published. Each is a copy that no caller holds,
 * so a checker, its forks and the interfaces it returns share the same object, and none of them
 * changes it. Under `LAMINAR_VERIFY_IR` it is also deeply frozen, so that a missed mutation
 * throws instead of changing another definition.
 */
const published = new WeakSet<object>();
/** The copy of each published declaration whose effect limits were moved to `NOWHERE`. */
const relocated = new WeakMap<object, object>();
/**
 * The typed-IR import of each published constructor, for every checker that holds it. The import
 * also says what the constructor's type is declared as, so it stands only beside that definition:
 * the file that declares an opaque type holds another one than its importers do.
 */
const importedConstructors = new WeakMap<
    Scheme,
    { key: string; type: TypeDefinition | undefined; entry: IRScheme }
>();

/** A published copy of `declared`, which is itself if it was published already. */
export function publish<T extends object>(declared: T): T {
    if (published.has(declared)) return declared;
    // Detached: the caller's object, and any source syntax in an alias, stay theirs.
    const copy = structuredClone(declared);
    published.add(freezeChecked(copy));
    return copy;
}

/**
 * A published declaration of another file, where its effect bounds were written no longer
 * meaning anything: offsets belong to their own file. A declaration without limits is itself.
 */
function elsewhere<T extends object>(declared: T): T {
    const { effects } = declared as { effects?: EffectEntry[] };
    if (!effects?.some((entry) => entry.limits.length)) return declared;
    const shared = published.has(declared);
    const made = shared ? relocated.get(declared) : undefined;
    if (made) return made as T;
    const copy = structuredClone(declared);
    for (const entry of (copy as { effects: EffectEntry[] }).effects)
        for (const limit of entry.limits) limit.loc = NOWHERE;
    published.add(freezeChecked(copy));
    if (shared) relocated.set(declared, copy);
    return copy;
}
/** The natives a checker finds by their definitions, rather than by scanning every definition. */
const NATIVE_NOT = nativeDefinition('not');
const NATIVE_DUP = nativeDefinition('dup');
const NATIVE_SIZE = nativeDefinition('size');
/** The natives that only read what they borrow, as `normalizeAssignments` needs to know. */
const READER_NATIVES = [
    NATIVE_DUP,
    NATIVE_SIZE,
    // So that `.size()` is a read whichever of the containers its receiver is.
    nativeDefinition('mapSize'),
    nativeDefinition('setSize'),
] as const;
const INDEXED_NATIVES = [NATIVE_NOT, ...READER_NATIVES] as const;

/** Owns persistent definition schemes. A failed check never publishes a definition. */
export class Checker {
    /*
     * The tables below are written only by `install`, `installType`, `installConstructor` and their
     * `uninstall` counterparts, which publish what they store.
     */
    private environment = new Map<string, Scheme>();
    /** Where each definition and type in the source was written. */
    private definedAt = new Map<string, number>();
    private declaredAt: ReadonlyMap<string, { loc: number; end?: number }> = new Map();
    /** What each type's declaration derives to build and match it, by type and tag. */
    private constructors = new Map<string, Scheme>();
    private types = new Map<string, TypeDefinition>();
    /**
     * What is known of `types`, once something has asked. A door that changes the types forgets
     * it, and `installGroup` puts back what it was extended to.
     */
    private knownCapabilities?: Capabilities;
    private implementationTypes = new Map<string, TypeDefinition>();
    private implementationConstructors = new Map<string, Scheme>();
    private definitionIds = new Map<string, string>();
    /**
     * The names bound to each native the checker finds by its definition, kept in the order they
     * were installed: a group that uses `not`, `dup` or `size` need not scan every definition.
     */
    private natives = new Map<string, Set<string>>(
        [...INDEXED_NATIVES].map((definition) => [definition, new Set<string>()]),
    );
    /** Every place each checked body saw a thrown case, keyed by elaboration id. */
    private throwSightings = new Map<DefinitionId, ReadonlyMap<string, readonly ThrowSighting[]>>();
    /** The types and members of the source, whether or not they have been checked. */
    private declaredNames = {
        types: new Set<string>(),
        members: new Set<string>(),
        /** Each declared type's identity, by the name it is written with. */
        spelled: new Map<string, string>(),
    };
    private nextExpression = 0;
    /**
     * How often this checker has accepted something only because `allowEntryThrows`. A group
     * that needed none of it checks the same in strict mode.
     */
    leniencies = 0;
    private readonly onLeniency = () => {
        this.leniencies++;
    };
    private recovery?: ExpressionRecovery;
    /** Set by whoever can check the generated definitions: see `bundled-members.ts`. */
    structuralCompare?: StructuralCompare;
    private localTypes = new Set<string>();
    private localConstructors = new Set<string>();
    private checked = new WeakMap<
        CheckedExpression,
        {
            ast: Linear;
            scheme: Scheme;
            definitionId: string;
            elaboration: Elaboration;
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
                ? new Map([...builtinSourceBindings(), ...libraryBindings(unitId)])
                : new Map(
                      // Effectful services are never custom natives; they exist only as
                      // checked platform operations.
                      [...environment]
                          .filter(([name]) => !isHostService(name))
                          .map(
                              ([name, scheme]) =>
                                  [name, { scheme, definition: nativeDefinition(name) }] as const,
                          ),
                  );
        for (const [name, binding] of this.platformSelection?.bindings ?? [])
            bindings.set(name, binding);
        for (const [name, binding] of serviceBindings) bindings.set(name, binding);
        this.preludeDefinitions = new Set([...bindings.values()].map((b) => b.definition));
        for (const [name, { scheme, definition }] of bindings)
            this.install(name, scheme, definition);
        for (const [name, definition] of preludeTypes()) this.installType(name, definition);
        for (const [key, scheme] of preludeConstructors()) this.installConstructor(key, scheme);
    }
    /**
     * The one door for a definition's scheme. The scheme must be closed; it is then published, so
     * the checker keeps a copy the caller does not hold. `loc` is where the source defines it.
     */
    private install(name: string, scheme: Scheme, definition: string, loc?: number): void {
        this.refuseOpen(name, scheme, loc);
        const previous = this.definitionIds.get(name);
        if (this.environment.has(name)) this.unindexMember(name);
        this.environment.set(name, publish(scheme));
        this.indexMember(name, scheme);
        this.definitionIds.set(name, definition);
        if (loc !== undefined) this.definedAt.set(name, loc);
        this.indexNative(name, previous, definition);
    }
    /** The names in `environment` by their last part. */
    private shortNames = new Map<string, Set<string>>();
    /** How many members of each short name lend their receiver. */
    private lensMembers = new Map<string, number>();
    private indexMember(name: string, scheme: Scheme): void {
        const short = name.slice(name.lastIndexOf('.') + 1);
        const found = this.shortNames.get(short);
        if (found) found.add(name);
        else this.shortNames.set(short, new Set([name]));
        if (name.includes('.') && takesBorrowedLens(scheme.body))
            this.lensMembers.set(short, (this.lensMembers.get(short) ?? 0) + 1);
    }
    private unindexMember(name: string): void {
        const scheme = this.environment.get(name);
        if (!scheme) return;
        const short = name.slice(name.lastIndexOf('.') + 1);
        this.shortNames.get(short)?.delete(name);
        if (name.includes('.') && takesBorrowedLens(scheme.body)) {
            const left = this.lensMembers.get(short)! - 1;
            if (left) this.lensMembers.set(short, left);
            else this.lensMembers.delete(short);
        }
    }
    private uninstall(name: string): void {
        const previous = this.definitionIds.get(name);
        this.unindexMember(name);
        this.environment.delete(name);
        this.definitionIds.delete(name);
        this.definedAt.delete(name);
        if (previous !== undefined) this.natives.get(previous)?.delete(name);
    }
    /** The constructor door: the same rules as `install`, for `type`'s case constructors. */
    private installConstructor(key: string, scheme: Scheme, implementation = false): void {
        this.refuseOpen(key, scheme);
        const table = implementation ? this.implementationConstructors : this.constructors;
        table.set(key, publish(scheme));
        if (!implementation) this.knownCapabilities = undefined;
    }
    private uninstallConstructor(key: string): void {
        if (this.constructors.delete(key)) this.knownCapabilities = undefined;
    }
    /** The type door, for the type definitions of `type` declarations and the prelude. */
    private installType(name: string, definition: TypeDefinition, implementation = false): void {
        const table = implementation ? this.implementationTypes : this.types;
        table.set(name, publish(definition));
        if (!implementation) this.knownCapabilities = undefined;
    }
    private uninstallType(name: string): void {
        if (this.types.delete(name)) this.knownCapabilities = undefined;
    }
    /** Installs a group of the source's own types, whose `capabilities` extend those known. */
    private installGroup(
        types: Iterable<readonly [string, TypeDefinition]>,
        constructors: Iterable<readonly [string, Scheme]>,
        capabilities: Capabilities,
    ): void {
        for (const [name, definition] of types) {
            this.installType(name, definition);
            this.localTypes.add(name);
        }
        for (const [key, scheme] of constructors) {
            this.installConstructor(key, scheme);
            this.localConstructors.add(key);
        }
        this.knownCapabilities = capabilities;
    }
    /**
     * What is known of every type in scope. Interfaces are imported one at a time, in an order
     * that need not put a type after those it holds, so theirs are worked out together, the first
     * time anything asks.
     */
    get capabilities(): Capabilities {
        return (this.knownCapabilities ??= Capabilities.of({
            types: this.types,
            constructors: this.constructors,
        }));
    }
    private refuseOpen(name: string, scheme: Scheme, loc = NOWHERE): void {
        if (published.has(scheme)) return;
        const problem = openSignatureProblem(name, scheme);
        if (problem) throw new TypeDiagnostic('open-signature', loc, problem);
    }
    /** Keeps the native indexes right when `name` moves from `previous` to `definition`. */
    private indexNative(name: string, previous: string | undefined, definition: string): void {
        if (previous === definition) return;
        if (previous !== undefined) this.natives.get(previous)?.delete(name);
        this.natives.get(definition)?.add(name);
    }

    /** Whether checking happens under a platform's authority rather than a bare program. */
    private get platformSelected(): boolean {
        return (
            this.selectedByPlatform ||
            this.platformSelection !== undefined ||
            this.serviceBindings.size > 0
        );
    }
    get definitions(): TypeEnvironment {
        return new Map(this.environment);
    }
    /** What every group is checked against: the tables themselves, which it only reads. */
    private get published(): Published {
        return {
            values: this.environment,
            constructors: this.constructors,
            definitions: this.definitionIds,
            types: this.types,
            capabilities: this.capabilities,
        };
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
    /**
     * Member names whose receiver is a borrowed lens, so the binding-mode desugar leaves their
     * receiver as a place for the checker to borrow instead of copying it.
     */
    private lensReceiverNames(bodies: readonly CheckBody[]): ReadonlySet<string> {
        const short = (name: string) => name.slice(name.lastIndexOf('.') + 1);
        const names = new Set<string>(this.lensMembers.keys());
        for (const { ast } of bodies) {
            if (ast.type !== 'fn' || !ast.name || !ast.name.includes('.')) continue;
            const first = ast.args[0];
            if (first?.pat.type === 'lens' && !first.own) names.add(short(ast.name));
        }
        return names;
    }
    /**
     * Member readers that a dot call may spell by their short name without another member or
     * binding of that name making the read ambiguous.
     */
    private readerMethodNames(readers: ReadonlySet<string>): ReadonlySet<string> {
        const short = (name: string) => name.slice(name.lastIndexOf('.') + 1);
        const names = new Set<string>();
        for (const reader of readers) if (reader.includes('.')) names.add(short(reader));
        for (const name of names)
            for (const other of this.shortNames.get(name) ?? [])
                if (!readers.has(other)) names.delete(name);
        for (const other of this.declaredNames.members)
            if (!readers.has(other)) names.delete(short(other));
        return names;
    }

    /** Import checked schemes with their declaration IDs, never as native functions. */
    importInterface(checked: CheckedInterface): void {
        for (const name of checked.values.keys())
            if (this.environment.has(name)) throw this.duplicate(name, NOWHERE);
        // Refused before anything is installed, so that a bad interface changes nothing.
        for (const [name, value] of checked.values) this.refuseOpen(name, value.scheme);
        for (const [key, scheme] of checked.constructors) this.refuseOpen(key, scheme);
        for (const [name, value] of checked.values)
            this.install(name, elsewhere(value.scheme), value.definition);
        for (const [name, type] of checked.implementation?.types ?? [])
            this.installType(name, elsewhere(type), true);
        for (const [key, scheme] of checked.implementation?.constructors ?? [])
            this.installConstructor(key, elsewhere(scheme), true);
        for (const [name, type] of checked.types) this.installType(name, elsewhere(type));
        for (const [key, scheme] of checked.constructors)
            this.installConstructor(key, elsewhere(scheme));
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
        return {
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
        };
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
    /** The typed-IR import of the constructor `key`, made once however many bodies ask. */
    private constructorImport(key: string): IRScheme | undefined {
        const scheme = this.constructors.get(key) ?? this.implementationConstructors.get(key);
        if (!scheme) return undefined;
        const name = typeOf(key),
            type = this.types.get(name) ?? this.implementationTypes.get(name);
        const made = importedConstructors.get(scheme);
        if (made?.key === key && made.type === type) return made.entry;
        const entry = importScheme(constructorDefinitionForKey(key), scheme);
        if (type && type.kind !== 'alias') {
            if (type.linear) entry.linearResult = true;
            if (type.opaque) entry.opaqueResult = true;
        }
        importedConstructors.set(scheme, { key, type, entry: freezeTree(entry) });
        return entry;
    }
    private constructorImports(): IRScheme[] {
        const keys = new Set([
            ...this.implementationConstructors.keys(),
            ...this.constructors.keys(),
        ]);
        return [...keys].map((key) => this.constructorImport(key)!);
    }
    /** Method names required by already published values, for syntactic dependency edges. */
    get methodClauses(): ReadonlyMap<string, readonly string[]> {
        return new Map(
            [...this.environment].flatMap(([name, { constraints }]) =>
                constraints ? [[name, constraints.map((c) => c.member)] as const] : [],
            ),
        );
    }
    get hostedImports(): IRScheme[] {
        return this.valueImports((definition) => this.hostedDefinitions.has(definition));
    }
    private hostedDefinitions = new Set<string>();
    declareHosted(item: Linear & { type: 'fn' }, declaration: Decl): void {
        // Edited before it is installed, since a published scheme is frozen.
        const signature = this.checkSignature(item, declaration);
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
        }
        this.installSignature(signature);
        this.hostedDefinitions.add(signature.id);
    }
    /** Typed-IR imports: the natives this checker started with, plus every constructor. */
    get imports(): IRScheme[] {
        return [
            ...this.valueImports(
                (definition) =>
                    this.preludeDefinitions.has(definition) ||
                    [...this.serviceBindings.values()].some((b) => b.definition === definition) ||
                    this.hostedDefinitions.has(definition),
            ),
            ...this.constructorImports(),
        ];
    }
    /** Public aliases share one IR contract, keyed by runtime identity. */
    private valueImports(wanted: (definition: string) => boolean = () => true): IRScheme[] {
        return [
            ...new Map(
                [...this.environment].flatMap(([name, scheme]) => {
                    const definition = this.definitionIds.get(name)!;
                    if (!wanted(definition)) return [];
                    const entry = importScheme(definition, scheme);
                    if (
                        !this.hostedDefinitions.has(definition) &&
                        [...this.serviceBindings.values()].some(
                            (b) => b.definition === definition && !b.validated,
                        )
                    )
                        entry.serviceTemplate = true;
                    return [[definition, entry] as const];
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
        const nodes = firstBy(elaboration.nodes, (n) => n.id);
        const loc = (node: string) => nodes.get(node)?.loc ?? NOWHERE;
        /** Refuse what happens at `node`, which recovery then knows to replace. */
        const refused = (node: string, error: TypeDiagnostic) =>
            Object.assign(error, { siteId: node });
        const lost = new Set<string>();
        /** What the wrapper `type` holds. */
        const held = (type: SemanticType & { tag: 'con' }) => {
            const wrapper = this.constructorImport(constructorKey(type.name, type.name));
            return wrapper && nominalCase([wrapper], type, type.name)?.[0];
        };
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
                for (const arm of after.empty.length ? arms : []) {
                    const state = arm.find((s) => s.place === after.place)!;
                    for (const path of after.empty) {
                        if (state.empty.some((p) => p.every((v, i) => path[i] === v))) continue;
                        const type = project(state.type, path, held);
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
            const closure = nodes.get(capture.node)?.type;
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
        return new Map(this.types);
    }

    /** Note what the source declares, so that errors can speak of it before it is checked. */
    noteNames({ types, members }: Names): void {
        for (const name of types.keys()) {
            this.declaredNames.types.add(name);
            // A unit of a module graph declares by identity (`@<source>@T`), while a name that
            // resolves to nothing (`T.x`) keeps the spelling it was written with.
            const spelled = decodeDeclarationIdentity(name)?.path.join('.');
            if (spelled !== undefined) this.declaredNames.spelled.set(spelled, name);
        }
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
        const inferencer = new Inferencer(new Group(this.published), undefined, {
            effectAliases: this.effectAliases,
            selected: this.platformSelected,
            aliasDefinitions: this.implementationTypes,
            declarations: this.declaredAt,
            allowEntryThrows: this.allowEntryThrows,
            onLeniency: this.onLeniency,
        });
        const { definitions, constructors, capabilities } =
            inferencer.nominal.typeDeclarations(nodes);
        this.refuseCaseNamedTypes(nodes, definitions, constructors, inferencer.declarations);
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
        // Only `reserveType` declares names, and only the group's own: so only its names can have changed.
        const declarations = nodes.flatMap((node): [string, Spot][] => {
            const key = `type ${node.name.text}`;
            const spot = inferencer.declarations.get(key);
            return spot === undefined || spot === this.declaredAt.get(key) ? [] : [[key, spot]];
        });
        this.declaredAt = inferencer.declarations;
        this.installGroup(definitions, constructors, capabilities);
        return {
            kind: 'types',
            types: [...definitions].map(([name]) => [name, this.types.get(name)!]),
            constructors: [...constructors].map(([key]) => [key, this.constructors.get(key)!]),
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
            // As published: `publishGroup` has installed them, so these are what the checker holds.
            values: members.map((member) => {
                const stored = this.checked.get(member)!;
                const ast = stored.ast as Linear & { type: 'fn' };
                return {
                    name: ast.name!,
                    scheme: this.environment.get(ast.name!)!,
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
            for (const { name, scheme } of delta.values) this.refuseOpen(name, scheme);
            for (const { name, scheme, definition, loc } of delta.values)
                this.install(name, scheme, definition, loc);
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
        const { types, constructors, declarations } = delta;
        for (const [key, scheme] of constructors) this.refuseOpen(key, scheme);
        this.declaredAt = new Map([...this.declaredAt, ...declarations]);
        const group = {
            types: new Map(types),
            constructors: new Map(constructors),
        };
        const capabilities = this.capabilities.extended(group, () => ({
            types: new Map([...this.types, ...types]),
            constructors: new Map([...this.constructors, ...constructors]),
        }));
        this.installGroup(types, constructors, capabilities);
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
            // Nothing to install yet: `inherit` gives it everything this one publishes.
            new Map(),
            unitId,
            this.serviceBindings,
            this.platformSelection,
            overrides?.allowEntryThrows ?? this.allowEntryThrows,
            this.effectAliases,
            this.selectedByPlatform,
        );
        copy.inherit(this);
        copy.structuralCompare = this.structuralCompare;
        copy.preludeDefinitions = new Set(this.preludeDefinitions);
        copy.declaredAt = new Map(this.declaredAt);
        copy.definedAt = new Map(this.definedAt);
        copy.declaredNames = structuredClone(this.declaredNames);
        if (hidden) copy.forget(hidden);
        return copy;
    }
    /**
     * Replaces what this checker publishes with everything `from` does, in its order, so that it
     * sees exactly what `from` sees: a prelude name hidden from `from` stays hidden. The shared
     * objects are the same, and nothing is copied.
     */
    private inherit(from: Checker): void {
        for (const name of [...this.environment.keys()]) this.uninstall(name);
        this.types.clear();
        this.constructors.clear();
        for (const [name, scheme] of from.environment)
            this.install(name, scheme, from.definitionIds.get(name)!);
        for (const [name, definition] of from.types) this.installType(name, definition);
        for (const [key, scheme] of from.constructors) this.installConstructor(key, scheme);
        for (const [name, definition] of from.implementationTypes)
            this.installType(name, definition, true);
        for (const [key, scheme] of from.implementationConstructors)
            this.installConstructor(key, scheme, true);
        this.knownCapabilities = from.capabilities;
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
            this.uninstallType(name);
            this.declaredAt = new Map(
                [...this.declaredAt].filter(([key]) => key !== `type ${name}`),
            );
        }
        for (const key of this.constructors.keys())
            if (types.has(typeOf(key))) this.uninstallConstructor(key);
        for (const [name, scheme] of this.environment)
            if (values.has(name) || mentions(scheme.body)) this.uninstall(name);
    }

    /**
     * A test body returns `()`, but its errors belong to the runner boundary. The entry
     * returns TestPassed on success, or TestFailed(error) on failure.
     * Check on a copy so definitions do not depend on whether tests are enabled.
     */
    checkTest(test: TestItem): {
        checked: CheckedExpression;
    } {
        const checker = this.fork(`${this.unitId}/test/${test.loc}`);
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
        return { checked };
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
        const group = new Group(this.published);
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
        const readers = new Set(
            READER_NATIVES.flatMap((native) => [...(this.natives.get(native) ?? [])]),
        );
        const methodReaders = this.readerMethodNames(readers);
        const lensFirst = this.lensReceiverNames(bodies);
        const prepared = bodies.map(({ ast, declaration }) => {
            const id =
                ast.type === 'fn' && ast.name
                    ? definitionIdentity(this.unitId, ast.name)
                    : `${this.unitId}/expression/${this.nextExpression++}`;
            // Operator syntax follows native identity even for an explicit custom environment,
            // which deliberately does not install the qualified source prelude.
            const negate = this.natives.get(NATIVE_NOT)?.values().next().value;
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
            const bodyReaders = new Set(methodReaders);
            for (const constraint of declaration?.constraints ?? [])
                bodyReaders.delete(constraint.member.text);
            ast = normalizeAssignments(normalizeNeeds(ast), readers, bodyReaders);
            const {
                ast: rewritten,
                plainBinders,
                mutBinders,
            } = desugarPlain(ast, new Set([...lensMembers(declaration), ...lensFirst]));
            const inferencer = new Inferencer(
                group,
                { id },
                {
                    effectAliases: this.effectAliases,
                    selected: this.platformSelected,
                    aliasDefinitions: this.implementationTypes,
                    plainBinders,
                    mutBinders,
                    declaredNames: this.declaredNames,
                    definitions: this.definitionIds,
                    recovery: this.recovery,
                    methodMember: (owner, member, loc) => this.methodMember(owner, member, loc),
                    structuralCompare: this.structuralCompare,
                    allowEntryThrows: this.allowEntryThrows,
                    onLeniency: this.onLeniency,
                },
            );
            return { inferencer, ast: rewritten, declaration };
        });
        const inference = Inferencer.inferGroup(group, prepared);
        let lost: Set<string>[], droppable: number[][];
        try {
            inference.members.forEach(({ scheme }, i) =>
                this.refuseLinearConstant(bodies[i]!.ast, scheme),
            );
            lost = inference.members.map(({ elaboration }) => {
                if (verifyIR) verifyElaboration(elaboration);
                return this.dropRequirements(elaboration);
            });
            droppable = inference.droppable(lost);
        } catch (error) {
            if (error instanceof TypeDiagnostic)
                error.regions = Inferencer.regionsFor(group, error);
            throw error;
        }
        const checked: CheckedExpression[] = [];
        inference.members.forEach((member, i) => {
            const bounds: Bound[] = [...(member.scheme.bounds ?? [])];
            for (const parameter of droppable[i]!)
                if (
                    !bounds.some(
                        (b) =>
                            b.parameter === parameter && impliesPredicate(b.predicate, 'Droppable'),
                    )
                )
                    bounds.unshift({ predicate: 'Droppable', parameter });
            const scheme = bounds.length ? { ...member.scheme, bounds } : member.scheme;
            const elaboration = bounds.length
                ? freezeChecked({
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
                scheme: structuredClone(scheme),
                definitionId: member.elaboration.id,
                elaboration,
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
     * The value of a constant is shared by every read, so it cannot be one that has to be
     * used exactly once. Only the finished type of its function says whether it is.
     */
    private refuseLinearConstant(ast: Linear, { body }: Scheme): void {
        if (ast.type !== 'fn' || !ast.constant) return;
        if (body.tag !== 'fn' || body.result.tag !== 'plain') return;
        const value = body.result.value;
        if (!isLinear(value, this.declaredLinear)) return;
        const error = new TypeDiagnostic(
            'linear-constant',
            ast.loc,
            `The constant \`${ast.name}\` has the linear type \`${printType(
                value,
            )}\`. ${CONSTANT_NOT_LINEAR}`,
        );
        error.help.push('declare it as a function instead, with `fn`, and call that');
        throw error;
    }
    private duplicate(name: string, loc: number): TypeDiagnostic {
        return new TypeDiagnostic('duplicate-definition', loc, `Definition ${name} already exists`);
    }
    lowerTyped(expression: CheckedExpression): IRUnit {
        const stored = this.checked.get(expression);
        if (!stored) throw new Error('Expression was not checked by this checker');
        // The members of a group refer to each other, so they are verified as one. Only lowering
        // reads the imports, so they are listed here rather than kept for every definition.
        const imports = [...this.valueImports(), ...this.constructorImports()];
        const units = stored.group.map((member) =>
            lowerTypedUnit(this.checked.get(member)!.elaboration, imports),
        );
        if (verifyIR)
            verifyTypedProgram({
                schemaVersion: 1,
                phase: 'checked',
                imports,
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
        for (const { stored, name, loc } of definitions)
            this.install(name, stored.scheme, stored.definitionId, loc);
    }
    /** Recovery only: validate and publish the interface, never a fabricated body. */
    recoverSignature(item: Linear & { type: 'fn' }, declaration: Decl): RecoveredSignature {
        const recovered = this.checkSignature(item, declaration);
        this.installSignature(recovered);
        return recovered;
    }
    /** A declared signature that is valid for this checker, which nothing has yet published. */
    private checkSignature(item: Linear & { type: 'fn' }, declaration: Decl): RecoveredSignature {
        if (!item.name || item.name !== declaration.name.text || this.environment.has(item.name))
            throw new TypeDiagnostic(
                'declaration-name',
                declaration.loc,
                'Declaration must name its implementation',
            );
        return this.signatureForRecovery(item, declaration);
    }

    /**
     * The type a signature declares, as the scheme a definition with that signature publishes,
     * in what this checker has defined so far. Nothing is defined: this is a question only.
     */
    signatureScheme(declaration: Decl): Scheme {
        const item: Linear & { type: 'fn' } = {
            type: 'fn',
            name: declaration.name.text,
            args: [],
            body: { type: 'tuple', items: [], loc: declaration.loc },
            loc: declaration.loc,
        };
        return this.signatureForRecovery(item, declaration, false).scheme;
    }

    private signatureForRecovery(
        item: Linear & { type: 'fn' },
        declaration: Decl,
        /** Whether the signature must take as many arguments as `item` does. */
        matchArity = true,
    ): RecoveredSignature {
        if (!item.name || item.name !== declaration.name.text)
            throw new TypeDiagnostic(
                'declaration-name',
                declaration.loc,
                'Declaration must name its implementation',
            );
        const inferencer = new Inferencer(new Group(this.published), undefined, {
            effectAliases: this.effectAliases,
            selected: this.platformSelected,
            aliasDefinitions: this.implementationTypes,
            allowEntryThrows: this.allowEntryThrows,
            onLeniency: this.onLeniency,
        });
        const scheme = inferencer.recoverySignature(item, declaration);
        if (
            scheme.body.tag !== 'fn' ||
            (matchArity && scheme.body.args.length !== item.args.length)
        )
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
        this.install(recovered.item.name!, recovered.scheme, recovered.id, recovered.item.loc);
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
        const contract = ({ body, quantified, bounds, rows, callsOnce, constraints }: Scheme) =>
            importScheme('contract', {
                body,
                quantified,
                bounds,
                rows,
                callsOnce,
                constraints,
            });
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
                return structuralEqual(contract(checked.scheme), contract(recovered.scheme))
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

    define(ast: Linear & { type: 'fn' }, declaration?: Decl): { checked: CheckedExpression } {
        if (!ast.name)
            throw new TypeDiagnostic('unnamed-definition', ast.loc, 'Definition needs a name');
        const checked = this.check(ast, declaration);
        this.publish(checked);
        return { checked };
    }
}

function project(
    type: SemanticType,
    path: Step[],
    /** What a wrapper holds, by its type. */
    held: (type: SemanticType & { tag: 'con' }) => SemanticType | undefined,
): SemanticType | undefined {
    if (!path.length) return type;
    const [step] = path;
    const item =
        step === UNWRAP
            ? type.tag !== 'con'
                ? undefined
                : type.name === OPENED
                  ? type.args[1]
                  : held(type)
            : typeof step === 'string'
              ? type.tag === 'record'
                  ? type.fields.find((f) => f.name === step)?.type
                  : undefined
              : type.tag === 'tuple'
                ? type.items[step!]
                : undefined;
    return item && project(item, path.slice(1), held);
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
