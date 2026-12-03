import type { IRPattern, EncodedLiteral } from '../../typed-ir/typed-ir.ts';
import type { SemanticType } from '../../frontend/elaborated.ts';
import { BackendDiagnostic } from '../../backend/target.ts';
const q = JSON.stringify;
const fail = (message: string): never => {
    throw new BackendDiagnostic('ts-unsupported', message);
};
/** Pattern tests, bindings, and the forward/backward trees of borrowed focus views. */
export function patternLowering(
    literal: (v: EncodedLiteral | boolean | string | null) => string,
    type: (t: SemanticType) => string,
    cast: (v: string, t: string, erased?: boolean) => string,
    name: (id: string) => string,
    bindPlace: (place: string, type: SemanticType) => string | void,
    reporting: (type: SemanticType) => { opaque: string } | undefined,
    discard: (expression: string) => string,
) {
    const bind = (p: IRPattern, e: string): string => {
        if (p.kind === 'drop') return discard(e);
        if (p.kind === 'literal') return '';
        if (p.kind === 'bind') {
            const declaration = bindPlace(p.slot.place, p.type) ?? '';
            return `${declaration}${name(p.slot.place)} = ${e};\n`;
        }
        if (p.kind === 'others') return bind(p.inner, e);
        if (p.kind === 'constructor' || p.kind === 'variant')
            return p.items.map((v, k) => bind(v, `(${e}).items[${k}]`)).join('');
        if (p.kind === 'tuple') return p.items.map((v, k) => bind(v, `(${e})[${k}]`)).join('');
        if (p.kind === 'record')
            return (
                p.fields.map((v) => bind(v.pattern, `(${e})[${q(v.name)}]`)).join('') +
                (p.rest
                    ? bind(
                          p.rest,
                          cast(
                              `recordRest(${e},${q(p.fields.map((f) => f.name))})`,
                              type(p.rest.type),
                          ),
                      )
                    : '')
            );
        return fail(`Unsupported pattern`);
    };
    const test = (p: IRPattern, e: string): string =>
        p.kind === 'literal'
            ? `scalarEqual(${e},${literal(p.value)})`
            : p.kind === 'tuple'
              ? p.items.map((v, k) => test(v, `${e}[${k}]`)).join(' && ') || 'true'
              : p.kind === 'record'
                ? p.fields.map((v) => test(v.pattern, `${e}[${q(v.name)}]`)).join(' && ') || 'true'
                : p.kind === 'constructor' || p.kind === 'variant'
                  ? `(${e}.tag === ${q(p.name)} && (${p.items.map((v, k) => test(v, `${e}.items[${k}]`)).join(' && ') || 'true'}))`
                  : p.kind === 'bind' || p.kind === 'drop' || p.kind === 'others'
                    ? 'true'
                    : fail(`Unsupported case`);
    const view = (p: IRPattern, e: string): string => {
        if (p.kind === 'bind' || p.kind === 'drop' || p.kind === 'others') return e;
        if (p.kind === 'literal') return 'null';
        const items =
            p.kind === 'record'
                ? p.fields.map((v) => view(v.pattern, `(${e})[${q(v.name)}]`))
                : p.items.map((v, k) =>
                      view(v, `(${e})${p.kind === 'tuple' ? '' : '.items'}[${k}]`),
                  );
        return (p.kind === 'constructor' || p.kind === 'variant') && items.length === 1
            ? items[0]!
            : items.length
              ? `[${items}]`
              : 'null';
    };
    const rebuild = (p: IRPattern, e: string): string => {
        if (p.kind === 'bind' || p.kind === 'drop' || p.kind === 'others') return e;
        if (p.kind === 'literal') return literal(p.value);
        if (p.kind === 'record')
            return `{${p.fields.map((v, k) => `[${q(v.name)}]:${rebuild(v.pattern, `(${e})[${k}]`)}`)}}`;
        const items = p.items.map((v, k) =>
            rebuild(v, p.kind !== 'tuple' && p.items.length === 1 ? e : `(${e})[${k}]`),
        );
        return p.kind === 'tuple'
            ? items.length
                ? `[${items}]`
                : 'null'
            : `markReported({tag:${q(p.name)},items:[${items}]},${q(reporting(p.type))})`;
    };

    return { bind, test, view, rebuild };
}
