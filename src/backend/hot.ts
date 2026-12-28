/**
 * Hot reload for compiled targets: which functions of a program can be replaced while it runs,
 * and the index each has in the table of function pointers (docs/done/hot-reload-compiled.md).
 *
 * Every version of the program is compiled whole. A replaceable function starts by asking the
 * current table for its slot, and calls what it finds there if that is another function.
 */
import { callableStructure } from '../concrete-ir/callable-structure.ts';
import type { ConcreteCode, ConcreteProgram } from '../concrete-ir/concrete-ir.ts';
import type { SemanticType } from '../frontend/elaborated.ts';
import { ownershipKey, typeKey } from '../typed-ir/typed-ir.ts';
import type { IRUnit } from '../typed-ir/typed-ir.ts';
import { child, key } from '../keys.ts';

/** One replaceable function of one version. */
export type HotSlot = {
    index: number;
    /**
     * What two functions must share to stand in for each other: the instance, its ABI, and how
     * the functions in what it takes and gives are called.
     */
    key: string;
    /** The generic definition the function was made from. */
    definition: string;
    /** The key without the ABI: the definition, its type arguments and its type's ownership. */
    instance: string;
};

/** The table index of each key. An index is never given to another key while the process lives. */
export class HotSlots {
    private readonly indexes = new Map<string, number>();

    get size(): number {
        return this.indexes.size;
    }

    /** The index of `key`, which is the next free one the first time it is asked for. */
    index(key: string): number {
        const known = this.indexes.get(key);
        if (known !== undefined) return known;
        this.indexes.set(key, this.indexes.size);
        return this.indexes.size - 1;
    }
}

/** One emission of the program. Make a new one, with the same `slots`, for each. */
export class HotVersion {
    /** The slots that this version's table fills, by index. The emitter sets them. */
    readonly claimed = new Map<number, HotSlot>();
    /**
     * How the program calls the functions of each type that a host holds (ABI 3), with the type.
     * The bindings have more, but this can be put into words.
     */
    readonly held = new Map<string, { type: SemanticType; called: string }>();

    constructor(
        readonly slots: HotSlots,
        /** Whether this is a module that a running host loads, rather than the host itself. */
        readonly module: boolean,
    ) {}

    /** The slot of each replaceable code, by the code's id. Functions never emitted count too. */
    assign(program: ConcreteProgram): Map<string, HotSlot> {
        return new Map(
            hotKeys(program).map(([code, key]) => [
                code,
                { index: this.slots.index(key.key), ...key },
            ]),
        );
    }

    /** Records what a host of ABI 3 holds of the program. */
    hold({ abis, layouts, publishedFunctions = [] }: ConcreteProgram): void {
        const structure = callableStructure({ abis, layouts });
        for (const { type, layout } of publishedFunctions)
            this.held.set(key('held', child(typeKey(type)), ownershipKey(type)), {
                type,
                called: structure([layout]),
            });
    }

    /** Records that the emitted table fills these slots. */
    claim(slots: Iterable<HotSlot>): void {
        for (const slot of slots) this.claimed.set(slot.index, slot);
    }
}

/** The function whose closure is the value of the unit, if the value is one. */
function rootFunction({ entry }: IRUnit): string | undefined {
    const made = entry.instructions.find((i) => 'out' in i && i.out.id === entry.result);
    return made?.op === 'closure' ? made.function : undefined;
}

/**
 * The codes that are the function of a top-level definition's instance. Constants are among
 * them, being functions without parameters. A closure inside a definition is not: it is
 * replaced when the definition that makes it is.
 */
export function hotRootCodes(program: ConcreteProgram): ConcreteCode[] {
    const roots = new Map(
        program.semantic.program.units
            .filter((unit) => unit.definition !== undefined)
            .map((unit) => [unit.id, rootFunction(unit)]),
    );
    return program.code.filter(
        (code) =>
            !code.captures.length &&
            code.function !== undefined &&
            roots.get(code.unit) === code.function,
    );
}

/** The key of each root code. Two codes with one key say which is which with their own ids. */
function hotKeys(program: ConcreteProgram): [code: string, Omit<HotSlot, 'index'>][] {
    const instances = new Map(program.semantic.instances.map((i) => [i.id, i]));
    const structure = callableStructure(program);
    const keyed = hotRootCodes(program).flatMap((code) => {
        const made = instances.get(code.unit);
        if (!made) return [];
        const instance = key(
            'hot-instance',
            made.source,
            child(key('arguments', ...made.arguments.map((arg) => child(typeKey(arg))))),
            ownershipKey(made.type),
        );
        return [
            {
                code,
                definition: made.source,
                instance,
                parts: key('hot-slot', child(instance), code.abi, structure([code.abi])),
            },
        ];
    });
    const uses = new Map<string, number>();
    for (const { parts } of keyed) uses.set(parts, (uses.get(parts) ?? 0) + 1);
    return keyed.map(({ code, definition, instance, parts }) => [
        code.id,
        {
            key: uses.get(parts) === 1 ? parts : key('hot-slot', child(parts), code.id),
            definition,
            instance,
        },
    ]);
}
