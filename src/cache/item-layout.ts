// Source positions in cached items (docs/done/aggressive-caching.md, Phase 3).
//
// An item's key ignores where it is written, so the same text can be stored for one layout of a
// file and be found again in another: after an edit above it, or a reflow inside it. What was
// stored carries the offsets of the first layout. `collectLayout` lists the offsets the written
// item holds, in an order that depends only on its text, so the list of the stored layout and the
// list of the current one pair up, offset by offset. `layoutRebase` turns that pairing into a
// function from stored offsets to current ones, and `rebaseValue` applies it to whatever was
// stored: every number under a key `loc` or `end`, which is where the checker keeps positions.

/** The keys that hold an offset into the source, in the syntax tree and in everything made of it. */
const POSITION_KEYS: ReadonlySet<string> = new Set(['loc', 'end']);

/**
 * The offsets in `trees`, in the order of a walk that takes the keys of an object sorted.
 * Two trees that are the same apart from where they were written give lists of the same
 * length, which pair offset by offset.
 */
export function collectLayout(trees: readonly unknown[]): number[] {
    const found: number[] = [];
    const visit = (value: unknown): void => {
        if (!value || typeof value !== 'object') return;
        if (Array.isArray(value)) {
            for (const child of value) visit(child);
            return;
        }
        const keys = Object.keys(value).sort();
        for (const key of keys) {
            const child = (value as Record<string, unknown>)[key];
            if (POSITION_KEYS.has(key) && typeof child === 'number') found.push(child);
            else visit(child);
        }
    };
    for (const tree of trees) visit(tree);
    return found;
}

/** A stored offset as it is in the current file. Offsets that are no position are left alone. */
export type Rebase = (offset: number) => number;

/**
 * How to move the offsets stored for `from` to where `to` has them, or `undefined` when the two
 * layouts do not pair up (so the stored item cannot be used), or `'same'` when they are equal.
 *
 * An offset the layout names is moved by what its token moved. One it does not name, such as the
 * end of a token whose start is named, is moved as the nearest named offset before it was: it
 * lies in the same token.
 */
export function layoutRebase(
    from: readonly number[],
    to: readonly number[],
): Rebase | 'same' | undefined {
    if (from.length !== to.length) return undefined;
    let same = true;
    for (let i = 0; i < from.length; i++) {
        if (from[i] !== to[i]) {
            same = false;
            break;
        }
    }
    if (same) return 'same';
    const shifts = new Map<number, number>();
    for (let i = 0; i < from.length; i++) {
        const shift = to[i]! - from[i]!;
        const known = shifts.get(from[i]!);
        // One stored offset meaning two places now: the layouts did not pair up.
        if (known !== undefined && known !== shift) return undefined;
        shifts.set(from[i]!, shift);
    }
    const offsets = [...shifts.keys()].sort((a, b) => a - b);
    const moves = offsets.map((offset) => shifts.get(offset)!);
    // Positions only ever move together: a token that is later stays later.
    for (let i = 1; i < offsets.length; i++)
        if (offsets[i]! + moves[i]! < offsets[i - 1]! + moves[i - 1]!) return undefined;
    if (moves.every((move) => move === moves[0])) {
        const move = moves[0] ?? 0;
        return (offset) => (offset < 0 ? offset : offset + move);
    }
    return (offset) => {
        // A negative offset stands for no position at all.
        if (offset < 0) return offset;
        let low = 0,
            high = offsets.length - 1,
            at = 0;
        while (low <= high) {
            const mid = (low + high) >> 1;
            if (offsets[mid]! <= offset) {
                at = mid;
                low = mid + 1;
            } else high = mid - 1;
        }
        return offset + moves[at]!;
    };
}

/**
 * `value` with every position moved. What holds no position, or holds only positions that stay
 * where they are, is shared with `value` rather than copied. An object that `value` holds in
 * several places is moved once, and the result is one object in all of them.
 */
export function rebaseValue<T>(
    value: T,
    rebase: Rebase,
    /** What each string becomes, where the stored value names things by an id that is now another. */
    rename?: (text: string) => string,
): T {
    /** What each object met so far became. */
    const moved = new Map<object, unknown>();
    const move = (value: unknown): unknown => {
        if (typeof value === 'string') return rename ? rename(value) : value;
        if (!value || typeof value !== 'object') return value;
        let result = moved.get(value);
        if (result === undefined) moved.set(value, (result = moveParts(value)));
        return result;
    };
    const moveParts = (value: object): unknown => {
        if (Array.isArray(value)) {
            let copy: unknown[] | undefined;
            for (let i = 0; i < value.length; i++) {
                const child = move(value[i]);
                if (child !== value[i]) (copy ??= value.slice())[i] = child;
            }
            return copy ?? value;
        }
        if (value instanceof Map) {
            let copy: Map<unknown, unknown> | undefined;
            for (const [key, entry] of value) {
                const child = move(entry);
                if (child !== entry) (copy ??= new Map(value)).set(key, child);
            }
            return copy ?? value;
        }
        if (value instanceof Set) {
            let copy: Set<unknown> | undefined;
            for (const entry of value) {
                const child = move(entry);
                if (child === entry) continue;
                copy ??= new Set(value);
                copy.delete(entry);
                copy.add(child);
            }
            return copy ?? value;
        }
        let copy: Record<string, unknown> | undefined;
        for (const key of Object.keys(value)) {
            const entry = (value as Record<string, unknown>)[key];
            const child =
                POSITION_KEYS.has(key) && typeof entry === 'number' ? rebase(entry) : move(entry);
            if (child !== entry) (copy ??= { ...value })[key] = child;
        }
        return copy ?? value;
    };
    return move(value) as T;
}
