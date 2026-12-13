// Implicit `main` for platform applications (Part 1 of docs/plans/implicit-main.md).
//
// A pure rewrite of the root file's items: the top-level expressions become the body of a
// synthesized `fn main`, placed where the first expression stood. The parsed items are never
// mutated, because `parseSource` results are reused. Every `loc` is kept, so diagnostics inside
// the script point at the script.
import { isHeader, isTypeDecl, type Linear, type TopItem } from './frontend/ast.ts';

export type ImplicitMainResult =
    /** Not eligible; the items are unchanged. */
    | { kind: 'none' }
    /** The rewritten items, with the location of the synthesized `main`. */
    | { kind: 'wrapped'; items: TopItem[]; loc: number }
    /**
     * A refusal, at a location in the file. `code` is the bare diagnostic code; the caller adds
     * the `platform/` prefix when it reports it.
     */
    | { kind: 'error'; code: string; message: string; loc: number; mainLoc?: number };

/** Everything at the top of a file that is not a top-level expression. */
const isDefinition = (item: TopItem): boolean =>
    isTypeDecl(item) ||
    isHeader(item) ||
    ['fn', 'decl', 'impl', 'const', 'derive', 'test', 'rejects', 'import'].includes(item.type);

const isExpression = (item: TopItem): item is Linear => !isDefinition(item);

/**
 * A `main` definition for the implicit-main rule: a top-level `fn` or `decl` of that name. A
 * `const`, a type or an import named `main` is not one, so the existing duplicate and conflict
 * diagnostics apply to it and the expressions are left alone.
 */
const definesMain = (item: TopItem): boolean =>
    (item.type === 'fn' && item.name === 'main') ||
    (item.type === 'decl' && item.name.text === 'main');

/** Anything at the top of the file that binds the name `main` in any way. */
const namesMain = (item: TopItem): boolean => {
    switch (item.type) {
        case 'fn':
            return item.name === 'main';
        case 'decl':
        case 'const':
            return item.name.text === 'main';
        case 'type-alias':
        case 'nominal':
            return item.name.text === 'main';
        case 'import': {
            const path = item.path.split('/').at(-1)?.replace(/\.lm$/, '') ?? '';
            return item.alias?.text === 'main' || path === 'main';
        }
        default:
            return false;
    }
};

/**
 * Rewrite a root file's items so the platform's `main` is implicit, or say why not.
 *
 * `arity` is the argument count of the contract's `main`; `linkStart` is the source offset from
 * which the text is appended by linking (`entry.lm` and the platform check probes), which is not
 * user code and never becomes part of `main`.
 */
export function wrapImplicitMain(
    items: readonly TopItem[],
    options: { arity: number; linkStart: number; allowEmpty?: boolean },
): ImplicitMainResult {
    const { arity, linkStart } = options;
    // The appended link and probe text is not user code, whatever it contains.
    const written = items.filter((item) => item.loc < linkStart);
    const expressions = written.filter(isExpression);
    const defined = written.find(definesMain);
    if (defined) {
        // Rule 5: expressions beside a defined `main` never run; report at the first one.
        if (!expressions.length) return { kind: 'none' };
        return {
            kind: 'error',
            code: 'unreachable-top-level-expression',
            message: 'Top-level expressions in this application never run',
            loc: expressions[0]!.loc,
            mainLoc: defined.loc,
        };
    }
    if (written.some(namesMain)) return { kind: 'none' };
    const [first] = expressions;
    if (!first) {
        if (!options.allowEmpty || arity !== 0) return { kind: 'none' };
        // A bundled default application may consist only of definitions or tests.
        // It has no authored span; keep it out of the editor's item listing.
        const loc = linkStart;
        const main: TopItem = {
            type: 'fn',
            name: 'main',
            args: [],
            body: { type: 'tuple', items: [], loc },
            loc,
        };
        return { kind: 'wrapped', items: [main, ...items], loc };
    }
    // Rule 2: a `main` that takes arguments cannot be implicit.
    if (arity > 0) {
        return {
            kind: 'error',
            code: 'implicit-main-args',
            message:
                "This platform's `main` takes arguments, so it cannot be implicit. Define `fn main(...)`.",
            loc: first.loc,
        };
    }
    // Fold right-to-left into block sequencing, the way a block does it: earlier values are
    // dropped, and the last expression is the tail (the result).
    let body: Linear = expressions[expressions.length - 1]!;
    for (let i = expressions.length - 2; i >= 0; i--) {
        const value = expressions[i]!;
        body = {
            type: 'let',
            pat: { type: 'drop', loc: value.loc },
            value,
            body,
            loc: value.loc,
        };
    }
    // `ann` stays unset so the body is inferred and the platform probe reports mismatches.
    const main: TopItem = { type: 'fn', name: 'main', args: [], body, loc: first.loc };
    // Place the function where the first expression stood; keep everything else, including any
    // appended text at or after `linkStart`, and never mutate the input items.
    const folded: ReadonlySet<object> = new Set(expressions.slice(1));
    const wrapped = items.flatMap((item) => {
        if (folded.has(item)) return [];
        if (item === first) return [main];
        return [item];
    });
    return { kind: 'wrapped', items: wrapped, loc: first.loc };
}
