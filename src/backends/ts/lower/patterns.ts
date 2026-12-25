import type { IRPattern } from '@/src/typed-ir/typed-ir.ts';
import { reportingDescriptor } from '@/src/reporting.ts';
import type { FunctionState } from './function.ts';
import { fail, type TsModule } from './module.ts';

const q = JSON.stringify;

/** The statements that bind what `p` names to the parts of `e`. */
export function bind(f: FunctionState, p: IRPattern, e: string): string {
    const { options, optimized, cast, type } = f.m;
    if (p.kind === 'drop')
        return options.debug || !optimized.passesEnabled ? `rt.dispose(${e});` : `${e};`;
    if (p.kind === 'literal') return '';
    if (p.kind === 'bind') {
        const { place } = p.slot;
        f.placeTypes.set(place, p.type);
        const cell = f.plan.cells.has(place);
        if (cell) f.locals.add(place);
        return `${cell ? '' : 'const '}${f.name(place)} = ${e};\n`;
    }
    if (p.kind === 'others') return bind(f, p.inner, e);
    if (p.kind === 'constructor' || p.kind === 'variant')
        return p.items.map((v, k) => bind(f, v, `(${e}).items[${k}]`)).join('');
    if (p.kind === 'tuple') return p.items.map((v, k) => bind(f, v, `(${e})[${k}]`)).join('');
    if (p.kind === 'record')
        return (
            p.fields.map((v) => bind(f, v.pattern, `(${e})[${q(v.name)}]`)).join('') +
            (p.rest
                ? bind(
                      f,
                      p.rest,
                      cast(`recordRest(${e},${q(p.fields.map((v) => v.name))})`, type(p.rest.type)),
                  )
                : '')
        );
    return fail(`Unsupported pattern`);
}

/** The condition that `e` matches `p`. */
export function test(m: TsModule, p: IRPattern, e: string): string {
    return p.kind === 'literal'
        ? `scalarEqual(${e},${m.literal(p.value)})`
        : p.kind === 'tuple'
          ? p.items.map((v, k) => test(m, v, `${e}[${k}]`)).join(' && ') || 'true'
          : p.kind === 'record'
            ? p.fields.map((v) => test(m, v.pattern, `${e}[${q(v.name)}]`)).join(' && ') || 'true'
            : p.kind === 'constructor' || p.kind === 'variant'
              ? `(${e}.tag === ${q(p.name)} && (${p.items.map((v, k) => test(m, v, `${e}.items[${k}]`)).join(' && ') || 'true'}))`
              : p.kind === 'bind' || p.kind === 'drop' || p.kind === 'others'
                ? 'true'
                : fail(`Unsupported case`);
}

/** The forward tree of a borrowed focus view: what an arm sees of the matched value `e`. */
export function view(p: IRPattern, e: string): string {
    if (p.kind === 'bind' || p.kind === 'drop' || p.kind === 'others') return e;
    if (p.kind === 'literal') return 'null';
    const items =
        p.kind === 'record'
            ? p.fields.map((v) => view(v.pattern, `(${e})[${q(v.name)}]`))
            : p.items.map((v, k) => view(v, `(${e})${p.kind === 'tuple' ? '' : '.items'}[${k}]`));
    return (p.kind === 'constructor' || p.kind === 'variant') && items.length === 1
        ? items[0]!
        : items.length
          ? `[${items}]`
          : 'null';
}

/** The backward tree of a borrowed focus view: the matched value rebuilt from what an arm left. */
export function rebuild(m: TsModule, p: IRPattern, e: string): string {
    if (p.kind === 'bind' || p.kind === 'drop' || p.kind === 'others') return e;
    if (p.kind === 'literal') return m.literal(p.value);
    if (p.kind === 'record')
        return `{${p.fields.map((v, k) => `[${q(v.name)}]:${rebuild(m, v.pattern, `(${e})[${k}]`)}`)}}`;
    const items = p.items.map((v, k) =>
        rebuild(m, v, p.kind !== 'tuple' && p.items.length === 1 ? e : `(${e})[${k}]`),
    );
    return p.kind === 'tuple'
        ? items.length
            ? `[${items}]`
            : 'null'
        : `markReported({tag:${q(p.name)},items:[${items}]},${q(reportingDescriptor(p.type, m.descriptors))})`;
}
