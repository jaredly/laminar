import type { IRPattern } from '@/src/typed-ir/typed-ir.ts';
import { reportingDescriptor } from '@/src/reporting.ts';
import type { FunctionState } from './function.ts';
import { fail, type TsModule } from './module.ts';

const q = JSON.stringify;

/**
 * The value `e` as the case that `p` matches, for reading its payload once its tag is known.
 *
 * A tag test narrows a closed union to that case, but not an open one: TypeScript cannot rule
 * out a case of the same name in the generic remainder, so it would read the payload as
 * `unknown`. The checker did rule that out, so the case is asserted at the types `p` was checked
 * at. TypeScript narrows only plain property paths, so once a path is `asserted`, the cases
 * nested in it are asserted too.
 */
function matchedCase(
    m: TsModule,
    p: Extract<IRPattern, { kind: 'constructor' | 'variant' }>,
    e: string,
    asserted: boolean,
): { value: string; asserted: boolean } {
    const open = p.type.tag === 'union' && (p.type.row.tag !== 'record' || !!p.type.row.rest);
    if (!p.items.length || !(open || asserted)) return { value: e, asserted };
    const items = p.items.map((v) => m.type(v.type));
    const type = `{readonly tag:${q(p.name)};readonly items:readonly [${items}]}`;
    return { value: `(${m.cast(e, type)})`, asserted: true };
}

/** The statements that bind what `p` names to the parts of `e`. */
export function bind(f: FunctionState, p: IRPattern, e: string, asserted = false): string {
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
    if (p.kind === 'others') return bind(f, p.inner, e, asserted);
    if (p.kind === 'constructor' || p.kind === 'variant') {
        const c = matchedCase(f.m, p, e, asserted);
        return p.items.map((v, k) => bind(f, v, `(${c.value}).items[${k}]`, c.asserted)).join('');
    }
    if (p.kind === 'tuple')
        return p.items.map((v, k) => bind(f, v, `(${e})[${k}]`, asserted)).join('');
    if (p.kind === 'record')
        return (
            p.fields.map((v) => bind(f, v.pattern, `(${e})[${q(v.name)}]`, asserted)).join('') +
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
export function test(m: TsModule, p: IRPattern, e: string, asserted = false): string {
    const all = (conditions: string[]) => conditions.join(' && ') || 'true';
    switch (p.kind) {
        case 'literal':
            return `scalarEqual(${e},${m.literal(p.value)})`;
        case 'tuple':
            return all(p.items.map((v, k) => test(m, v, `${e}[${k}]`, asserted)));
        case 'record':
            return all(p.fields.map((v) => test(m, v.pattern, `${e}[${q(v.name)}]`, asserted)));
        case 'constructor':
        case 'variant': {
            const c = matchedCase(m, p, e, asserted);
            const items = p.items.map((v, k) => test(m, v, `${c.value}.items[${k}]`, c.asserted));
            return `(${e}.tag === ${q(p.name)} && (${all(items)}))`;
        }
        case 'bind':
        case 'drop':
        case 'others':
            return 'true';
        default:
            return fail(`Unsupported case`);
    }
}

/** The forward tree of a borrowed focus view: what an arm sees of the matched value `e`. */
export function view(m: TsModule, p: IRPattern, e: string, asserted = false): string {
    if (p.kind === 'bind' || p.kind === 'drop' || p.kind === 'others') return e;
    if (p.kind === 'literal') return 'null';
    if (p.kind === 'constructor' || p.kind === 'variant') {
        const c = matchedCase(m, p, e, asserted);
        const items = p.items.map((v, k) => view(m, v, `(${c.value}).items[${k}]`, c.asserted));
        return items.length === 1 ? items[0]! : items.length ? `[${items}]` : 'null';
    }
    const items =
        p.kind === 'record'
            ? p.fields.map((v) => view(m, v.pattern, `(${e})[${q(v.name)}]`, asserted))
            : p.items.map((v, k) => view(m, v, `(${e})[${k}]`, asserted));
    return items.length ? `[${items}]` : 'null';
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
