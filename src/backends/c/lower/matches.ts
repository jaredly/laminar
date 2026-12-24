import { same, type Expr } from '@/src/backend/imperative/code.ts';
import { irrefutable } from '@/src/backend/lens-joins.ts';
import type { IRPattern } from '@/src/typed-ir/typed-ir.ts';
import { cBytes } from '../strings.ts';
import type { Statement } from '../syntax.ts';
import { unsupported } from './layouts.ts';
import { literal } from './literals.ts';
import type { CLowering } from './module.ts';

/** Whether `expr`, a value of layout `id`, matches a pattern. `1` where no test is needed. */
function matches(low: CLowering, p: IRPattern, expr: Expr, id: string): Expr {
    const { layout, tagOf, unit, variant } = low.layouts;
    const { tagValue, use } = low.names;
    const { cc, dot, field, joinCode, payload } = low.code;
    if (p.kind === 'literal') {
        if (layout(id).kind !== 'string') return cc`${expr} == ${literal(low, p.value, unit.id)}`;
        if (typeof p.value !== 'string') return unsupported('String literal pattern');
        const text = cBytes(p.value);
        return cc`${use('string_equals')}(${expr}, ${text.literal}, ${text.length})`;
    }
    const fields = layout(id).fields as { layout: string }[];
    if (p.kind === 'tuple')
        return (
            joinCode(
                p.items.map((p, i) => matches(low, p, field(expr, i), fields[i]!.layout)),
                ' && ',
            ) || '1'
        );
    if (p.kind !== 'constructor') return '1';
    const n = tagOf(id, p.name),
        v = variant(id, n),
        contents = payload(expr, id, n);
    const items =
        p.items.length === 1
            ? [matches(low, p.items[0]!, contents, v.layout)]
            : p.items.map((item, k) =>
                  matches(
                      low,
                      item,
                      field(contents, k),
                      (layout(v.layout).fields[k] as { layout: string }).layout,
                  ),
              );
    return joinCode(
        [cc`${dot(expr, 'tag')} == ${tagValue(id, n)}`, ...items.filter((m) => !same(m, '1'))],
        ' && ',
    );
}

/**
 * Arms in order, as the simplest structure that keeps the semantics. A catch-all
 * ends ordered matching (later arms cannot run) and becomes the `else`; a match
 * on every constructor with irrefutable payloads is a `switch` with no trap; a
 * Bool match tests its condition once. Only a match that can fall through
 * keeps an unmatched-case trap.
 */
export function emitMatch(
    low: CLowering,
    patterns: IRPattern[],
    arms: Statement[][],
    subject: Expr,
    id: string,
    body: Statement[],
): void {
    const { layout, tagOf } = low.layouts;
    const { tagValue } = low.names;
    const { cc, dot } = low.code;
    const wildcard = patterns.findIndex(irrefutable);
    const count = wildcard < 0 ? patterns.length : wildcard + 1;
    const used = patterns.slice(0, count);
    if (wildcard === 0) {
        body.push(arms[0]!);
        return;
    }
    const tests = used.slice(0, wildcard < 0 ? count : count - 1);
    const bool = (p: IRPattern) => p.kind === 'literal' && typeof p.value === 'boolean';
    const test = (p: IRPattern): Expr =>
        bool(p) && (p as { value: boolean }).value
            ? subject
            : bool(p)
              ? cc`!(${subject})`
              : matches(low, p, subject, id);
    if (
        layout(id).kind === 'bool' &&
        tests.length === 2 &&
        tests.every(bool) &&
        (tests[0] as { value: boolean }).value !== (tests[1] as { value: boolean }).value
    ) {
        body.push({
            kind: 'if',
            arms: [{ condition: test(tests[0]!), body: arms[0]! }, { body: arms[1]! }],
        });
        return;
    }
    const labels = tests.map((p) =>
        p.kind === 'constructor' ? tagValue(id, tagOf(id, p.name)) : '',
    );
    if (
        layout(id).kind === 'union' &&
        tests.length &&
        tests.every((p) => p.kind === 'constructor' && p.items.every(irrefutable)) &&
        new Set(labels).size === labels.length
    ) {
        const cases: { label?: Expr; body: Statement[] }[] = labels.map((label, n) => ({
            label,
            body: arms[n]!,
        }));
        if (wildcard >= 0) cases.push({ body: arms[count - 1]! });
        else if (labels.length !== layout(id).fields.length) cases.push({ body: ['abort();'] });
        body.push({ kind: 'switch', subject: dot(subject, 'tag'), cases });
        return;
    }
    body.push({
        kind: 'if',
        arms: [
            ...used.map((p, n) =>
                irrefutable(p) ? { body: arms[n]! } : { condition: test(p), body: arms[n]! },
            ),
            ...(wildcard < 0 ? [{ body: ['abort();'] }] : []),
        ],
    });
}
