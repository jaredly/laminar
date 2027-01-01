/**
 * The swap key of one build of a browser program (docs/done/browser-dev-server.md). A page may
 * give values made by an older build to a newer one only if every such value means the same to
 * both, which is so when their keys are equal. Nothing here is a check that a value is valid: a
 * difference that is left out lets new code misread old values, while one too many only costs a
 * reload. So everything a type says is in the key, whether or not it is known to matter, and what
 * is not understood throws.
 *
 * `abiFingerprint` and `typeKey` name a nominal type without what it holds (the first does so for
 * an opaque type only), so the declared layouts are walked here.
 */
import { canonicalJson, compareCodePoints } from '../boundary/fingerprint.ts';
import type { ValidatedBoundary } from '../boundary/types.ts';
import { CHANNEL, FIXED_NAME, REPLACEABLE_NAME } from '../core/semantic.ts';
import type { SemanticFlow, SemanticType } from '../core/semantic.ts';
import { constructorDefinition } from '../definition-names.ts';
import { effectsFingerprint } from '../runtime/fingerprint.ts';
import { isScalarType } from '../scalars.ts';
import { stableHash } from '../stable-hash.ts';
import { structuralEqual } from '../structural-equal.ts';
import {
    constructorsOfType,
    findScheme,
    type IRNominalType,
    type TypedProgram,
} from '../typed-ir/typed-ir.ts';

export type SwapKeyInput = {
    boundary: ValidatedBoundary;
    /**
     * Whether the program was emitted in suspending mode, where a function returns a run and not
     * its result: `TsLowered.suspending`.
     */
    suspending: boolean;
    /** The generated files a host imports. Their order does not matter. */
    files: readonly { path: string; text: string }[];
};

/** Two builds with the same key can exchange every value a host can hold. */
export function swapKey({ boundary, suspending, files }: SwapKeyInput): string {
    const paths = new Set(files.map((f) => f.path));
    if (paths.size !== files.length) throw new Error('Two generated files have the same path');
    const { program } = boundary;
    const layouts = new Layouts(program);
    const signatures = (entries: readonly (readonly [id: string, signature: SemanticType])[]) =>
        [...entries]
            .sort(([a], [b]) => compareCodePoints(a, b))
            .map(([id, signature]) => [id, layouts.describe(signature)]);
    return stableHash(
        canonicalJson({
            abi: boundary.abiFingerprint,
            // Decides whether an `Int` is a number or a bigint.
            ints: program.ints ?? 'default',
            suspending,
            exports: signatures(boundary.roots.map((r) => [r.definition, r.signature])),
            operations: signatures(boundary.operations.map((o) => [o.id, o.signature])),
            // Last, once the signatures have said which types are reached.
            types: layouts.reached(),
            files: [...files]
                .sort((a, b) => compareCodePoints(a.path, b.path))
                .map((f) => [f.path, f.text]),
        }),
    );
}

/** Types whose values only the runtime makes and reads, by how many arguments each takes. */
const RUNTIME_TYPES: ReadonlyMap<string, number> = new Map([
    ['Vector', 1],
    ['Map', 2],
    ['Set', 1],
    ['StringBuilder', 0],
    [CHANNEL, 1],
    // Not types of values: whether the whole value of a lens can be replaced.
    [REPLACEABLE_NAME, 0],
    [FIXED_NAME, 0],
]);

/** A type to `canonicalJson`, with each nominal type by name. */
type Described = readonly unknown[];

/**
 * Describes types, and then the declaration of each nominal type they reach. A declaration is
 * described once, with its parameters as variables, and the arguments of each use are described
 * where they occur. So a recursive type ends, even one that holds itself at other arguments.
 */
class Layouts {
    readonly #program: TypedProgram;
    readonly #nominals: ReadonlyMap<string, IRNominalType>;
    /** The nominal types met so far. */
    readonly #met = new Set<string>();

    constructor(program: TypedProgram) {
        this.#program = program;
        this.#nominals = new Map((program.nominalTypes ?? []).map((t) => [t.name, t]));
    }

