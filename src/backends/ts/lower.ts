import { reportingDescriptors, reportingDescriptor } from '../../reporting.ts';
import { patternLowering } from './patterns.ts';
import { tsTypes } from './types.ts';
import { scalarLowering } from './scalars.ts';
import { verifyTypedProgram } from '../../typed-ir/verify-ir.ts';
import {
    nestedBlocks,
    wrapperStep,
    focusViewType,
    type TypedProgram,
    type IRUnit,
    type IRBlock,
    type IRFunction,
    type IRPattern,
    type FocusArm,
    type Instance,
    type SlotRef,
    type UnwindStep,
} from '../../typed-ir/typed-ir.ts';
import { UNWRAP, type SemanticType, type SemanticFlow } from '../../frontend/elaborated.ts';
import { BackendDiagnostic } from '../../backend/target.ts';
import { requireImport } from '../../runtime-imports.ts';
import { identifier } from './syntax.ts';
export type TsOptions = { ints?: 'default' | 'exact'; debug?: boolean };
export type TsLowered = { code: string; castCount: number };
const q = JSON.stringify;
const fail = (message: string): never => {
    throw new BackendDiagnostic('ts-unsupported', message);
};
const arithmetic = new Set(['+', '-', '*', '/', '%', '~-']);
const needsNumeric = (n: string) =>
    arithmetic.has(n) || n.startsWith('bit') || ['toU8', 'toU32', 'toU64', 'toInt'].includes(n);
