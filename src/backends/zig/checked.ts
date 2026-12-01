import {constructorArity} from '../../concrete-ir/layout-definitions.ts';
/** Checked-error lowering for the Zig backend's capture-free, plain-data subset. */
import type { ConcreteProgram, ConcreteBlock, ConcreteABI } from '../../concrete-ir/concrete-ir.ts';
import type { IRPattern, SlotRef, UnwindStep } from '../../typed-ir/typed-ir.ts';
import { isEncodedInt } from '../../typed-ir/typed-ir.ts';
import { BackendDiagnostic } from '../../backend/target.ts';
import { identifier, type ZigFile, type ZigFunction } from './syntax.ts';

const unsupported = (message: string): never => {
    throw new BackendDiagnostic('unsupported-zig', message);
};

export function lowerCheckedZig(p: ConcreteProgram): ZigFile {
    const layouts = new Map(p.layouts.map((l) => [l.id, l]));
    const abis = new Map(p.abis.map((a) => [a.id, a]));
    const wrappers = new Map(p.wrappers.map((w) => [w.id, w]));
    const names = new Map(p.layouts.map((l, n) => [l.id, `Data${n}`]));
    const codes = new Map(p.code.map((c, n) => [c.id, `code${n}`]));
    const abiNames = new Map(p.abis.map((a, n) => [a.id, `Fn${n}`]));
    const outcomeNames = new Map(p.abis.map((a, n) => [a.id, `Outcome${n}`]));
    const type = (id: string): string => {
        const l = layouts.get(id)!;
        return (
            ({ i64: 'i64', f64: 'f64', bool: 'bool' } as Record<string, string>)[l.kind] ??
            names.get(id)!
        );
    };
    const returns = (a: ConcreteABI) => (a.error ? outcomeNames.get(a.id)! : type(a.result));
    const ok = (a: ConcreteABI, value: string) =>
        a.error ? `${returns(a)}{ .ok = ${value} }` : value;
    const declarations: { name: string; text: string }[] = [];
    for (const l of p.layouts) {
        if (['i64', 'f64', 'bool'].includes(l.kind)) continue;
        if (!['unit', 'record', 'union'].includes(l.kind))
            unsupported(`Checked Zig does not yet support ${l.kind} storage`);
        const fields =
            l.kind === 'union'
                ? [
                      'tag: u32,',
                      ...l.fields.map((f, n) => {
                          if (f.kind !== 'value')
                              return unsupported(
                                  'Boxed error payloads require Zig allocation support',
                              );
                          return `v${n}: ${type(f.layout)} = undefined,`;
                      }),
                  ]
                : l.fields.map((f) => {
                      if (f.kind === 'value') return `${identifier(f.name)}: ${type(f.layout)},`;
                      if (f.kind === 'pointer' && !f.layout)
                          return `${identifier(f.name)}: ?*anyopaque = null,`;
                      if (f.kind === 'code')
                          return `${identifier(f.name)}: ?${abiNames.get(f.abi)} = null,`;
                      return unsupported('Lens/pointer fields require Zig lens support');
                  });
        declarations.push({
            name: type(l.id),
            text: `const ${type(l.id)} = struct { ${fields.join(' ')} };`,
        });
    }
    for (const a of p.abis) {
        declarations.push({
            name: abiNames.get(a.id)!,
            text: `const ${abiNames.get(a.id)} = *const fn (?*anyopaque${a.arguments.map((id) => `, ${type(id)}`).join('')}) ${returns(a)};`,
        });
        if (a.error)
            declarations.push({
                name: returns(a),
                text: `const ${returns(a)} = struct { failed: bool = false, ok: ${type(a.result)} = undefined, err: ${type(a.error)} = undefined };`,
            });
    }
    let serial = 0;
    const fresh = () => `tmp${serial++}`;
    const convert = (value: string, from: string, to: string): string => {
        if (from === to) return value;
        const source = layouts.get(from)!,
            target = layouts.get(to)!;
        return `switch (${value}.tag) { ${source.fields
            .map((f, n) => {
                const at = target.fields.findIndex((g) => g.name === f.name);
                if (at < 0) return unsupported('Error escapes its declared row');
                return `${n} => ${type(to)}{ .tag = ${at}, .v${at} = ${value}.v${n} },`;
            })
            .join(' ')} else => unreachable, }`;
    };
    const construct = (id: string, label: string, args: string[]): string => {
        const l = layouts.get(id)!,
            at = l.fields.findIndex((f) => f.name === label);
        const f = l.fields[at];
        if (!f || f.kind !== 'value') return unsupported(`No inline constructor ${label}`);
        const payload =
            args.length === 1
                ? args[0]!
                : `${type(f.layout)}{ ${args.map((x, n) => `.item${n} = ${x}`).join(', ')} }`;
        return `${type(id)}{ .tag = ${at}, .v${at} = ${payload} }`;
    };
    const functions: ZigFunction[] = [];
    const nativeNames = new Map<string, string>();
    for (const w of p.wrappers) {
        if (w.kind !== 'native') continue;
        const a = abis.get(w.abi)!,
            op = w.definition.slice(7),
            name = `native${nativeNames.size}`;
        nativeNames.set(w.id, name);
        const params = a.arguments.map((id, n) => ({ name: `arg${n}`, type: type(id) }));
        const body: string[] = ['_ = &environment;', ...params.map((x) => `_ = &${x.name};`)];
        const integer = layouts.get(a.arguments[0]!)?.kind === 'i64';
        let expression: string;
        if (op === '/' || op === '%') {
            if (integer && a.error)
                body.push(
                    `if (arg1 == 0) return ${returns(a)}{ .failed = true, .err = ${construct(a.error, 'DivisionByZero', [])} };`,
                );
            if (integer) {
                body.push(`if (arg1 == -1) return ${ok(a, op === '/' ? '0 -% arg0' : '0')};`);
                expression = `${op === '/' ? '@divTrunc' : '@rem'}(arg0, arg1)`;
            } else expression = op === '/' ? 'arg0 / arg1' : '@rem(arg0, arg1)';
        } else if (['+', '-', '*', '==', '!=', '<', '>', '<=', '>='].includes(op))
            expression = `arg0 ${integer && ['+', '-', '*'].includes(op) ? op + '%' : op} arg1`;
        else if (op === '~-') expression = integer ? '0 -% arg0' : '-arg0';
        else if (op === 'not') expression = '!arg0';
        else if (op === 'dup') expression = 'arg0';
        else return unsupported(`Native ${op} is outside Zig's checked plain-data subset`);
        body.push(`return ${ok(a, expression)};`);
        functions.push({
            name,
            params: [{ name: 'environment', type: '?*anyopaque' }, ...params],
            result: returns(a),
            body,
        });
    }
    for (const c of p.code) {
        if (c.captures.length || c.parameters.some((x) => x.lensPlace))
            unsupported('Checked Zig does not yet support captured environments or lenses');
        const abi = abis.get(c.abi)!;
        const values = new Map<string, string>(),
            outputLayouts = new Map<string, string>();
        const places = new Map<string, { value: string; layout: string }>();
        const value = (id: string) => values.get(id) ?? unsupported(`Unavailable value ${id}`);
        const project = (
            x: string,
            id: string,
            path: readonly (string | number)[],
        ): { value: string; layout: string } => {
            for (const step of path) {
                const fields = layouts.get(id)!.fields;
                const f =
                    typeof step === 'number' ? fields[step] : fields.find((f) => f.name === step);
                if (!f || f.kind !== 'value')
                    return unsupported('Checked Zig projection requires plain storage');
                x += `.${identifier(f.name)}`;
                id = f.layout;
            }
            return { value: x, layout: id };
        };
        const reference = (slot: SlotRef) => {
            const root = places.get(slot.place) ?? unsupported('Unavailable place');
            return project(root.value, root.layout, slot.path);
        };
        const bind = (pat: IRPattern, x: string, id: string): void => {
            if (pat.kind === 'bind') {
                places.set(pat.slot.place, { value: x, layout: id });
                return;
            }
            if (pat.kind === 'drop' || pat.kind === 'literal') return;
            if (pat.kind === 'tuple') {
                pat.items.forEach((q, n) => {
                    const part = project(x, id, [n]);
                    bind(q, part.value, part.layout);
                });
                return;
            }
            if (pat.kind === 'constructor') {
                const l = layouts.get(id)!,
                    n = l.fields.findIndex((f) => f.name === pat.name),
                    f = l.fields[n];
                if (!f || f.kind !== 'value')
                    return unsupported('Constructor payload requires plain storage');
                pat.items.forEach((q, k) => {
                    const part =
                        pat.items.length === 1
                            ? { value: `${x}.v${n}`, layout: f.layout }
                            : project(`${x}.v${n}`, f.layout, [k]);
                    bind(q, part.value, part.layout);
                });
                return;
            }
            return unsupported(`Pattern ${pat.kind} requires later Zig support`);
        };
        const matches = (pat: IRPattern, x: string, id: string): string => {
            if (pat.kind === 'bind' || pat.kind === 'drop') return 'true';
            if (pat.kind === 'literal')
                return `${x} == ${isEncodedInt(pat.value) ? pat.value.int : String(pat.value)}`;
            if (pat.kind === 'tuple')
                return (
                    pat.items
                        .map((q, n) => {
                            const part = project(x, id, [n]);
                            return `(${matches(q, part.value, part.layout)})`;
                        })
                        .join(' and ') || 'true'
                );
            if (pat.kind === 'constructor') {
                const l = layouts.get(id)!,
                    n = l.fields.findIndex((f) => f.name === pat.name),
                    f = l.fields[n];
                if (!f || f.kind !== 'value')
                    return unsupported('Constructor match requires inline payload');
                return [
                    `${x}.tag == ${n}`,
                    ...pat.items.map((q, k) => {
                        const part =
                            pat.items.length === 1
                                ? { value: `${x}.v${n}`, layout: f.layout }
                                : project(`${x}.v${n}`, f.layout, [k]);
                        return `(${matches(q, part.value, part.layout)})`;
                    }),
                ].join(' and ');
            }
            return unsupported(`Matching ${pat.kind} requires later Zig support`);
        };
        type Handler = { label: string; abi: ConcreteABI };
        const unwind = (steps: UnwindStep[]) => {
            if (steps.some((s) => s.kind === 'end' || s.kind === 'release'))
                unsupported('Zig error unwinding requires lens/allocation support');
        };
        const leave = (x: string, from: string, handler?: Handler): string => {
            const into = handler?.abi ?? abi;
            if (!into.error) return unsupported('Error leaves a nonthrowing boundary');
            return `${handler ? `break :${handler.label}` : 'return'} ${returns(into)}{ .failed = true, .err = ${convert(x, from, into.error)} };`;
        };
        const block = (b: ConcreteBlock, handler?: Handler): string => {
            const label = fresh(),
                lines: string[] = [];
            for (const i of b.instructions) {
                if (i.op === 'bind') {
                    bind(i.pattern, value(i.value), outputLayouts.get(i.value)!);
                    continue;
                }
                if (i.op === 'borrow') return unsupported('Borrowing requires later Zig support');
                const id = i.out.layout,
                    n = fresh();
                outputLayouts.set(i.out.id, id);
                values.set(i.out.id, n);
                let expr: string;
                switch (i.op) {
                    case 'constant':
                        expr = isEncodedInt(i.value)
                            ? i.value.int
                            : i.value === null
                              ? `${type(id)}{}`
                              : String(i.value);
                        break;
                    case 'tuple':
                        expr = `${type(id)}{ ${i.items.map((v, n) => `.${identifier(layouts.get(id)!.fields[n]!.name)} = ${value(v)}`).join(', ')} }`;
                        break;
                    case 'construct':
                        expr = construct(id, i.name, i.items.map(value));
                        break;
                    case 'move':
                        expr = reference(i.slot).value;
                        break;
                    case 'scope':
                        expr = block(i.body, handler);
                        break;
                    case 'widen':
                        expr = convert(value(i.value), outputLayouts.get(i.value)!, id);
                        break;
                    case 'throw':
                        unwind(i.unwind);
                        lines.push(leave(value(i.value), outputLayouts.get(i.value)!, handler));
                        return `{ ${lines.join('\n')} }`;
                    case 'try': {
                        const a = p.abis.find(
                            (a) => a.result === id && a.error === i.caught.layout,
                        );
                        // A local outcome need not correspond to a callable ABI.
                        const local = a ?? {
                            id: fresh(),
                            arguments: [],
                            result: id,
                            error: i.caught.layout,
                            key: '',
                            environment: 'opaque-pointer' as const,
                        };
                        if (!a) {
                            outcomeNames.set(local.id, `Outcome${serial++}`);
                            declarations.push({
                                name: returns(local),
                                text: `const ${returns(local)} = struct { failed: bool = false, ok: ${type(id)} = undefined, err: ${type(i.caught.layout)} = undefined };`,
                            });
                        }
                        const protectedLabel = fresh(),
                            attempt = fresh();
                        const attempted = block(i.body, { label: protectedLabel, abi: local });
                        const caught = fresh();
                        values.set(i.caught.id, caught);
                        outputLayouts.set(i.caught.id, i.caught.layout);
                        expr = `${n}_try: { const ${attempt} = ${protectedLabel}: { break :${protectedLabel} ${ok(local, attempted)}; }; if (!${attempt}.failed) break :${n}_try ${attempt}.ok; const ${caught} = ${attempt}.err; _ = &${caught}; break :${n}_try ${block(i.handler, handler)}; }`;
                        break;
                    }
                    case 'case': {
                        const x = value(i.value),
                            input = outputLayouts.get(i.value)!;
                        const arms = i.cases.map((a) => {
                            const condition = matches(a.pattern, x, input);
                            bind(a.pattern, x, input);
                            return `if (${condition}) { break :${n}_case ${block(a.body, handler)}; }`;
                        });
                        expr = `${n}_case: { ${arms.join('\n')} unreachable; }`;
                        break;
                    }
                    case 'make-callable': {
                        if (i.captures.length)
                            return unsupported('Captured callables require later Zig support');
                        const callable = p.callables.find((x) => x.id === i.callable)!;
                        expr = `${type(id)}{ ${callable.entries
                            .map((e) => {
                                const w = e.wrapper && wrappers.get(e.wrapper);
                                if (!w) return '';
                                return `.${identifier(e.field)} = &${w.kind === 'invoke' ? codes.get(w.code) : w.kind === 'native' ? nativeNames.get(w.id) : unsupported('Lens wrapper requires later Zig support')}`;
                            })
                            .filter(Boolean)
                            .join(', ')} }`;
                        break;
                    }
                    case 'invoke': {
                        const a = abis.get(i.abi)!,
                            w = i.wrapper && wrappers.get(i.wrapper),
                            args = i.args.map(value);
                        const call = i.field
                            ? `${value(i.callee)}.${identifier(i.field)}.?`
                            : w && w.kind === 'invoke'
                              ? codes.get(w.code)
                              : w && w.kind === 'native'
                                ? nativeNames.get(w.id)
                                : unsupported('Unsupported checked callable');
                        expr = `${call}(null${args.map((x) => `, ${x}`).join('')})`;
                        if (a.error) {
                            const out = fresh();
                            lines.push(
                                `const ${out} = ${expr};`,
                                `if (${out}.failed) { ${leave(`${out}.err`, a.error, handler)} }`,
                            );
                            unwind(i.unwind ?? []);
                            expr = `${out}.ok`;
                        }
                        break;
                    }
                    default:
                        return unsupported(
                            `Checked Zig operation ${i.op} requires later backend support`,
                        );
                }
                lines.push(`const ${n}: ${type(id)} = ${expr};`, `_ = &${n};`);
            }
            if (b.cleanup.some((a) => !['drop-place', 'restored'].includes(a.kind)))
                unsupported('Zig cleanup requires lens support');
            lines.push(`break :${label} ${value(b.result)};`);
            return `${label}: { ${lines.join('\n')} }`;
        };
        const params = c.parameters.map((param, n) => {
            bind(param.pattern, `arg${n}`, param.layout);
            return { name: `arg${n}`, type: type(param.layout) };
        });
        const result = block(c.body);
        functions.push({
            name: codes.get(c.id)!,
            params: [{ name: 'environment', type: '?*anyopaque' }, ...params],
            result: returns(abi),
            body: [
                '_ = &environment;',
                ...params.map((x) => `_ = &${x.name};`),
                `return ${ok(abi, result)};`,
            ],
        });
    }
    const print = (x: string, id: string): string[] => {
        const l = layouts.get(id)!;
        if (l.kind === 'i64') return [`_ = printf("%lld", @as(c_longlong, ${x}));`];
        if (l.kind === 'f64') return [
            `if (std.math.isNan(${x})) { _ = printf("{\\\"number\\\":\\\"NaN\\\"}"); } else if (std.math.isInf(${x})) { _ = printf(if (${x} < 0) "{\\\"number\\\":\\\"-Infinity\\\"}" else "{\\\"number\\\":\\\"Infinity\\\"}"); } else if (${x} == 0 and std.math.signbit(${x})) { _ = printf("{\\\"number\\\":\\\"-0\\\"}"); } else { _ = printf("%.17g", ${x}); }`,
        ];
        if (l.kind === 'bool') return [`_ = printf(if (${x}) "true" else "false");`];
        if (l.kind === 'unit') return ['_ = printf("null");'];
        const text = (value: string) => `_ = printf(${JSON.stringify(value)});`;
        if (l.kind === 'record') return [text('['), ...l.fields.flatMap((f, n) => {
            if (f.kind !== 'value') return unsupported('Checked Zig cannot print callable or lens results');
            return [...(n ? [text(',')] : []), ...print(`${x}.${identifier(f.name)}`, f.layout)];
        }), text(']')];
        if (l.kind === 'union') return [`switch (${x}.tag) {`, ...l.fields.map((f, n) => {
            if (f.kind !== 'value') return unsupported('Checked Zig cannot print boxed union results');
            const arity = constructorArity(p.semantic.generic.imports, l.key, f.name);
            if (arity === undefined) return unsupported(`Unknown result constructor ${f.name}`);
            const payload = `${x}.v${n}`;
            const items = arity === 1 ? print(payload, f.layout) : Array.from({length: arity}, (_, k) => {
                const field = layouts.get(f.layout)!.fields[k]!;
                if (field.kind !== 'value') return unsupported('Checked Zig cannot print indirect payloads');
                return [...(k ? [text(',')] : []), ...print(`${payload}.${identifier(field.name)}`, field.layout)];
            }).flat();
            return `${n} => { ${text('{"kind":"variant","name":'+JSON.stringify(f.name)+',"items":[')} ${items.join(' ')} ${text(']}')} },`;
        }), 'else => unreachable,', '}'];
        return unsupported('Checked Zig entry printer requires plain data');
    };
    const body: string[] = [];
    for (const e of p.entries) {
        const c = p.code.find((c) => c.id === e)!;
        body.push(`const result${body.length} = ${codes.get(c.id)}(null);`);
        const resultName = body[body.length - 1]!.match(/const (\w+)/)![1]!;
        body.push(...print(resultName, c.body.layout), '_ = putchar(10);');
    }
    functions.push({ name: 'main', pub: true, params: [], result: 'void', body });
    return { declarations, functions };
}