    /** `type`, which is read alone: its variables and effect sets are its own. */
    describe(type: SemanticType): Described {
        const variables = new Map<string, number>();
        // Effects change nothing about a value, but a held closure may now perform more than its
        // type says.
        return [this.#type(type, variables), effectsFingerprint(type)];
    }

    /** The layout of every type met, and of every type those reach. */
    reached(): Described {
        const layouts = new Map<string, Described>();
        // Describing a layout may meet more types, which a `Set` visits in the same loop.
        for (const name of this.#met) layouts.set(name, this.#layout(name));
        return [...layouts].sort(([a], [b]) => compareCodePoints(a, b));
    }

    #layout(name: string): Described {
        const {
            name: _,
            cases,
            parameters,
            linear,
            opaque,
            resource,
            deriveEq,
            ...others
        } = this.#nominals.get(name)!;
        nothingElse(others);
        const { imports } = this.#program;
        // An opaque type has its cases here too, as its own module sees them.
        const constructors = constructorsOfType(imports, name);
        if (!structuralEqual(constructors, cases))
            throw new Error(`The program does not say what the cases of ${name} hold`);
        return [
            parameters,
            { linear, opaque, resource, equality: !!deriveEq },
            cases.map((tag) => {
                const type = findScheme(imports, constructorDefinition(name, tag))!.type;
                if (
                    type.tag !== 'fn' ||
                    type.result.tag !== 'plain' ||
                    type.result.value.tag !== 'con' ||
                    type.result.value.name !== name
                )
                    throw new Error(`${tag} is not a constructor of ${name}`);
                return [tag, this.describe(type)];
            }),
        ];
    }

    #type(type: SemanticType, variables: Map<string, number>): Described {
        const each = (types: readonly SemanticType[]) => types.map((t) => this.#type(t, variables));
        const rest = (row: SemanticType | undefined) => (row ? this.#type(row, variables) : null);
        switch (type.tag) {
            case 'variable': {
                const { tag, id, rigid, ...others } = type;
                nothingElse(others);
                // By where it is first met, since its name is the checker's own.
                if (!variables.has(id)) variables.set(id, variables.size);
                return [tag, variables.get(id)!, rigid];
            }
            case 'con': {
                const { tag, name, args, ...others } = type;
                nothingElse(others);
                this.#meet(name, args.length);
                return [tag, name, each(args)];
            }
            case 'tuple': {
                const { tag, items, ...others } = type;
                nothingElse(others);
                return [tag, each(items)];
            }
            case 'record': {
                const { tag, fields, rest: row, ...others } = type;
                nothingElse(others);
                return [tag, fields.map((f) => [f.name, this.#type(f.type, variables)]), rest(row)];
            }
            case 'union': {
                const { tag, row, ...others } = type;
                nothingElse(others);
                return [tag, this.#type(row, variables)];
            }
            case 'fn': {
                // `describe` has the effects.
                const { tag, args, result, capture, needs, throws, effects: _, ...rest_ } = type;
                const { released, ...others } = rest_;
                nothingElse(others);
                return [
                    tag,
                    // First, so that a constructor's variables are numbered by its type's own.
                    this.#flow(result, variables),
                    args.map((a) => this.#flow(a, variables)),
                    capture ?? null,
                    rest(needs),
                    rest(throws),
                    ...(released ? [released] : []),
                ];
            }
            case 'needs': {
                const { tag, entries, rest: row, ...others } = type;
                nothingElse(others);
                return [
                    tag,
                    entries.map((e) => [e.name, this.#type(e.type, variables)]),
                    rest(row),
                ];
            }
            default:
                return unknown('type', type);
        }
    }

    #flow(flow: SemanticFlow, variables: Map<string, number>): Described {
        switch (flow.tag) {
            case 'plain': {
                const { tag, value, mode, ...others } = flow;
                nothingElse(others);
                return [tag, this.#type(value, variables), mode ?? null];
            }
            case 'flow': {
                const {
                    tag,
                    read,
                    write,
                    replaceable,
                    replaceability,
                    lensMode,
                    effects: _,
                    ...others
                } = flow;
                nothingElse(others);
                return [
                    tag,
                    this.#type(read, variables),
                    this.#type(write, variables),
                    replaceable ?? null,
                    replaceability ? this.#type(replaceability, variables) : null,
                    lensMode ?? null,
                ];
            }
            default:
                return unknown('position', flow);
        }
    }

    #meet(name: string, args: number): void {
        const parameters =
            this.#nominals.get(name)?.parameters ??
            (isScalarType(name) ? 0 : RUNTIME_TYPES.get(name));
        if (parameters === undefined) throw new Error(`The layout of the type ${name} is unknown`);
        if (parameters !== args)
            throw new Error(`The type ${name} takes ${parameters} arguments, not ${args}`);
        if (this.#nominals.has(name)) this.#met.add(name);
    }
}

/** Fails to compile when a type gains a property that is not described above. */
function nothingElse(_others: Record<string, never>): void {}

function unknown(what: string, value: never): never {
    throw new Error(`Unknown ${what} ${JSON.stringify(value)}`);
}