/** Compile verified generic IR, without specialization or evaluation. */
export function lowerTs(program: TypedProgram, options: TsOptions = {}): TsLowered {
    verifyTypedProgram(program);
    if (program.ints && options.ints && program.ints !== options.ints)
        throw new BackendDiagnostic(
            'ints-mismatch',
            'The file integer pragma disagrees with compileTs options',
        );
    const descriptors = reportingDescriptors(program.nominalTypes);
    const exact = (program.ints ?? options.ints) === 'exact';
    let castCount = 0;
    const cast = (value: string, type: string, erased = false): string => {
        castCount += erased ? 2 : 1;
        return `${value} as ${erased ? 'unknown as ' : ''}${type}`;
    };
    const name = (id: string) => 'l_' + identifier(id);
    const { type, flow, declarations } = tsTypes(
        exact,
        program.imports,
        new Set([
            ...program.units.flatMap((u) => u.signature.quantified),
            ...program.imports.flatMap((i) => i.quantified),
        ]),
    );
    const units = new Map(program.units.filter((u) => u.definition).map((u) => [u.definition!, u]));
    const walk = (b: IRBlock): typeof b.instructions =>
        b.instructions.flatMap((i) => [i, ...nestedBlocks(i).flatMap(walk)]);
    const reached = new Set<string>();
    const visit = (u: IRUnit): void => {
        for (const i of [...walk(u.entry), ...u.functions.flatMap((f) => walk(f.body))])
            if (
                i.op === 'global' &&
                units.has(i.instance.definition) &&
                !reached.has(i.instance.definition)
            ) {
                reached.add(i.instance.definition);
                visit(units.get(i.instance.definition)!);
            }
    };
    program.units.filter((u) => !u.definition).forEach(visit);
    for (const id of units.keys()) if (!reached.has(id)) units.delete(id);
    // Diagnose unsupported services before rendering their channel/socket types.
    for (const u of program.units.filter((u) => !u.definition || units.has(u.definition)))
        for (const i of [...walk(u.entry), ...u.functions.flatMap((f) => walk(f.body))]) {
            if (i.op === 'call' && i.detached)
                throw new BackendDiagnostic(
                    'unsupported-import',
                    'Detached calls require suspending mode',
                );
            if (i.op === 'global' && i.instance.definition.startsWith('native/'))
                requireImport(i.instance.definition, 'ts');
        }
    const required = new Map<string, Set<string>>([...units].map(([id]) => [id, new Set()]));

    // Propagate only actual dictionary uses; a numeric bound alone adds no parameter.
    let changed = true;
    while (changed) {
        changed = false;
        for (const [id, u] of units)
            for (const i of [...walk(u.entry), ...u.functions.flatMap((f) => walk(f.body))]) {
                if (i.op !== 'global') continue;
                const wanted = needsNumeric(i.instance.definition.slice(7))
                    ? i.instance.arguments.map((a) => a.parameter)
                    : [...(required.get(i.instance.definition) ?? [])];
                for (const p of wanted) {
                    const t = i.instance.arguments.find((a) => a.parameter === p)?.type;
                    if (t?.tag === 'variable' && !required.get(id)!.has(t.id)) {
                        required.get(id)!.add(t.id);
                        changed = true;
                    }
                }
            }
    }
    const dictionary = (t: SemanticType): string =>
        t.tag === 'variable'
            ? 'num_' + name(t.id)
            : t.tag === 'con'
              ? ({
                    Int: exact ? 'numExact' : 'numInt',
                    Float: 'numFloat',
                    U8: 'numU8',
                    U32: 'numU32',
                    U64: 'numU64',
                }[t.name] ?? fail(`No dictionary for ${t.name}`))
              : fail('Non-numeric dictionary');
    const { literal, native } = scalarLowering(exact, flow, dictionary, cast);
    const global = (i: Instance): string => {
        if (i.definition.startsWith('native/')) return native(i);
        const u = units.get(i.definition);
        if (!u) return fail(`Unknown definition ${i.definition}`);
        if (i.type.tag !== 'fn') return fail('Definition is not callable');
        const t = i.type;
        const ds = [...required.get(i.definition)!].map((p) =>
            dictionary(i.arguments.find((a) => a.parameter === p)!.type),
        );
        const ts = u.signature.quantified.map((p) =>
            type(i.arguments.find((a) => a.parameter === p)!.type),
        );
        const captured = ds.map((_, k) => `dict${k}`);
        const reference = `((${t.args.map((a, k) => `a${k}: ${flow(a)}`).join(',')}) => ${name(i.definition)}${ts.length ? `<${ts}>` : ''}(${[...captured, ...t.args.map((_, k) => `a${k}`)].join(',')}))`;
        return ds.length
            ? `((${[...required.get(i.definition)!].map((p, k) => `${captured[k]}: Num<${type(i.arguments.find((a) => a.parameter === p)!.type)}>`).join(',')})=>${reference})(${ds})`
            : reference;
    };
    const functionCode = (u: IRUnit, f: IRFunction, declaration?: string): string => {
        const lensPlaces = new Set(f.parameters.flatMap((p) => (p.lensPlace ? [p.lensPlace] : [])));
        const locals = new Set<string>(f.captures.map((c) => c.place));
        f.captures.filter((c) => c.lens).forEach((c) => lensPlaces.add(c.place));
        const placeTypes = new Map<string, SemanticType>();
        f.parameters.forEach((p, k) => {
            if (p.lensPlace) {
                const t = f.type.args[k]!;
                if (t.tag === 'flow') placeTypes.set(p.lensPlace, t.read);
            }
        });
        f.captures.forEach((c) => placeTypes.set(c.place, c.type));
        const pathOf = (s: SlotRef): (string | number)[] => {
            let t = placeTypes.get(s.place);
            const path: (string | number)[] = [];
            for (const step of s.path) {
                const wrap = t && wrapperStep(program.imports, t, step);
                if (wrap) {
                    path.push('items', 0);
                    t = wrap.held;
                } else if (step === UNWRAP) {
                    // The verifier already proved this is a wrapper projection. A prior
                    // type-changing write may have changed its held type since binding.
                    path.push('items', 0);
                    t = undefined;
                } else {
                    path.push(step);
                    t =
                        t?.tag === 'tuple'
                            ? t.items[step as number]
                            : t?.tag === 'record'
                              ? t.fields.find((f) => f.name === step)?.type
                              : undefined;
                }
            }
            return path;
        };
        const slot = (s: SlotRef, t: SemanticType, w: SemanticType = t): string => {
            locals.add(s.place);
            const storage = lensPlaces.has(s.place)
                ? `(${cast(name(s.place), 'Lens<unknown,unknown>')})`
                : undefined;
            if (storage) return `rt.borrow<${type(t)},${type(w)}>(${storage},${q(pathOf(s))})`;
            return `rt.project<${type(t)},${type(w)}>(rt.ref<unknown,unknown>(()=>${storage ? storage + '.peek()' : name(s.place)},v=>{${storage ? storage + '.replace(v)' : name(s.place) + '=v'}}),${q(pathOf(s))})`;
        };
        const { bind, test, view, rebuild } = patternLowering(
            literal,
            type,
            cast,
            name,
            (place, t) => {
                locals.add(place);
                placeTypes.set(place, t);
            },
            (t) => reportingDescriptor(t, descriptors),
        );
        const values = new Map<string, SemanticFlow>();
        for (const i of walk(f.body)) {
            if ('out' in i) values.set(i.out.id, i.out.type);
            if (i.op === 'try') values.set(i.caught.id, i.caught.type);
        }
        const materialize = (v: string, t: SemanticType): string =>
            t.tag === 'tuple'
                ? t.items.length
                    ? `[${t.items.map((x, k) => materialize(`(${v})[${k}]`, x))}]`
                    : 'null'
                : t.tag === 'record'
                  ? `{...(${v}),${t.fields.map((f) => `[${q(f.name)}]:${materialize(`(${v})[${q(f.name)}]`, f.type)}`)}}`
                  : v;
        const actions = (steps: IRBlock['cleanup']) =>
            steps
                .map((c) =>
                    c.kind === 'release'
                        ? `${options.debug ? `rt.read(${name(c.loan)});` : ''}${name(c.loan)}.finish();\n`
                        : c.kind === 'restored'
                          ? options.debug
                              ? `rt.restored(${slot(c.slot, c.type)}.peek());`
                              : ''
                          : c.kind === 'drop-place'
                            ? `rt.dispose(${slot(c.slot, { tag: 'tuple', items: [] })}.replace(EMPTY));`
                            : c.kind === 'end'
                              ? `ownedState.end(${q(c.slot.place)});`
                              : fail('Cleanup'),
                )
                .join('');
        const unwindActions = (steps: readonly UnwindStep[]) =>
            steps
                .map((c) =>
                    c.kind === 'discard'
                        ? values.get(c.value)?.tag === 'flow'
                            ? `${name(c.value)}.finish();`
                            : `rt.dispose(${name(c.value)});`
                        : actions([c]),
                )
                .join('');
        const cleanup = (b: IRBlock) => actions(b.cleanup);
        const instances = new Map(
            walk(f.body).flatMap((i) =>
                i.op === 'global' ? [[i.out.id, i.instance] as const] : [],
            ),
        );
        // A focus owns a separate view cell. Rebuilding the written tree restores
        // its owner only when the arm loan finishes, including returned sublenses.
        const armStart = (c: { pattern: IRPattern } | FocusArm, owner: string): string => {
            if (!('place' in c)) return bind(c.pattern, 'matched');
            lensPlaces.add(c.place);
            locals.add(c.place);
            placeTypes.set(c.place, focusViewType(c.pattern));
            const vt = type(focusViewType(c.pattern));
            return `const held=rt.cell<${vt},unknown>(${cast(view(c.pattern, 'matched'), vt, true)});const ${name(c.loan)}=rt.scoped(held,()=>{${owner}.replace(${cast(rebuild(c.written, `(${cast('rt.read(held)', type(focusViewType(c.written)), true)})`), 'never', true)});${owner}.finish();});${name(c.place)}=${name(c.loan)};`;
        };
        // `plain` orders all continuation work; lens results run `prepare` now
        // (arm setup) and defer `lens` (restoration and crossed block cleanup).
        const block = (
            b: IRBlock,
            tail = false,
            after = { plain: '', lens: '', prepare: '' },
        ): string => {
            let code = '';
            for (const i of b.instructions) {
                if (i.op === 'bind') {
                    code += bind(i.pattern, name(i.value));
                    continue;
                }
                if (i.op === 'borrow') {
                    code += `const ${name(i.loan)} = ${name(i.lens)};\n`;
                    const loan = u.loans.find((l) => l.id === i.loan)!;
                    if (loan.owners) {
                        lensPlaces.add(loan.place);
                        locals.add(loan.place);
                        const borrowedType = values.get(i.lens);
                        if (borrowedType?.tag === 'flow')
                            placeTypes.set(loan.place, borrowedType.read);
                        code += `${name(loan.place)} = ${name(i.loan)};\n`;
                    }
                    continue;
                }
                values.set(i.out.id, i.out.type);
                if (tail && b.result === i.out.id) {
                    if (i.op === 'inject' && declaration) {
                        // Keep the injected context across a loop iteration; its continuation
                        // restores/disposes only on normal return or a checked throw.
                        code += `{const closeNeed=rt.enterNeed(${q(i.name)},${name(i.value)});pending.push({ok:()=>{closeNeed();${cleanup(b) + after.plain}},lens:()=>{${cleanup(b) + after.lens}},prepare:()=>{closeNeed();${after.prepare}},raised:()=>{closeNeed();}});`;
                        return code + block(i.body, true) + '}';
                    }
                    if (i.op === 'scope') {
                        code += block(i.body, true, {
                            plain: cleanup(b) + after.plain,
                            lens: cleanup(b) + after.lens,
                            prepare: after.prepare,
                        });
                        return code;
                    }
                    if (i.op === 'case' || i.op === 'case-focus') {
                        code += `{const matched=${i.op === 'case-focus' ? `rt.read(${name(i.value)})` : `((v:${flow(values.get(i.value)!)})=>v)(${name(i.value)})`};`;
                        code += i.cases
                            .map(
                                (c) =>
                                    `if(${test(c.pattern, 'matched')}){${armStart(c, name(i.value))}${block(c.body, true, { plain: actions(c.setup ?? []) + actions(c.restored ?? []) + cleanup(b) + after.plain, lens: actions(c.restored ?? []) + cleanup(b) + after.lens, prepare: actions(c.setup ?? []) + after.prepare })}}`,
                            )
                            .join('');
                        return code + `throw new LaminarTrap('unmatched-case');}`;
                    }
                    if (i.op === 'call' && instances.get(i.callee)?.definition === declaration) {
                        const inst = instances.get(i.callee)!;
                        const borrowed = i.args.filter((a, k) => {
                            const t = inst.type.tag === 'fn' ? inst.type.args[k] : values.get(a);
                            return t?.tag === 'flow' && !t.owned;
                        });
                        const finish = borrowed
                            .slice()
                            .reverse()
                            .map(
                                (a) =>
                                    `${options.debug ? `rt.read(${name(a)});` : ''}${name(a)}.finish();`,
                            )
                            .join('');
                        const unwind = unwindActions(i.unwind ?? []);
                        // The invocation is tail-positioned, but its borrowed arguments and
                        // crossed scopes still end after the eventual result. Keep those
                        // continuations in heap storage rather than on the JavaScript stack.
                        code += `pending.push({ok:()=>{${finish}${cleanup(b) + after.plain}},lens:()=>{${finish}${cleanup(b) + after.lens}},prepare:()=>{${after.prepare}},raised:()=>{${finish}${unwind}}});`;
                        code += i.args
                            .map((a, k) => {
                                const t = values.get(a);
                                return t?.tag === 'flow'
                                    ? `${name(a)}.replace(${cast(materialize(`(${cast(name(a) + '.peek()', type(t.read))})`, t.read), type(t.write), true)});`
                                    : '';
                            })
                            .join('');

                        code += i.args
                            .map((a, k) => `a${k} = ${cast(name(a), flow(f.type.args[k]!), true)};`)
                            .join('');
                        const ds = [...required.get(declaration!)!];
                        if (ds.length)
                            code += `[${ds.map((p) => 'num_' + name(p))}] = [${ds.map((p) => `${cast(dictionary(inst.arguments.find((a) => a.parameter === p)!.type), `Num<${name(p)}>`, true)}`)}];`;
                        return code + 'continue tail;';
                    }
                }
                let e: string;
                switch (i.op) {
                    case 'constant':
                        e = literal(i.value);
                        break;
                    case 'string':
                        e =
                            q(i.head) +
                            i.parts
                                .map((p) => ` + scalarDisplay(${name(p.value)}) + ${q(p.tail)}`)
                                .join('');
                        break;
                    case 'tuple': {
                        const t = i.out.type;
                        e =
                            t.tag === 'plain' && t.value.tag === 'record'
                                ? `{${t.value.fields.map((f, k) => `[${q(f.name)}]: ${name(i.items[k]!)}`)}}`
                                : i.items.length
                                  ? `[${i.items.map(name)}]`
                                  : 'null';
                        break;
                    }
                    case 'record': {
                        const parts = i.parts
                            .map((p) =>
                                p.kind === 'spread'
                                    ? `Object.assign(record,${'value' in p.source ? name(p.source.value) : `rt.move(${slot(p.source.slot, p.type)},true)`});`
                                    : p.op === 'remove'
                                      ? `delete record[${q(p.name)}];`
                                      : `record[${q(p.name)}]=${name(p.value!)};`,
                            )
                            .join('');
                        e = `(()=>{const record:Record<string,unknown>=Object.create(null);${parts}${options.debug ? 'rt.restored(record);' : ''}return ${cast('record', flow(i.out.type), true)};})()`;
                        break;
                    }
                    case 'global':
                        e = global(i.instance);
                        break;
                    case 'need':
                        e = `rt.need<${flow(i.out.type)}>(${q(i.name)})`;
                        break;
                    case 'supply':
                        e = `rt.supply(${name(i.value)})`;
                        break;
                    case 'inject':
                        e = `rt.inject(${q(i.name)},${name(i.value)},()=>{${block(i.body)}})`;
                        break;
                    case 'throw':
                        e = `(()=>{${unwindActions(i.unwind)}throw new LaminarThrow(${name(i.value)});})()`;
                        break;
                    case 'widen':
                        e = name(i.value);
                        break;
                    case 'construct':
                    case 'variant':
                        e = `{tag:${q(i.name)},items:[${i.items.map(name)}]}`;
                        break;
                    case 'try':
                        e = `(()=>{try {${block(i.body)}} catch(error) {const ${name(i.caught.id)} = caughtValue<${flow(i.caught.type)}>(error);${block(i.handler)}}})()`;
                        break;
                    case 'move': {
                        const t = i.out.type;
                        if (t.tag !== 'plain') return fail('Lens move');
                        locals.add(i.slot.place);
                        e =
                            i.slot.path.length || lensPlaces.has(i.slot.place)
                                ? `rt.move(${slot(i.slot, t.value)})`
                                : `(()=>{const value=${cast(name(i.slot.place), type(t.value))};${options.debug ? `rt.restored(value);` : ''}${name(i.slot.place)}=EMPTY;return value;})()`;
                        break;
                    }
                    case 'acquire': {
                        const t = i.out.type;
                        if (t.tag !== 'flow') return fail('Acquire type');
                        e = slot(i.slot, t.read, t.write);
                        break;
                    }
                    case 'lens-construct':
                    case 'lens-variant':
                        e = `rt.constructorLens(${q(i.name)},[${i.items.map(name)}] as const,${q(reportingDescriptor(i.out.type.tag === 'flow' ? i.out.type.read : i.out.type.value, descriptors))})`;
                        break;
                    case 'lens-tuple':
                        e = `rt.tupleLens([${i.items.map(name)}] as const)`;
                        break;
                    case 'give':
                        e =
                            'loan' in i.from
                                ? name(i.from.loan)
                                : cast(`ownedState.give(${q(i.from.place)})`, flow(i.out.type));
                        break;
                    case 'aslens': {
                        const t = i.out.type;
                        if (t.tag !== 'flow') return fail('aslens type');
                        locals.add(i.backing);
                        placeTypes.set(i.backing, t.read);
                        e = `(()=>{${name(i.backing)}=${name(i.initial)};return rt.scoped(${slot({ place: i.backing, path: [] }, t.read, t.write)},()=>{rt.dispose((()=>{${block(i.cleanup)}})());});})()`;
                        break;
                    }
                    case 'swap':
                        e = cast(`rt.swap(${name(i.lens)},${name(i.value)})`, flow(i.out.type));
                        break;
                    case 'call': {
                        if (i.detached)
                            throw new BackendDiagnostic(
                                'unsupported-import',
                                'Detached calls require suspending mode',
                            );
                        const callType = values.get(i.callee);
                        const signature =
                            callType?.tag === 'plain' && callType.value.tag === 'fn'
                                ? callType.value
                                : undefined;
                        const initialize = i.args
                            .map((a, k) => {
                                const t = signature?.args[k];
                                return t?.tag === 'flow'
                                    ? `${name(a)}.replace(${cast(materialize(`(${cast(name(a) + '.peek()', type(t.read))})`, t.read), type(t.write), true)});`
                                    : '';
                            })
                            .join('');
                        e = `${name(i.callee)}(${i.args.map(name)})`;
                        const borrowed = i.args.filter((a, k) => {
                            const t = signature?.args[k];
                            return t?.tag === 'flow' && !t.owned;
                        });
                        const finish = borrowed
                            .slice()
                            .reverse()
                            .map(
                                (a) =>
                                    `${options.debug ? `rt.read(${name(a)});` : ''}${name(a)}.finish();`,
                            )
                            .join('');
                        if (i.unwind?.length || borrowed.length) {
                            const unwind = unwindActions(i.unwind ?? []);
                            e = `(()=>{let result: ${flow(i.out.type)};try {result=${e};}catch(error){if(!(error instanceof LaminarThrow))throw error;${finish}${unwind}throw error;}${i.out.type.tag === 'flow' ? 'return rt.scoped(result,()=>{' + finish + '});' : finish + 'return result;'}})()`;
                        }
                        e = `(()=>{${initialize}return ${e};})()`;
                        break;
                    }
                    case 'scope':
                        e = `(()=>{${block(i.body)}})()`;
                        break;
                    case 'case':
                    case 'case-focus':
                        {
                            const owner = name(i.value);
                            const value = i.op === 'case-focus' ? `rt.read(${owner})` : owner;
                            e = `(()=>{const matched=((v:${values.get(i.value)?.tag === 'flow' ? type((values.get(i.value) as SemanticFlow & { tag: 'flow' }).read) : flow(values.get(i.value)!)})=>v)(${value});${i.cases
                                .map((c) => {
                                    let start = '';
                                    start = armStart(c, owner);
                                    const restored = actions(c.restored ?? []);
                                    return `if(${test(c.pattern, 'matched')}){${start}const result=(()=>{${block(c.body)}})();${actions(c.setup ?? [])}return ${i.out.type.tag === 'flow' && restored ? `rt.scoped(result,()=>{${restored}})` : `(()=>{${restored}return result;})()`};}`;
                                })
                                .join('')}throw new LaminarTrap('unmatched-case');})()`;
                            break;
                        }
                        break;
                    case 'closure': {
                        const nested = u.functions.find((v) => v.id === i.function)!;
                        // A factory snapshots values, rather than closing over mutable places.
                        // Dictionaries can change during a self-tail loop, so snapshot them too.
                        e = `rt.closure((${nested.captures.map((c, k) => `capture${k}: ${c.lens ? `Lens<${type(c.type)},${type(c.lens.write)}>` : type(c.type)}`).join(',')})=>${functionCode(u, nested)},[${i.captures.map((c) => name(c.value))}] as const,${nested.captures.some((c) => c.lens)})`;
                        const ds = [...(declaration ? required.get(declaration)! : [])];
                        if (ds.length)
                            e = `((${ds.map((p) => `num_${name(p)}:Num<${name(p)}>`).join(',')})=>${e})(${ds.map((p) => 'num_' + name(p))})`;
                        break;
                    }
                    default:
                        return fail('Unknown instruction');
                }
                const descriptor =
                    i.out.type.tag === 'plain'
                        ? reportingDescriptor(i.out.type.value, descriptors)
                        : undefined;
                if (descriptor) e = `markReported(${e},${q(descriptor)})`;
                code += `const ${name(i.out.id)}: ${flow(i.out.type)} = ${e};\n`;
            }
            const isLens = values.get(b.result)?.tag === 'flow';
            const close = cleanup(b) + (isLens ? after.lens : after.plain);
            const result = tail && declaration ? `settle(${name(b.result)})` : name(b.result);
            return (
                code +
                (isLens && close
                    ? `${after.prepare}return ${tail && declaration ? 'settle(' : ''}rt.scoped(${name(b.result)},()=>{${close}})${tail && declaration ? ')' : ''};\n`
                    : (isLens ? after.prepare : '') + close + `return ${result};\n`)
            );
        };
        const params = f.parameters
            .map((p, k) => {
                if (!p.lensPlace) return bind(p.pattern, `a${k}`);
                locals.add(p.lensPlace);
                return `${name(p.lensPlace)} = a${k};${f.type.args[k]?.tag === 'flow' && f.type.args[k].owned ? `ownedState.hold(${q(p.lensPlace)},a${k});` : ''}\n`;
            })
            .join('');
        const body = block(f.body, !!declaration, {
            plain: 'ownedState.checkExit();',
            lens: 'ownedState.checkExit();',
            prepare: '',
        });
        const captures = f.captures
            .map(
                (c, k) =>
                    `${name(c.place)}=capture${k};${c.lens ? `ownedState.hold(${q(c.place)},capture${k});` : ''}`,
            )
            .join('');
        const ds = declaration
            ? [...required.get(declaration)!].map((p) => `num_${name(p)}: Num<${name(p)}>`)
            : [];
        const args = [...ds, ...f.type.args.map((a, k) => `a${k}: ${flow(a)}`)].join(',');
        const generic =
            declaration && u.signature.quantified.length
                ? `<${u.signature.quantified.map(name)}>`
                : '';
        // Place cells live inside each loop iteration: deferred continuations must
        // retain that iteration's storage rather than observe the next parameters.
        // Only LaminarThrow drains raised continuations; traps bypass all cleanup.
        return `${declaration ? `function ${name(declaration)}${generic}` : ''}(${args}): ${flow(f.type.result)} ${declaration ? '' : '=>'}{${declaration ? `const entryContext=rt.context();const pending: {ok:()=>void;lens:()=>void;prepare:()=>void;raised:()=>void}[]=[]; const drain=(raised:boolean,lens=false)=>{while(pending.length){const step=pending.pop()!;if(raised)step.raised();else if(lens)step.lens();else step.ok();}};const settle=(result:${flow(f.type.result)}):${flow(f.type.result)}=>{${f.type.result.tag === 'flow' ? 'for(let k=pending.length-1;k>=0;k--)pending[k]!.prepare();return rt.scoped(result,()=>drain(false,true));' : 'drain(false);return result;'}};try {tail: while(true) {` : ''}${[...locals].map((p) => `let ${name(p)}: unknown;`).join('\n')}const ownedState=rt.ownedLenses();${captures}${params}${body}${declaration ? '} }catch(error){if(error instanceof LaminarThrow)drain(true);throw error;}finally{rt.restoreContext(entryContext);}' : ''}}`;
    };
    const definitions = [...units.values()]
        .map((u) => {
            const closure = u.entry.instructions.find((i) => i.op === 'closure');
            if (!closure || closure.op !== 'closure')
                return fail('Definition entry is not a closure');
            return functionCode(
                u,
                u.functions.find((f) => f.id === closure.function)!,
                u.definition,
            );
        })
        .join('\n');
    const expressions = program.units.filter((u) => !u.definition);
    if (!expressions.length)
        throw new BackendDiagnostic('missing-entry', 'No top-level expression');
    const mains = expressions.map((u) =>
        functionCode(u, {
            id: u.id,
            origin: u.entry.origin,
            type: { tag: 'fn', args: [], result: { tag: 'plain', value: u.signature.type } },
            captures: [],
            parameters: [],
            body: u.entry,
        }),
    );
    const code = `${declarations()}\n${expressions.flatMap((u) => u.signature.quantified.map((p) => `type ${name(p)} = unknown;`)).join('\n')}\nconst rt = createRuntime({debug:${options.debug ?? false}});\n${definitions}\nexport function disposalCount() {return rt.disposalCount();}\nexport function main(host:TsHost={}) {rt.setHost(host);${mains.map((e, k) => `${k === mains.length - 1 ? 'return ' : ''}(${e})();`).join('\n')}}`;
    return { code, castCount };
}
