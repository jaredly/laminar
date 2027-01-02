import { itemValues, names, type Linear, type Lens, type Term } from './ast.ts';
import { taskStart } from './task-library.ts';
import { walkMode, walkerName } from './where-clauses.ts';

/** The names in scope while walking a body: each binder adds its own on the way in and removes them after. */
class Scope {
    /** How many binders in scope bind each name; the outermost binder's names come first. */
    private readonly bound = new Map<string, number>();
    constructor(names: Iterable<string>) {
        for (const name of names) this.bound.set(name, 1);
    }
    has(name: string): boolean {
        return this.bound.has(name);
    }
    enter(names: readonly string[]): void {
        for (const name of names) this.bound.set(name, (this.bound.get(name) ?? 0) + 1);
    }
    leave(names: readonly string[]): void {
        for (const name of names) {
            const left = this.bound.get(name)! - 1;
            if (left) this.bound.set(name, left);
            else this.bound.delete(name);
        }
    }
    names(): readonly string[] {
        return [...this.bound.keys()];
    }
}

/** Preserve value/lens positions through nested calls; a lens callee is still a value use. */
export function captureUses(
    body: Term,
    bound: Set<string>,
    /** Expressions that are never evaluated, so they use nothing. */
    skipped: (node: Linear) => boolean = () => false,
) {
    const values = new Set<string>(),
        lenses = new Set<string>(),
        /**
         * The member names of `receiver.member(args)` candidates, which are not value uses:
         * they may name a member of the receiver rather than a definition in scope.
         */
        candidates = new Set<string>(),
        /** The members that walk what the loops go over, which are `candidates` too. */
        loops = new Set<string>(),
        /** The node that uses each captured name first. */
        firstUses = new Map<string, Linear | Lens>(),
        /** The lexical names in scope where that first use appears, for spelling suggestions. */
        firstScopes = new Map<string, readonly string[]>();
    const scope = new Scope(bound);
    const linearWith = (bound: readonly string[], n: Linear) => {
        scope.enter(bound);
        linear(n);
        scope.leave(bound);
    };
    const lensWith = (bound: readonly string[], n: Lens) => {
        scope.enter(bound);
        lens(n);
        scope.leave(bound);
    };
    const use = (name: string, lens: boolean, node: Linear | Lens) => {
        if (scope.has(name)) return;
        (lens ? lenses : values).add(name);
        if (!firstUses.has(name)) {
            firstUses.set(name, node);
            firstScopes.set(name, scope.names());
        }
    };
    /** Walks what `n` binds, and gives the names its body sees. */
    const letNames = (n: (Linear | Lens) & { type: 'let' }): string[] => {
        term(n.value);
        return n.pat.type === 'drop' && n.value.type === 'fn' && n.value.name
            ? [n.value.name]
            : names(n.pat);
    };
    const term = (n: Term): void => {
        if (n.type === 'lens') lens(n.lens);
        else linear(n);
    };
    const linear = (n: Linear): void => {
        if (skipped(n)) return;
        switch (n.type) {
            case 'id':
            case 'op':
                use(n.text, false, n);
                return;
            case 'number':
            case 'char':
            case 'bool':
                return;
            case 'string':
                n.interp.forEach((v) => linear(v.value));
                return;
            case 'tuple':
            case 'vector':
                n.items.forEach((v) => linear(v));
                return;
            case 'index':
                linear(n.target);
                term(n.index);
                return;
            case 'field':
                linear(n.target);
                return;
            case 'constructor':
                n.args.forEach((v) => linear(v));
                return;
            case 'record':
                n.fields.forEach((f) => linear(f.value));
                return;
            case 'update':
                itemValues(n.items).forEach((v) => linear(v));
                return;
            case 'need':
                return;
            case 'throw':
                linear(n.value);
                return;
            case 'try':
                linear(n.body);
                n.cases.forEach((c) => linearWith(names(c.pat), c.body));
                return;
            case 'inject':
                linear(n.value);
                linear(n.body);
                return;
            case 'assign':
                lens(n.lens);
                linear(n.value);
                return;
            case 'apply':
                if (n.method) candidates.add(n.method.resolved ?? n.method.name);
                linear(n.fn);
                n.args.forEach((v) => term(v));
                return;
            case 'fn': {
                const args = n.args.flatMap((a) => names(a.pat));
                scope.enter(args);
                term(n.body);
                scope.leave(args);
                return;
            }
            case 'let':
                linearWith(letNames(n), n.body);
                return;
            case 'for':
                // `start..end` is known to be a `Range`, which no member here walks.
                if (!(n.source.type === 'constructor' && n.source.name === 'Range')) {
                    const walker = walkerName(walkMode(n), !!n.key);
                    loops.add(walker);
                    candidates.add(walker);
                }
                term(n.source);
                linearWith(n.key ? [...names(n.key), ...names(n.pat)] : names(n.pat), n.body);
                return;
            case 'case':
                term(n.value);
                n.cases.forEach((c) => linearWith(names(c.pat), c.body));
                return;
        }
    };
    const lens = (n: Lens): void => {
        switch (n.type) {
            case 'id':
                use(n.text, true, n);
                return;
            case 'tuple':
                n.items.forEach((v) => lens(v));
                return;
            case 'constructor':
                n.args.forEach((v) => lens(v));
                return;
            case 'index':
                lens(n.target);
                term(n.index);
                return;
            case 'field':
                lens(n.target);
                return;
            case 'apply':
                if (n.method) candidates.add(n.method.resolved ?? n.method.name);
                linear(n.fn);
                n.args.forEach((v) => term(v));
                return;
            case 'async':
                use(taskStart, false, n);
                linear(n.call);
                return;
            case 'aslens':
                linear(n.value);
                linearWith(names(n.pat), n.body);
                return;
            case 'let':
                lensWith(letNames(n), n.body);
                return;
            case 'case':
                term(n.value);
                n.cases.forEach((c) => lensWith(names(c.pat), c.body));
                return;
        }
    };
    term(body);
    return { values, lenses, candidates, loops, firstUses, firstScopes };
}
