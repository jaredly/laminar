import { itemValues, names, type ArmPat, type Linear, type Lens, type Term } from './ast.ts';
import { taskStart } from './task-library.ts';
import { walkMode, walkerName } from './where-clauses.ts';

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
        firstScopes = new Map<string, ReadonlySet<string>>();
    const bind = (scope: Set<string>, pat: ArmPat) => new Set([...scope, ...names(pat)]);
    const use = (name: string, scope: Set<string>, lens: boolean, node: Linear | Lens) => {
        if (scope.has(name)) return;
        (lens ? lenses : values).add(name);
        if (!firstUses.has(name)) {
            firstUses.set(name, node);
            firstScopes.set(name, scope);
        }
    };
    const letScope = (n: (Linear | Lens) & { type: 'let' }, scope: Set<string>) => {
        term(n.value, scope);
        return n.pat.type === 'drop' && n.value.type === 'fn' && n.value.name
            ? new Set([...scope, n.value.name])
            : bind(scope, n.pat);
    };
    const term = (n: Term, scope: Set<string>): void => {
        if (n.type === 'lens') lens(n.lens, scope);
        else linear(n, scope);
    };
    const linear = (n: Linear, scope: Set<string>): void => {
        if (skipped(n)) return;
        switch (n.type) {
            case 'id':
            case 'op':
                use(n.text, scope, false, n);
                return;
            case 'number':
            case 'char':
            case 'bool':
                return;
            case 'string':
                n.interp.forEach((v) => linear(v.value, scope));
                return;
            case 'tuple':
            case 'vector':
                n.items.forEach((v) => linear(v, scope));
                return;
            case 'index':
                linear(n.target, scope);
                term(n.index, scope);
                return;
            case 'field':
                linear(n.target, scope);
                return;
            case 'constructor':
                n.args.forEach((v) => linear(v, scope));
                return;
            case 'record':
                n.fields.forEach((f) => linear(f.value, scope));
                return;
            case 'update':
                itemValues(n.items).forEach((v) => linear(v, scope));
                return;
            case 'need':
                return;
            case 'throw':
                linear(n.value, scope);
                return;
            case 'try':
                linear(n.body, scope);
                n.cases.forEach((c) => linear(c.body, bind(scope, c.pat)));
                return;
            case 'inject':
                linear(n.value, scope);
                linear(n.body, scope);
                return;
            case 'assign':
                lens(n.lens, scope);
                linear(n.value, scope);
                return;
            case 'apply':
                if (n.method) candidates.add(n.method.resolved ?? n.method.name);
                linear(n.fn, scope);
                n.args.forEach((v) => term(v, scope));
                return;
            case 'fn':
                term(n.body, new Set([...scope, ...n.args.flatMap((a) => names(a.pat))]));
                return;
            case 'let':
                linear(n.body, letScope(n, scope));
                return;
            case 'for':
                // `start..end` is known to be a `Range`, which no member here walks.
                if (!(n.source.type === 'constructor' && n.source.name === 'Range')) {
                    const walker = walkerName(walkMode(n), !!n.key);
                    loops.add(walker);
                    candidates.add(walker);
                }
                term(n.source, scope);
                linear(n.body, bind(n.key ? bind(scope, n.key) : scope, n.pat));
                return;
            case 'case':
                term(n.value, scope);
                n.cases.forEach((c) => linear(c.body, bind(scope, c.pat)));
                return;
        }
    };
    const lens = (n: Lens, scope: Set<string>): void => {
        switch (n.type) {
            case 'id':
                use(n.text, scope, true, n);
                return;
            case 'tuple':
                n.items.forEach((v) => lens(v, scope));
                return;
            case 'constructor':
                n.args.forEach((v) => lens(v, scope));
                return;
            case 'index':
                lens(n.target, scope);
                term(n.index, scope);
                return;
            case 'field':
                lens(n.target, scope);
                return;
            case 'apply':
                if (n.method) candidates.add(n.method.resolved ?? n.method.name);
                linear(n.fn, scope);
                n.args.forEach((v) => term(v, scope));
                return;
            case 'async':
                use(taskStart, scope, false, n);
                linear(n.call, scope);
                return;
            case 'aslens':
                linear(n.value, scope);
                linear(n.body, bind(scope, n.pat));
                return;
            case 'let':
                lens(n.body, letScope(n, scope));
                return;
            case 'case':
                term(n.value, scope);
                n.cases.forEach((c) => lens(c.body, bind(scope, c.pat)));
                return;
        }
    };
    term(body, bound);
    return { values, lenses, candidates, loops, firstUses, firstScopes };
}
