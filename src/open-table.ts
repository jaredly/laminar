import { maxCollectionBytes, maxCollectionLength } from './resource-limits.ts';
import { LaminarTrap } from './runtime/errors.ts';

type Slot<K, V> = Readonly<{ hash: bigint; key: K; value: V }>;

const firstCapacity = 8;
// One host reference per bucket. The backing array and its payloads allocate separately.
const maxCapacity = Math.min(maxCollectionLength, Math.floor(maxCollectionBytes / 8));
const home = (hash: bigint, mask: number): number => Number(hash & BigInt(mask));
const tableLimit = (message: string): never => {
    throw new LaminarTrap('resource-limit', message);
};

/** A table owns its slots. Rehashing and shifting move slot references unchanged. */
export class OpenTable<K, V> {
    private slots?: (Slot<K, V> | undefined)[];
    private count = 0;
    private readonly hash: (key: K) => bigint;
    private readonly equal: (a: K, b: K) => boolean;
    private readonly fail: (message: string) => never;

    constructor(hash: (key: K) => bigint, equal: (a: K, b: K) => boolean, fail = tableLimit) {
        this.hash = hash;
        this.equal = equal;
        this.fail = fail;
    }

    get size(): number {
        return this.count;
    }

    *[Symbol.iterator](): IterableIterator<Slot<K, V>> {
        if (this.slots) for (const slot of this.slots) if (slot) yield slot;
    }

    /** The number of slots, occupied or not. A slot keeps its number until an insert or a removal. */
    get capacity(): number {
        return this.slots?.length ?? 0;
    }

    /** What is in the slot numbered `at`, if anything. */
    at(at: number): Slot<K, V> | undefined {
        return this.slots?.[at];
    }

    /** Replace the value in an occupied slot, giving the one that was there. */
    setValue(at: number, value: V): V {
        const prior = this.slots![at]!;
        this.slots![at] = { ...prior, value };
        return prior.value;
    }

    /**
     * Move an occupied slot out, leaving a gap. A table with gaps cannot be probed: only a loop
     * that owns the table takes from it, and afterwards it is only dropped.
     */
    take(at: number): Slot<K, V> {
        const taken = this.slots![at]!;
        this.slots![at] = undefined;
        this.count--;
        return taken;
    }

    get(key: K): Slot<K, V> | undefined {
        const slots = this.slots;
        return slots?.[this.probe(slots, this.hash(key), key)];
    }

    /** Return the old slot on replacement and retain its key in the table. */
    insert(key: K, value: V): Slot<K, V> | undefined {
        const hash = this.hash(key);
        const slots = this.slots;
        if (slots) {
            const at = this.probe(slots, hash, key);
            const prior = slots[at];
            if (prior) {
                slots[at] = { ...prior, value };
                return prior;
            }
            if (this.count + 1 <= (slots.length * 3) / 4) {
                slots[at] = { hash, key, value };
                this.count++;
                return undefined;
            }
        }
        const grown = this.grow();
        grown[this.probe(grown, hash, key)] = { hash, key, value };
        this.count++;
        return undefined;
    }

    remove(key: K): Slot<K, V> | undefined {
        const slots = this.slots;
        if (!slots) return undefined;
        let hole = this.probe(slots, this.hash(key), key);
        const removed = slots[hole];
        if (!removed) return undefined;
        const mask = slots.length - 1;
        for (let at = (hole + 1) & mask; slots[at]; at = (at + 1) & mask) {
            const slot = slots[at]!;
            const origin = home(slot.hash, mask);
            // Move when the gap is on this key's probe path, including wraparound.
            if (((hole - origin) & mask) < ((at - origin) & mask)) {
                slots[hole] = slot;
                hole = at;
            }
        }
        slots[hole] = undefined;
        this.count--;
        return removed;
    }

    clear(): void {
        this.slots?.fill(undefined);
        this.count = 0;
    }

    copy(copyKey: (key: K) => K, copyValue: (value: V) => V): OpenTable<K, V> {
        const result = new OpenTable<K, V>(this.hash, this.equal, this.fail);
        result.slots = this.slots?.map(
            (slot) =>
                slot && { hash: slot.hash, key: copyKey(slot.key), value: copyValue(slot.value) },
        );
        result.count = this.count;
        return result;
    }

    private probe(slots: (Slot<K, V> | undefined)[], hash: bigint, key: K): number {
        const mask = slots.length - 1;
        let at = home(hash, mask);
        for (let slot = slots[at]; slot; slot = slots[at]) {
            if (slot.hash === hash && this.equal(slot.key, key)) break;
            at = (at + 1) & mask;
        }
        return at;
    }

    private grow(): (Slot<K, V> | undefined)[] {
        const capacity = this.slots ? this.slots.length * 2 : firstCapacity;
        if (capacity > maxCapacity) this.fail('hash table exceeds the supported collection size');
        const result = new Array<Slot<K, V> | undefined>(capacity);
        const mask = capacity - 1;
        for (const slot of this) {
            let at = home(slot.hash, mask);
            while (result[at]) at = (at + 1) & mask;
            result[at] = slot;
        }
        this.slots = result;
        return result;
    }
}
