export function kernel(input: ArrayLike<number>) {
    type Slot = { key: number; value: number };
    // Undefined ends a probe. Null marks a deleted entry.
    let slots = new Array<Slot | null | undefined>(8),
        live = 0;
    function find(key: number) {
        let at = (key * 17) % slots.length,
            tomb = -1;
        for (let step = 0; step < slots.length; step++, at = (at + 1) % slots.length) {
            const slot = slots[at];
            if (slot === undefined) return tomb < 0 ? at : tomb;
            if (slot === null) {
                if (tomb < 0) tomb = at;
            } else if (slot.key === key) return at;
        }
        return tomb;
    }
    return Array.from(input, (code) => {
        const op = code % 3,
            key = Math.floor(code / 3) % 23;
        if (op === 0 && live * 2 >= slots.length) {
            const old = slots;
            slots = new Array(old.length * 2);
            for (const slot of old) if (slot) slots[find(slot.key)] = slot;
        }
        const at = find(key),
            slot = slots[at];
        if (op === 0) {
            if (!slot) live++;
            const value = Math.floor(code / 69);
            slots[at] = { key, value };
            return value;
        }
        if (!slot) return -1;
        if (op === 2) {
            slots[at] = null;
            live--;
        }
        return slot.value;
    });
}
