import type { Expr } from '@/src/backend/imperative/code.ts';
import { goBytes, goPart, goPartUses } from '../strings.ts';
import { goText } from './code.ts';
import { unsupported } from './layouts.ts';
import type { GoLowering } from './module.ts';

/** A value as the string that interpolation gives. A string inside a tuple is quoted. */
export function display(low: GoLowering, id: string, expr: Expr, nested = false): Expr {
    const { layout } = low.layouts;
    const { type, use } = low.names;
    const { dot, go, joinCode } = low.code;
    const l = layout(id);
    if (nested && l.kind === 'string') return go`${use('quoteDisplay')}(${expr})`;
    if (l.kind !== 'record' && l.kind !== 'unit') return stringPart(low, l.kind, expr);
    const helper = low.registry.vectorHelper('display', id, (name) => {
        const parts: Expr[] = [goBytes('(')];
        l.fields.forEach((f, i) => {
            if (f.kind !== 'value') return unsupported('Invalid tuple display layout');
            if (i) parts.push(goBytes(', '));
            parts.push(display(low, f.layout, dot('v', f.name), true));
        });
        parts.push(goBytes(')'));
        return {
            signature: goText`func ${name}(v ${type(id)}) string`,
            body: [go`return ${joinCode(parts, ' + ')}`],
        };
    });
    return go`${helper}(${expr})`;
}

function stringPart(low: GoLowering, kind: string, value: Expr): Expr {
    const { activeLocals } = low.code;
    goPartUses(kind).forEach(low.names.use);
    const text = goPart(kind, String(value));
    return activeLocals ? activeLocals.format((v) => goPart(kind, v), value) : text;
}
