import {
    lensDescriptor,
    loadField,
    unionBox,
    wasmRecordSize,
    wasmScalarSize,
    type FieldAccess,
    fieldAccessCode,
} from '../layout.ts';
import {
    call,
    get,
    i32,
    ins,
    set,
    type Instruction as I,
    type ValueType,
    type WasmFunction,
} from '../syntax.ts';
import {
    add,
    drop,
    load,
    op,
    reborrowTargetName,
    store,
    transparentLensKind,
    trap,
} from '../runtime.ts';

/**
 * Builds one function body in order. Every instruction goes through `emit`, which takes a finished
 * instruction, so an argument that emits (a `words` or `save` call) has already emitted before the
 * instruction it belongs to is appended. Name such a value on its own line before the `emit`, so
 * the order of the output is visible in the code.
 */
export class Builder {
    private body: I[];

    constructor(readonly fn: WasmFunction) {
        this.body = fn.body;
    }
    emit(one: I): void {
        this.body.push(one);
    }
    trap(code: number): void {
        this.body.push(...trap(code));
    }
    /** Returns what `run` emits, which does not reach this body. Nests, so `run` may call `into`. */
    into(run: () => void): I[] {
        const saved = this.body;
        this.body = [];
        run();
        const out = this.body;
        this.body = saved;
        return out;
    }
    local(type: ValueType = 'i32'): string {
        const name = `v${this.fn.locals.length}`;
        this.fn.locals.push({ name, type });
        return name;
    }
    save(value: I, type: ValueType = 'i32'): I {
        const name = this.local(type);
        this.emit(set(name, value));
        return get(name);
    }
    /** A point that `rollback` can restore if an attempted lowering proves unsupported. */
    checkpoint(): { readonly body: number; readonly locals: number } {
        return { body: this.body.length, locals: this.fn.locals.length };
    }
    rollback(point: { readonly body: number; readonly locals: number }): void {
        this.body.length = point.body;
        this.fn.locals.length = point.locals;
    }
    alloc(size: number): I {
        return this.save(call('allocate', i32(Math.max(size, 8))));
    }
    words(values: I[]): I {
        const p = this.alloc(wasmRecordSize(values.length * 4));
        values.forEach((v, n) => this.emit(store(p, v, n * 4)));
        return p;
    }
    scalar(value: I, type: ValueType): I {
        const p = this.alloc(wasmScalarSize);
        this.emit(ins(`${type}.store`, [p, value]));
        return p;
    }
    /** Writes a logical disposer table slot into the header before a boxed pointer. */
    disposerHeader(pointer: I, disposer: I): void {
        this.emit(store(op('i32.sub', pointer, i32(4)), disposer));
    }
    /** Materializes a raw scalar as an eight-byte box, including its disposer header. */
    materializeScalar(value: I, type: ValueType, disposer: I): I {
        const pointer = this.scalar(value, type);
        this.disposerHeader(pointer, disposer);
        return pointer;
    }
    /** Construct a lens descriptor using the physical descriptor offsets from `layout.ts`. */
    /**
     * A tuple lens over `parts`. `fields` are those of the record that the whole tuple reads and
     * writes; the context word lists their access codes, and is 0 where all are word references.
     */
    tupleLens(parts: I[], fields: readonly FieldAccess[]): I {
        const codes = fields.map(fieldAccessCode);
        const context = codes.some(Boolean) ? this.words(codes.map((code) => i32(code))) : 0;
        return this.lens(1, this.words(parts), parts.length, 0, context);
    }
    lens(
        kind: 0 | 1 | 2 | 3 | 4 | 5 | 6,
        target: I,
        n = 0,
        callback: I | number = 0,
        context: I | number = 0,
    ): I {
        const p = this.alloc(lensDescriptor.size);
        const values: [number, I][] = [
            [lensDescriptor.fields.kind, i32(kind)],
            [lensDescriptor.fields.target, target],
            [lensDescriptor.fields.index, i32(n)],
            [
                lensDescriptor.fields.callback,
                typeof callback === 'number' ? i32(callback) : callback,
            ],
            [lensDescriptor.fields.context, typeof context === 'number' ? i32(context) : context],
            [lensDescriptor.fields.done, i32(0)],
        ];
        for (const [offset, value] of values) this.emit(store(p, value, offset));
        return p;
    }
    /**
     * A fresh transparent borrow of `target` (kind 5, no callback, its own finished flag).
     *
     * Invariant: a transparent descriptor's target is never another transparent descriptor.
     * `reborrow_target` collapses one immediate kind-5 link, so `new -> borrowed -> destination`
     * is built as `new -> destination` while `borrowed` stays intact for its other users. Reads
     * and writes delegate to the target unchanged, so removing that hop preserves the location;
     * the stored target pointer keeps later replacements of the location visible.
     *
     * Returning the incoming handle itself instead of a fresh descriptor would be wrong: the
     * handle and its parent would share one finished flag, so finishing either would mark the
     * other finished, `lens_finish` on the child would release the parent's borrow before its
     * restoration ran, and a second finish would be silently skipped. Always allocate anew; the
     * arena keeps the target alive for the whole execution.
     */
    reborrow(target: I): I {
        return this.lens(transparentLensKind, call(reborrowTargetName, target));
    }
    own(value: I): I {
        return this.lens(0, this.words([value]));
    }
    project(lens: I, n: number, context = 0): I {
        return this.lens(2, lens, n, 0, context);
    }
    finish(lens: I): void {
        this.emit(drop(call('lens_finish', lens)));
    }
}

/** `block end { loop label { body } }`: `br end` leaves the loop, and `br label` runs it again. */
export function blockLoop(b: Builder, end: string, label: string, body: I[]): void {
    b.emit({
        op: 'block',
        args: [],
        immediate: end,
        then: [{ op: 'loop', args: [], immediate: label, then: body }],
    });
}

/** A counted loop: `emit` gets the index, which runs from zero to `count` less one. */
export function each(b: Builder, count: I, emit: (index: I) => void): void {
    const k = b.local(),
        label = `loop${b.fn.locals.length}`;
    b.emit(set(k, i32(0)));
    const body = b.into(() => {
        b.emit(ins('br_if', [op('i32.ge_u', get(k), count)], label + 'end'));
        emit(get(k));
        b.emit(set(k, add(get(k), i32(1))));
        b.emit(ins('br', [], label));
    });
    blockLoop(b, label + 'end', label, body);
}

/**
 * Loop over the `cons` cells of a guest `List` (the prelude `nil | cons(head, tail)` union:
 * a union box `[tag, pair]` whose pair is `[head, tail]`), calling `emit` with the pair's
 * reference. It is a plain loop, never a recursive call, so stack use is independent of the
 * list's length.
 */
export function eachCons(
    b: Builder,
    cons: number,
    head: I,
    headField: FieldAccess,
    tailField: FieldAccess,
    emit: (pair: I, headField: FieldAccess, tailField: FieldAccess) => void,
): void {
    const node = b.local(),
        pair = b.local(),
        label = `chain${b.fn.locals.length}`;
    b.emit(set(node, head));
    const body = b.into(() => {
        b.emit(
            ins('br_if', [op('i32.ne', load(get(node), unionBox.tag), i32(cons))], label + 'end'),
        );
        b.emit(set(pair, load(get(node), unionBox.payload)));
        emit(get(pair), headField, tailField);
        b.emit(set(node, loadField(tailField, get(pair))));
        b.emit(ins('br', [], label));
    });
    blockLoop(b, label + 'end', label, body);
}
