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

/**
 * A Float as text, by the code that the program records for `kind` (see
 * `ConcreteProgram.floatDisplay`). That code captures nothing and takes no task, so neither is given.
 */
export function floatText(low: GoLowering, kind: 'display' | 'literal', value: Expr): Expr {
    const id = low.layouts.program.floatDisplay?.[kind];
    if (id === undefined) throw Error(`A Float is shown without its \`${kind}\` function`);
    const none = (): Expr => {
        throw Error('A Float display function takes no environment or task');
    };
    return low.code.callCode(id, none, none, [value]);
}

function stringPart(low: GoLowering, kind: string, value: Expr): Expr {
    if (kind === 'f64') return floatText(low, 'display', value);
    const { activeLocals } = low.code;
    goPartUses(kind).forEach(low.names.use);
    const text = goPart(kind, String(value));
    return activeLocals ? activeLocals.format((v) => goPart(kind, v), value) : text;
}
