import type { AssignedPlace, Lens, Linear } from './ast.ts';
import { key } from '../keys.ts';

/**
 * Read-before-write indexed assignment. An index lens borrows its vector for as long as it is
 * active, so `v[i] := dup(~v[j])` would need the vector twice at once. Where the assigned value
 * only reads that vector, the assignment is rewritten to the form that reads first:
 *
 *     { let %index = i
 *       let %value = dup(~v[j])
 *       v[%index] := %value }
 *
 * The destination's indexes run first, left to right and once each, then the value; only then is
 * the destination focused, which is when its indexes are checked. Nothing holds an element
 * across the read, so equal and unequal indexes need no telling apart.
 *
 * A read is `dup(~place)`, `Vector.size(~place)` or its dot form `place.size()`, which can
 * neither resize, replace nor move what it borrows. Any other use of the destination's root
 * leaves the assignment as written, for the borrow rules to refuse.
 *
 * An assignment to a field of an element, `v[i].x := e`, is always rewritten: `e` runs before the
 * element is borrowed, whatever it does. If `e` takes `v` away, the destination reports it.
 *
 * The assigned value needs a mutable binding. An index is only read.
 */
export function normalizeAssignments(
    source: Linear,
    readers: ReadonlySet<string>,
    methodReaders: ReadonlySet<string> = new Set(),
): Linear {
    // Under a local that hides a native reader, nothing is known to be a read.
    const hidden = binds(source, readers);
    let next = 0;
    const visit = (n: any): any => {
        if (!n || typeof n !== 'object') return n;
        if (Array.isArray(n)) return n.map(visit);
        const copy: any = Object.fromEntries(
            Object.entries(n).map(([k, v]) => [k, k === 'typ' || k === 'ann' ? v : visit(v)]),
        );
        return copy.type === 'assign' ? rewrite(copy) : copy;
    };
    const rewrite = (n: Linear & { type: 'assign' }): Linear => {
        const destination = place(n.lens);
        if (!destination?.indexed) return n;
        if (!destination.part) {
            const reads: Place[] = [];
            if (hidden || !onlyReads(n.value, destination.root, reads, readers, methodReaders))
                return n;
            // A read of a sibling field never needed the destination's borrow to wait.
            if (!reads.some((read) => overlaps(read.fields, destination.fields))) return n;
        }
        const bindings: { name: string; value: any; mut: boolean; loc: number }[] = [];
        const temporary = (value: any, kind: string, mut: boolean) => {
            const name = `%${kind}${next++}`;
            bindings.push({ name, value, mut, loc: value.loc });
            return { type: 'id' as const, text: name, loc: value.loc };
        };
        // Indexes are bound outermost first, which is the order they are written in.
        const indexes = (lens: any): any => {
            if (lens.type === 'id') return lens;
            const target = indexes(lens.target);
            return lens.type === 'index'
                ? { ...lens, target, index: temporary(lens.index, 'index', false) }
                : { ...lens, target };
        };
        const lens = indexes(n.lens) as Lens;
        const value = temporary(n.value, 'value', true);
        return bindings.reduceRight<Linear>(
            (body, b) => ({
                type: 'let',
                pat: { type: 'id', text: b.name, loc: b.loc },
                value: b.value,
                body,
                ...(b.mut ? { mut: true, assigns: assignedPlace(n.lens) } : {}),
                loc: n.loc,
            }),
            { ...n, lens, value },
        );
    };
    return visit(source);
}

type Place = {
    root: string;
    /** The fields from the root to the first index, which say what part of it is borrowed. */
    fields: string[];
    indexed: boolean;
    /** Whether it is a field of an element, as against an element. */
    part: boolean;
    /** The index expressions, which run before the place is focused. */
    indexes: unknown[];
};

/** A chain of fields and indexes from a name, or undefined for any other lens. */
function place(n: any): Place | undefined {
    if (n?.type === 'id')
        return { root: n.text, fields: [], indexed: false, part: false, indexes: [] };
    if (n?.type !== 'index' && n?.type !== 'field') return undefined;
    const target = place(n.target);
    if (!target) return undefined;
    if (n.type === 'index')
        return {
            ...target,
            indexed: true,
            part: false,
            indexes: [...target.indexes, n.index],
        };
    return target.indexed
        ? { ...target, part: true }
        : {
              ...target,
              fields: [...target.fields, key('field', String(n.name?.text ?? n.name))],
          };
}

/** The place `n` names, which `place` accepted, as plain data. */
function assignedPlace(n: Lens): AssignedPlace {
    if (n.type === 'id') return { root: n.text, steps: [] };
    if (n.type !== 'index' && n.type !== 'field') throw new Error('Expected a place');
    const { root, steps } = assignedPlace(n.target);
    return { root, steps: [...steps, n.type === 'index' ? { element: true } : { field: n.name }] };
}

/** Whether one path of fields leads to, or passes through, what the other does. */
const overlaps = (a: string[], b: string[]) =>
    a.every((field, i) => i >= b.length || field === b[i]);

/** Whether every use of `root` in `n` is inside a read, collecting the places read. */
function onlyReads(
    n: any,
    root: string,
    reads: Place[],
    readers: ReadonlySet<string>,
    methodReaders: ReadonlySet<string>,
): boolean {
    if (!n || typeof n !== 'object') return true;
    if (Array.isArray(n)) return n.every((v) => onlyReads(v, root, reads, readers, methodReaders));
    if (
        n.type === 'apply' &&
        n.method &&
        n.fn?.type === 'field' &&
        n.args.length === 0 &&
        methodReaders.has(n.method.name)
    ) {
        const read = place(n.fn.target);
        if (read) {
            if (read.root === root) reads.push(read);
            return read.indexes.every((index) =>
                onlyReads(index, root, reads, readers, methodReaders),
            );
        }
    }
    if (
        n.type === 'apply' &&
        n.fn?.type === 'id' &&
        readers.has(n.fn.text) &&
        n.args.length === 1
    ) {
        const argument = n.args[0];
        const read = argument?.type === 'lens' ? place(argument.lens) : undefined;
        if (read) {
            if (read.root === root) reads.push(read);
            return read.indexes.every((index) =>
                onlyReads(index, root, reads, readers, methodReaders),
            );
        }
    }
    if ((n.type === 'id' || n.type === 'op') && n.text === root) return false;
    return Object.entries(n).every(
        ([k, v]) => k === 'typ' || k === 'ann' || onlyReads(v, root, reads, readers, methodReaders),
    );
}

/** Whether anything in `n` binds one of `names`. */
function binds(n: any, names: ReadonlySet<string>): boolean {
    if (!n || typeof n !== 'object') return false;
    if (Array.isArray(n)) return n.some((v) => binds(v, names));
    const patterns = ['let', 'aslens', 'for'].includes(n.type) ? [n.key, n.pat] : [];
    const parameters = [...(n.type === 'fn' ? n.args : []), ...(n.cases ?? [])].map((a) => a.pat);
    const named = (p: any): boolean =>
        !!p &&
        typeof p === 'object' &&
        ((p.type === 'id' && names.has(p.text)) || Object.values(p).some(named));
    return (
        [...patterns, ...parameters].some(named) || Object.values(n).some((v) => binds(v, names))
    );
}
