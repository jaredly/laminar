import { same, type Expr } from '@/src/backend/imperative/code.ts';
import { variantPointers } from '@/src/backend/lens-storage.ts';
import {
    homogeneous as sharedHomogeneous,
    sameStorage as sharedSameStorage,
} from '@/src/backend/lens-focus.ts';
import type { View, Expression, Data } from '../storage.ts';
import type { Statement } from '../syntax.ts';
import type { Lens, FunctionContext, Lowerable, Lowered } from './function.ts';
import type { LowerContext } from './context.ts';

/** Closures and restoration: lenses as runtime lens structs. Moved verbatim out of `lowerGo`; `ctx` and `fn` carry what these bodies read. */
export function closureFamily(ctx: LowerContext, fn: FunctionContext) {
    const {
        callableEntries,
        codes,
        dot,
        endpoint,
        field,
        flush,
        go,
        incoming,
        joinCode,
        layout,
        nativeCodes,
        program,
        read,
        resultAdapters,
        star,
        storage,
        sumParts,
        sumWriteBack,
        tagValue,
        type,
        unit,
        use,
        variant,
        zero,
    } = ctx;
    const { declare, flushParameters, fresh, lenses, locals, values } = fn;
    const homogeneous = (id: string): boolean => sharedHomogeneous(layout, id);
    const sameStorage = (a: Data, b: Data): boolean => sharedSameStorage(storage, a, b);
    /** The union a scattered lens denotes, built by statements into `into`; returns its name. */
    const sumUnion = (expression: Expr, id: string, into: Statement[]): string => {
        const parts = sumParts(id)!;
        const name = fresh();
        into.push(locals.declaration(name, type(parts.union)));
        const cases = layout(parts.union).fields.map((_, k) => {
            const v = variant(parts.union, k);
            const pointers = variantPointers(parts, k);
            const contents: Expr =
                pointers.length === 0
                    ? zero(v.layout)
                    : pointers[0]!.name.includes('_')
                      ? go`${type(v.layout)}{${joinCode(
                            pointers.map(
                                (p) =>
                                    go`${field(`item${p.index}`)}: ${star(dot(expression, p.name))}`,
                            ),
                            ', ',
                        )}}`
                      : star(dot(expression, pointers[0]!.name));
            return {
                label: tagValue(parts.union, k),
                body: [
                    locals.assign(
                        name,
                        go`${type(parts.union)}{tag: ${tagValue(parts.union, k)}, v${k}: ${contents}}`,
                    ),
                ] as Statement[],
            };
        });
        locals.mutable(name);
        into.push({ kind: 'switch', subject: dot(expression, 'tag'), cases });
        return name;
    };
    const runtimeLens = (
        name: string,
        id: string,
        after: (body: Statement[]) => void,
        readOnly = false,
    ): Lens => {
        const view = incoming(name, id);
        return {
            view,
            ...(readOnly ? { readOnly } : {}),
            finish: (body) => {
                const current = storage.get(view);
                if (
                    sumParts(id) &&
                    !Array.isArray(current) &&
                    current.scattered &&
                    same(current.scattered.lens, name)
                ) {
                    // Every write already went through the pointers; only the callback of a
                    // lens that carries one still has to run, with the final value.
                    const final: Statement[] = [];
                    const value = sumUnion(name, id, final);
                    body.push({
                        kind: 'if',
                        arms: [
                            {
                                condition: go`${dot(name, 'restore')} != nil`,
                                body: [
                                    ...final,
                                    go`${dot(name, 'restore')}(${dot(name, 'context')}, ${value})`,
                                ],
                            },
                        ],
                    });
                    after(body);
                    return;
                }
                if (readOnly) {
                    // Its producer may have more to restore; what it focuses is as it was.
                    const held = read(storage.get(view), endpoint(id, 'replacement'));
                    body.push({
                        kind: 'if',
                        arms: [
                            {
                                condition: go`${dot(name, 'restore')} != nil`,
                                body: [
                                    go`${dot(name, 'restore')}(${dot(name, 'context')}, ${held})`,
                                ],
                            },
                        ],
                    });
                    after(body);
                    return;
                }
                const replacement = declare(
                    endpoint(id, 'replacement'),
                    read(storage.get(view), endpoint(id, 'replacement')),
                    body,
                );
                const fallback: Statement[] = [];
                if (sumParts(id)) sumWriteBack(name, id, replacement, fallback);
                else flush(name, id, storage.get(view), fallback);
                body.push({
                    kind: 'if',
                    arms: [
                        {
                            condition: go`${dot(name, 'restore')} != nil`,
                            body: [
                                go`${dot(name, 'restore')}(${dot(name, 'context')}, ${replacement})`,
                            ],
                        },
                        { body: fallback },
                    ],
                });
                after(body);
            },
        };
    };
    /**
     * A lens as a runtime lens: its restoration becomes the `restore` function of a
     * struct built here (for the function's own result, with the incoming lenses'
     * write-back).
     */
    const closureLens = (
        lens: Lens,
        layoutId: string,
        body: Statement[],
        flushIncoming: boolean,
    ): string => {
        const build = (view: View, id: string): Expr => {
            const scattered = sumParts(id);
            if (scattered) {
                // The focus is a union copy; each field pointer addresses the matching member.
                const focus = declare(
                    scattered.union,
                    read(storage.get(view), scattered.union),
                    body,
                );
                locals.mutable(focus);
                return go`${type(id)}{tag: ${dot(focus, 'tag')}, ${joinCode(
                    scattered.pointers.map((p) => {
                        const member = dot(focus, `v${p.variant}`);
                        return go`${field(p.name)}: &${p.name.includes('_') ? dot(member, `item${p.index}`) : member}`;
                    }),
                    ', ',
                )}}`;
            }
            const l = layout(id),
                input = l.fields.find((f) => f.name === 'read');
            if (input?.kind === 'pointer' && input.layout) {
                const name = declare(input.layout, read(storage.get(view), input.layout), body);
                const output = l.fields.find((f) => f.name === 'replacement');
                const write =
                    output?.kind === 'pointer' && output.layout
                        ? declare(output.layout, zero(output.layout), body)
                        : undefined;
                return go`${type(id)}{read: ${locals.address(name)}${write ? go`, replacement: ${locals.address(write)}` : ''}}`;
            }
            return go`${type(id)}{${joinCode(
                l.fields
                    .filter((f) => f.name.startsWith('item'))
                    .map(
                        (f, n) =>
                            go`${field(f.name)}: ${build(storage.project(view, [n]), (f as { layout: string }).layout)}`,
                    ),
                ', ',
            )}}`;
        };
        const out = declare(layoutId, build(lens.view, layoutId), body);
        locals.mutable(out);
        const replacement = endpoint(layoutId, 'replacement');
        const saved = storage.snapshot();
        storage.put(lens.view, { expression: 'replacement', layout: replacement });
        const cleanup: Statement[] = [];
        lens.finish(cleanup);
        if (flushIncoming) flushParameters(cleanup);
        storage.reset(saved);
        body.push({
            head: go`${out}.restore = func(_ any, replacement ${type(replacement)}) ${type(unit.id)}`,
            body: [...cleanup, go`return ${zero(unit.id)}`],
        });
        return out;
    };
    const lowerClosure = (
        i: Lowerable,
        body: Statement[],
        id: string,
        value: (id: string) => Expr,
    ): Lowered | undefined => {
        let expr!: Expression;
        let constructed: { name: string; payload: Data } | undefined;
        /** Making callables. */
        switch (i.op) {
            case 'make-callable': {
                const callable = program.callables.find((cb) => cb.id === i.callable)!;
                // A captured lens rides in the environment as a self-contained struct.
                const packed = new Map(
                    i.captures.flatMap((capture, n) => {
                        const lens = lenses.get(capture.value);
                        if (!lens) return [];
                        const slot = layout(callable.environment).fields[n] as {
                            layout: string;
                        };
                        return [[capture.value, closureLens(lens, slot.layout, body, false)]];
                    }),
                );
                const entriesOf = () =>
                    joinCode(
                        callable.entries.map((e) => {
                            const w = program.wrappers.find((w) => w.id === e.wrapper)!;
                            if (w.kind === 'invoke') {
                                return go`, ${field(e.field)}: ${use(callableEntries.get(w.id) ?? codes.get(w.code)!)}`;
                            }
                            if (w.kind === 'adapt-lens-result') {
                                return go`, ${field(e.field)}: ${use(String(resultAdapters.get(w.id)))}`;
                            }
                            if (
                                (w.kind === 'native' || w.kind === 'host') &&
                                nativeCodes.has(w.id)
                            ) {
                                return go`, ${field(e.field)}: ${use(nativeCodes.get(w.id)!)}`;
                            }
                            return '';
                        }),
                        '',
                    );
                // Built when something reads the value, so that what it mentions
                // follows what survives.
                const hasEntries = callable.entries.some((e) => {
                    const w = program.wrappers.find((w) => w.id === e.wrapper)!;
                    return (
                        w.kind === 'invoke' ||
                        w.kind === 'adapt-lens-result' ||
                        ((w.kind === 'native' || w.kind === 'host') && nativeCodes.has(w.id))
                    );
                });
                if (!i.captures.length && !hasEntries) {
                    values.set(i.out.id, () => zero(id));
                    return undefined;
                }
                if (!i.captures.length) {
                    expr = () => go`${type(id)}{environment: nil${entriesOf()}}`;
                    break;
                }
                expr = () =>
                    go`${type(id)}{environment: &${type(callable.environment)}{${joinCode(
                        i.captures.map(
                            (c, n) => go`capture${n}: ${packed.get(c.value) ?? value(c.value)}`,
                        ),
                        ', ',
                    )} }${entriesOf()}}`;
                break;
            }
        }
        return { expr, constructed };
    };
    return { homogeneous, sameStorage, sumUnion, runtimeLens, closureLens, lowerClosure };
}
