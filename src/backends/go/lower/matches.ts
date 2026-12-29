import { same, type Expr } from '@/src/backend/imperative/code.ts';
import { catchesAll, irrefutable } from '@/src/backend/lens-joins.ts';
import { armPatterns, type IRArmPattern, type IRPattern } from '@/src/typed-ir/typed-ir.ts';
import { expression as code, type Data } from '../storage.ts';
import { goBytes } from '../strings.ts';
import type { Switch } from '@/src/backend/imperative/statements.ts';
import type { Statement } from '../syntax.ts';
import { literal } from './literals.ts';
import type { FunctionState } from './state.ts';
import { read } from './storage.ts';

/** Whether `data`, a value of layout `id`, matches a pattern. `true` where no test is needed. */
function matches(f: FunctionState, p: IRPattern, data: Data, id: string): Expr {
    const { low, storage } = f;
    const { layout, tagOf, unit, variant } = low.layouts;
    const { dot, go, joinCode, payload } = low.code;
    if (p.kind === 'literal')
        return go`${read(low, data, id)} == ${layout(id).kind === 'string' && typeof p.value === 'string' ? goBytes(p.value) : literal(low, p.value, unit.id)}`;
    const fields = layout(id).fields as { layout: string }[];
    if (p.kind === 'tuple')
        return (
            joinCode(
                p.items.map((p, i) => matches(f, p, storage.parts(data)[i]!, fields[i]!.layout)),
                ' && ',
            ) || 'true'
        );
    if (p.kind !== 'constructor') return 'true';
    const n = tagOf(id, p.name),
        held = variant(id, n).layout;
    const itemLayout = (k: number) => (layout(held).fields[k] as { layout: string }).layout;
    const needed = (checks: Expr[]) => checks.filter((check) => !same(check, 'true'));
    if (!Array.isArray(data) && data.constructed) {
        if (data.constructed.name !== p.name) return 'false';
        const contents = data.constructed.payload;
        const checks =
            p.items.length === 1
                ? [matches(f, p.items[0]!, contents, held)]
                : p.items.map((item, k) =>
                      matches(f, item, storage.parts(contents)[k]!, itemLayout(k)),
                  );
        return joinCode(needed(checks), ' && ') || 'true';
    }
    const contents = payload(read(low, data, id), id, n);
    const items =
        p.items.length === 1
            ? [matches(f, p.items[0]!, { expression: contents, layout: held }, held)]
            : p.items.map((item, k) =>
                  matches(
                      f,
                      item,
                      { expression: dot(contents, `item${k}`), layout: itemLayout(k) },
                      itemLayout(k),
                  ),
              );
    return joinCode(
        [go`${dot(read(low, data, id), 'tag')} == ${low.names.tagValue(id, n)}`, ...needed(items)],
        ' && ',
    );
}

/** Whether `data` matches one of the patterns of an arm. */
function matchesAny(f: FunctionState, p: IRArmPattern, data: Data, id: string): Expr {
    const tests = armPatterns(p)
        .map((q) => matches(f, q, data, id))
        .filter((test) => !same(test, 'false'));
    if (tests.some((test) => same(test, 'true'))) return 'true';
    if (tests.length < 2) return tests[0] ?? 'false';
    const { go, joinCode } = f.low.code;
    return joinCode(
        tests.map((test) => go`(${test})`),
        ' || ',
    );
}

type BoolLiteral = Extract<IRPattern, { kind: 'literal' }> & { value: boolean };
const isBool = (p: IRArmPattern): p is BoolLiteral =>
    p.kind === 'literal' && typeof p.value === 'boolean';

/**
 * Arms in order, as the simplest structure that keeps the semantics. A catch-all ends ordered
 * matching (later arms cannot run) and becomes the `else` or `default`; a Bool match tests its
 * condition once; a match on tags or strings is a `switch`. Only a match that can fall through
 * keeps an unmatched-case panic.
 */
export function emitMatch(
    f: FunctionState,
    patterns: IRArmPattern[],
    arms: Statement[][],
    data: Data,
    id: string,
    body: Statement[],
): void {
    const { low } = f;
    const { layout } = low.layouts;
    const { go } = low.code;
    const wildcard = patterns.findIndex(catchesAll);
    const count = wildcard < 0 ? patterns.length : wildcard + 1;
    const used = patterns.slice(0, count);
    const tests = used.slice(0, wildcard < 0 ? count : count - 1);
    const test = (p: BoolLiteral): Expr => {
        const condition = read(low, data, id);
        return p.value ? condition : go`!(${condition})`;
    };
    const [first, second] = tests;
    if (
        layout(id).kind === 'bool' &&
        tests.length === 2 &&
        isBool(first!) &&
        isBool(second!) &&
        first.value !== second.value
    ) {
        body.push({
            kind: 'if',
            arms: [{ condition: test(first), body: arms[0]! }, { body: arms[1]! }],
        });
        return;
    }
    if (emitSwitch(f, tests, arms, wildcard >= 0, data, id, body)) return;
    // A leading catch-all needs no test at all.
    if (catchesAll(used[0]!)) {
        body.push(arms[0]!);
        return;
    }
    const chain: { condition?: Expr; body: Statement[] }[] = used.map((p, n) => {
        if (catchesAll(p)) return { body: arms[n]! };
        const condition =
            layout(id).kind === 'bool' && isBool(p) ? test(p) : matchesAny(f, p, data, id);
        return { condition, body: arms[n]! };
    });
    if (wildcard < 0) chain.push({ body: ['panic("unmatched case")'] });
    body.push({ kind: 'if', arms: chain });
}

/** Matches on a string or a tag with a `switch`, if that is all that `tests` test. */
function emitSwitch(
    { low }: FunctionState,
    tests: IRArmPattern[],
    arms: Statement[][],
    /** The arm after the tests is a catch-all. */
    wildcard: boolean,
    data: Data,
    id: string,
    body: Statement[],
): boolean {
    const { layout, tagOf } = low.layouts;
    const patterns = tests.flatMap(armPatterns);
    const strings =
        layout(id).kind === 'string' &&
        patterns.every((p) => p.kind === 'literal' && typeof p.value === 'string');
    const tags =
        layout(id).kind === 'union' &&
        (Array.isArray(data) || !data.constructed) &&
        patterns.every((p) => p.kind === 'constructor' && p.items.every(irrefutable));
    const labels = tests.map((arm) =>
        armPatterns(arm).map((p) =>
            strings && p.kind === 'literal'
                ? goBytes(p.value as string)
                : tags && p.kind === 'constructor'
                  ? low.names.tagValue(id, tagOf(id, p.name))
                  : '',
        ),
    );
    const distinct = new Set(labels.flat()).size;
    // Duplicate labels need ordered matching, which Go switches reject.
    if (!tests.length || !(strings || tags) || distinct !== patterns.length) return false;
    // A scattered lens carries the same tag, so match on it without rebuilding the union.
    const selector =
        tags && !Array.isArray(data) && data.scattered
            ? code(data.scattered.lens)
            : read(low, data, id);
    const cases: Switch['cases'] = labels.map(([label, ...also], n) => ({
        label,
        ...(also.length ? { also } : {}),
        body: arms[n]!,
    }));
    if (wildcard) cases.push({ body: arms[tests.length]! });
    else if (!tags || distinct !== layout(id).fields.length)
        cases.push({ body: ['panic("unmatched case")'] });
    body.push({
        kind: 'switch',
        subject: tags ? low.code.dot(selector, 'tag') : selector,
        cases,
    });
    return true;
}
