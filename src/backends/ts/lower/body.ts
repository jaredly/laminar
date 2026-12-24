import { runtimeDefinition } from '@/src/runtime-services.ts';
import { borrowedCompletionOrder } from '@/src/typed-ir/place-semantics.ts';
import { reportingDescriptor } from '@/src/reporting.ts';
import { matchStatements } from '../control.ts';
import { focusBacking, type SymbolicView } from '../views.ts';
import {
    focusViewType,
    type IRBlock,
    type IRFunction,
    type IRPattern,
    type FocusArm,
    type Instance,
    type Instruction,
    type IRUnit,
} from '@/src/typed-ir/typed-ir.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import {
    printExpression,
    printStatements,
    simplifyValues,
    type Expression,
    type Statement,
} from '../syntax.ts';
import { fastReaderBody, FunctionState, parameterText, surround } from './function.ts';
import { hostedReference } from './hosted.ts';
import { fail, tableKey, walk, type TsModule } from './module.ts';
import { bind, rebuild, test, view } from './patterns.ts';
import {
    actions,
    closeFn,
    declareCell,
    finishLens,
    materialize,
    pathOf,
    pendingEntry,
    readView,
    restoreView,
    slot,
    storedLens,
    unwindActions,
    wrap,
} from './places.ts';
import { effectiveUnwind, planFunction } from './plan.ts';

const q = JSON.stringify;

function global(m: TsModule, i: Instance): string {
    const {
        program,
        options,
        name,
        native,
        units,
        required,
        dictionary,
        type,
        hot,
        annotation,
        flow,
        typeArgs,
    } = m;
    const resolved = runtimeDefinition(program, i.definition);
    if (resolved.startsWith('native/')) return native({ ...i, definition: resolved });
    // A selected platform's hosted operation is an ordinary import from the host module;
    // it never becomes a runtime native or an executable Laminar body.
    const hostSymbol = options.hostOperations?.get(i.definition);
    if (hostSymbol) return hostedReference(m, i, hostSymbol);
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
    // Instantiation expressions retain the Instance even when contextual inference
    // would choose a different generic instantiation. JavaScript needs only the name.
    // Hot mode resolves the entry through the caller's definition table, so a call site
    // compiled in an earlier generation reaches the current body for its fingerprint.
    const entry = hot ? `__lm_defs[${q(tableKey(u))}]` : name(i.definition);
    if (!ds.length) return entry + typeArgs(ts);
    const captured = ds.map((_, k) => `dict${k}`);
    const reference = `((${t.args.map((a, k) => `a${k}${annotation(flow(a))}`).join(',')}) => ${entry}${typeArgs(ts)}(${[...captured, ...t.args.map((_, k) => `a${k}`)].join(',')}))`;
    return `((${[...required.get(i.definition)!].map((p, k) => `${captured[k]}${annotation(`Num<${type(i.arguments.find((a) => a.parameter === p)!.type)}>`)}`).join(',')})=>${reference})(${ds})`;
}

/** The text of `fn`. `definition` is set when it is the body of that definition. */
export function functionCode(
    m: TsModule,
    unit: IRUnit,
    fn: IRFunction,
    definition?: string,
    entryName?: string,
): string {
    const plan = planFunction(m, unit, fn, definition);
    const f = new FunctionState(m, unit, fn, plan, definition);
    const fastBody = plan.fastReader && fastReaderBody(f, plan.fastReader);
    const params = parameterText(f);
    const exit = m.options.debug && plan.owned ? 'ownedState.checkExit();' : '';
    const body =
        fastBody ??
        block(
            f,
            fn.body,
            !!definition,
            { plain: exit, lens: exit, prepare: '' },
            { kind: 'delegate' },
        );
    return surround(f, params, body, entryName);
}

function callee(f: FunctionState, id: string): string {
    const instance = f.plan.directGlobals.get(id);
    return instance ? global(f.m, instance) : f.name(id);
}

function cleanup(f: FunctionState, b: IRBlock): string {
    return actions(f, b.cleanup);
}

/** What becomes of a block's result. */
type Completion = { kind: 'return' | 'delegate' | 'discard' } | { kind: 'assign'; target: string };

// `plain` orders all continuation work; lens results run `prepare` now
// (arm setup) and defer `lens` (restoration and crossed block cleanup).
type After = { plain: string; lens: string; prepare: string; sameCompletion?: boolean };

function armStart(
    f: FunctionState,
    c: { pattern: IRPattern } | FocusArm,
    owner: string,
    ownerId: string,
): string {
    const { m, plan, symbolicPlaces, symbolicLoans, locals, lensPlaces, placeTypes, typedPlaces } =
        f;
    const { focusFacts, symbolicViews, suspending, cast, annotation, typeArgs, type } = m;
    if (!('place' in c)) return bind(f, c.pattern, 'matched');
    const fact = focusFacts.get(c as FocusArm);
    if (focusBacking(fact, !symbolicViews) === 'functional' && fact) {
        const read = focusViewType(c.pattern),
            write = focusViewType(c.written);
        placeTypes.set(c.place, read);
        typedPlaces.set(c.place, read);
        const reconstruction = restoreView(
            f,
            ownerId,
            rebuild(m, c.written, `(${cast(f.name(c.place), type(write))})`),
            c.written.type,
        );
        // Branches share one ordered update plan. This is real immutable
        // reconstruction, retained by an escaping selected view; it is
        // neither a payload cell nor a runtime scoped-lens adapter.
        const restore = fact.read.fields.length ? f.spelling(`${c.loan}/restore`) : undefined;
        const close = restore ? `${suspending ? 'yield* ' : ''}${restore}();` : reconstruction;
        const descriptor: Extract<SymbolicView, { kind: 'focus' }> = {
            kind: 'focus',
            place: c.place,
            read,
            write,
            ownership: fact.view,
            close,
        };
        symbolicPlaces.set(c.place, descriptor);
        symbolicLoans.set(c.loan, descriptor);
        const needsPayload =
            fact.read.fields.length ||
            walk(c.body).some(
                (i) =>
                    ('slot' in i && i.slot.place === c.place) ||
                    (i.op === 'give' && 'loan' in i.from && i.from.loan === c.loan),
            );
        return (
            (needsPayload
                ? `let ${f.name(c.place)}${annotation(`${type(read)} | Empty`)}=${cast(view(c.pattern, 'matched'), type(read))};`
                : '') + (restore ? `const ${restore}=${closeFn(m, reconstruction)};` : '')
        );
    }
    lensPlaces.add(c.place);
    locals.add(c.place);
    placeTypes.set(c.place, focusViewType(c.pattern));
    const vt = type(focusViewType(c.pattern));
    const restored = plan.reading.lenses.has(ownerId)
        ? ''
        : `${owner}.replace(${cast(rebuild(m, c.written, `(${cast('rt.read(held)', type(focusViewType(c.written)), true)})`), 'never', true)});`;
    const close = restored + finishLens(m, owner);
    return `const held=rt.cell${typeArgs([vt, 'unknown'])}(${cast(view(c.pattern, 'matched'), vt, true)});const ${f.name(c.loan)}=rt.scoped(held,${closeFn(m, close)});${f.name(c.place)}=${f.name(c.loan)};`;
}

function matchTree(
    f: FunctionState,
    i: Extract<Instruction, { op: 'case' | 'case-focus' }>,
    tail: boolean,
    after: After,
    completion: Completion,
): Statement {
    const { m, symbolicPlaces, blockTrees } = f;
    const { program, js, cast, type } = m;
    const matchedFlow = f.plan.values.get(i.value)!;
    const semantic = matchedFlow.tag === 'flow' ? matchedFlow.read : matchedFlow.value;
    const matchedType = type(semantic);
    const matched: Statement = {
        kind: 'variable',
        name: 'matched',
        type: js ? undefined : matchedType,
        value: {
            kind: 'opaque',
            source: cast(
                i.op === 'case-focus' ? readView(f, i.value) : f.name(i.value),
                matchedType,
            ),
        },
    };
    return {
        kind: 'block',
        body: [
            matched,
            ...matchStatements(
                semantic,
                program.imports,
                i.cases.map((c) => {
                    const start = armStart(f, c, f.name(i.value), i.value);
                    const source = block(
                        f,
                        c.body,
                        tail,
                        {
                            plain:
                                actions(f, c.setup ?? []) +
                                actions(f, c.restored ?? []) +
                                after.plain,
                            lens: actions(f, c.restored ?? []) + after.lens,
                            prepare: actions(f, c.setup ?? []) + after.prepare,
                            sameCompletion: !c.setup?.length && after.sameCompletion !== false,
                        },
                        completion,
                    );
                    const focus = 'place' in c ? symbolicPlaces.get(c.place) : undefined;
                    const adapter = focus?.kind === 'focus' ? focus.adapter : undefined;
                    const body: Statement[] = [];
                    if (start) body.push({ kind: 'opaque', source: start });
                    if (adapter)
                        body.push({
                            kind: 'local',
                            id: adapter.name,
                            spelling: adapter.name,
                            value: { kind: 'opaque', source: adapter.source },
                        });
                    body.push(...(blockTrees.get(c.body) ?? [{ kind: 'opaque' as const, source }]));
                    return {
                        pattern: c.pattern,
                        condition: {
                            kind: 'opaque' as const,
                            source: test(m, c.pattern, 'matched'),
                        },
                        body,
                    };
                }),
                completion.kind !== 'assign' && completion.kind !== 'discard',
            ),
        ],
    };
}

function block(
    f: FunctionState,
    b: IRBlock,
    tail = false,
    after: After = { plain: '', lens: '', prepare: '', sameCompletion: true },
    completion: Completion = { kind: tail ? 'delegate' : 'return' },
): string {
    const {
        m,
        unit,
        definition,
        plan,
        parameterNames,
        recipes,
        symbolicPlaces,
        symbolicLoans,
        symbolicValues,
        locals,
        lensPlaces,
        placeTypes,
        typedPlaces,
        blockTrees,
    } = f;
    const {
        cells,
        directGlobals,
        directLensParameters,
        directSwaps,
        firstClass,
        instances,
        reading,
        usedValues,
        values,
    } = plan;
    const {
        options,
        js,
        suspending,
        required,
        descriptors,
        instructionFacts,
        symbolicViews,
        vectorAccess,
        cast,
        annotation,
        typeArgs,
        asConst,
        dictionary,
        literal,
        nativeExpression,
        type,
        flow,
    } = m;
    // A cleanup block can be rendered again under a different completion.
    // Never reuse a tree from an earlier rendering of that same IR block.
    blockTrees.delete(b);
    const statements: Statement[] = [];
    const emit = (source: string) => {
        if (source) statements.push({ kind: 'opaque', source });
    };
    const code = () => {
        const tree = simplifyValues(statements, completion.kind === 'delegate');
        return printStatements(tree);
    };
    for (const i of b.instructions) {
        if (i.op === 'bind') {
            if (!options.debug && i.pattern.kind === 'drop') continue;
            if (i.pattern.kind === 'bind' && !cells.has(i.pattern.slot.place)) {
                placeTypes.set(i.pattern.slot.place, i.pattern.type);
                recipes.set(i.pattern.slot.place, f.reference(i.value));
            } else emit(bind(f, i.pattern, f.name(i.value)));
            continue;
        }
        if (i.op === 'borrow') {
            const loan = unit.loans.find((l) => l.id === i.loan)!;
            const symbolic = symbolicValues.get(i.lens);
            if (symbolic?.kind === 'aggregate') {
                symbolicValues.set(i.loan, symbolic);
                recipes.set(i.loan, f.reference(i.lens));
                if (loan.owners) {
                    symbolicPlaces.set(loan.place, symbolic);
                    lensPlaces.add(loan.place);
                    recipes.set(loan.place, f.reference(i.lens));
                    const t = values.get(i.lens);
                    if (t?.tag === 'flow') placeTypes.set(loan.place, t.read);
                }
                continue;
            }
            emit(`const ${f.name(i.loan)} = ${f.name(i.lens)};\n`);
            if (loan.owners) {
                lensPlaces.add(loan.place);
                locals.add(loan.place);
                const borrowedType = values.get(i.lens);
                if (borrowedType?.tag === 'flow') placeTypes.set(loan.place, borrowedType.read);
                emit(`${f.name(loan.place)} = ${f.name(i.loan)};\n`);
            }
            continue;
        }
        if (i.op === 'call')
            for (const a of i.args) {
                if (symbolicValues.get(a)?.kind === 'aggregate' && recipes.has(a)) {
                    // Calls are an ABI boundary. Bind once before initialization,
                    // invocation and completion reuse this adapter.
                    emit(`const ${f.spelling(a)}${annotation(flow(values.get(a)!))}=${f.name(a)};`);
                    recipes.delete(a);
                }
            }
        if (
            completion.kind !== 'assign' &&
            completion.kind !== 'discard' &&
            b.result === i.out.id
        ) {
            if (tail && i.op === 'inject' && definition) {
                // Keep the injected context across a loop iteration; its continuation
                // restores/disposes only on normal return or a checked throw.
                emit(
                    `{const closeNeed=rt.enterNeed(${q(i.name)},${f.name(i.value)});${pendingEntry(m, `closeNeed();${cleanup(f, b) + after.plain}`, `${cleanup(f, b) + after.lens}`, `closeNeed();${after.prepare}`, 'closeNeed();')}`,
                );
                return code() + block(f, i.body, true) + '}';
            }
            if (
                i.op === 'try' &&
                !plan.pending &&
                !cleanup(f, b) &&
                !after.plain &&
                !after.lens &&
                !after.prepare
            ) {
                const body = block(f, i.body, false, after, completion);
                const handler = block(f, i.handler, false, after, completion);
                statements.push({
                    kind: 'try',
                    body: blockTrees.get(i.body) ?? [{ kind: 'opaque', source: body }],
                    caught: 'error',
                    handler: [
                        {
                            kind: 'local',
                            id: i.caught.id,
                            spelling: f.spelling(i.caught.id),
                            type: js ? undefined : flow(i.caught.type),
                            value: {
                                kind: 'call',
                                callee: { kind: 'verbatim-literal', source: 'caughtValue' },
                                types: js ? undefined : [flow(i.caught.type)],
                                args: [{ kind: 'verbatim-literal', source: 'error' }],
                            },
                        },
                        ...(blockTrees.get(i.handler) ?? [
                            { kind: 'opaque' as const, source: handler },
                        ]),
                    ],
                });
                return code();
            }
            if (i.op === 'scope') {
                emit(
                    block(f, i.body, tail, {
                        plain: cleanup(f, b) + after.plain,
                        lens: cleanup(f, b) + after.lens,
                        prepare: after.prepare,
                        sameCompletion: after.sameCompletion,
                    }),
                );
                return code();
            }
            if (
                i.op === 'case' &&
                i.cases.length === 2 &&
                values.get(i.value)?.tag === 'plain' &&
                i.cases.every(
                    (c) =>
                        c.pattern.kind === 'literal' &&
                        typeof c.pattern.value === 'boolean' &&
                        !c.setup?.length &&
                        !c.restored?.length,
                ) &&
                i.cases[0]!.pattern.kind === 'literal' &&
                i.cases[1]!.pattern.kind === 'literal' &&
                i.cases[0]!.pattern.value !== i.cases[1]!.pattern.value &&
                !cleanup(f, b) &&
                !after.plain &&
                !after.lens &&
                !after.prepare
            ) {
                const bodies = i.cases.map((c) => {
                    const source = block(f, c.body, tail, after, completion);
                    return blockTrees.get(c.body) ?? [{ kind: 'opaque' as const, source }];
                });
                const positive = i.cases[0]!.pattern.value === true;
                statements.push({
                    kind: 'if',
                    condition: f.reference(i.value),
                    then: bodies[positive ? 0 : 1]!,
                    otherwise: bodies[positive ? 1 : 0]!,
                });
                blockTrees.set(b, simplifyValues(statements, completion.kind === 'delegate'));
                return code();
            }
            if (i.op === 'case' || i.op === 'case-focus') {
                statements.push(
                    matchTree(
                        f,
                        i,
                        tail,
                        {
                            plain: cleanup(f, b) + after.plain,
                            lens: cleanup(f, b) + after.lens,
                            prepare: after.prepare,
                            sameCompletion: after.sameCompletion,
                        },
                        completion,
                    ),
                );
                blockTrees.set(b, simplifyValues(statements, completion.kind === 'delegate'));
                return code();
            }
            if (
                tail &&
                i.op === 'call' &&
                definition &&
                instances.get(i.callee)?.definition === definition
            ) {
                const inst = instances.get(i.callee)!;
                // Phase 4: transparent arguments are staged before any parameter is
                // rebound, so a permuted forwarding keeps the pre-rebinding handles.
                const transparentArguments = new Set(
                    i.args.flatMap((_, k) => (vectorAccess?.transparentArgument(i, k) ? [k] : [])),
                );
                const stagedName = (k: number) => f.spelling(`${i.out.id}/tail-argument/${k}`);
                const borrowed = i.args.filter((a, k) => {
                    const t = inst.type.tag === 'fn' ? inst.type.args[k] : values.get(a);
                    return (
                        t?.tag === 'flow' && t.lensMode !== 'own' && !transparentArguments.has(k)
                    );
                });
                const finish =
                    !options.debug &&
                    instructionFacts.get(i)?.call?.checkedThrow.arguments === 'empty'
                        ? ''
                        : borrowedCompletionOrder(borrowed)
                              .map(
                                  (a) =>
                                      `${options.debug ? `rt.read(${f.name(a)});` : ''}${finishLens(m, f.name(a))}`,
                              )
                              .join('');
                const unwind = unwindActions(f, effectiveUnwind(m, i));
                // The invocation is tail-positioned, but its borrowed arguments and
                // crossed scopes still end after the eventual result. Keep those
                // continuations in heap storage rather than on the JavaScript stack.
                if (plan.continuations.has(i.out.id))
                    emit(
                        pendingEntry(
                            m,
                            `${finish}${cleanup(f, b) + after.plain}`,
                            `${finish}${cleanup(f, b) + after.lens}`,
                            after.prepare,
                            `${finish}${unwind}`,
                            after.sameCompletion !== false,
                        ),
                    );
                emit(
                    i.args
                        .map((a, k) => {
                            if (transparentArguments.has(k) || reading.lenses.has(a)) return '';
                            const t = values.get(a);
                            return t?.tag === 'flow' &&
                                (options.debug ||
                                    instructionFacts.get(i)?.call?.materialization[k] !==
                                        'scalar-identity')
                                ? `${f.name(a)}.replace(${cast(materialize(`(${cast(f.name(a) + '.peek()', type(t.read))})`, t.read), type(t.write), true)});`
                                : '';
                        })
                        .join(''),
                );
                // Stage every transparent handle before rebinding, then assign from the
                // stage. Same-position rebinding is a no-op, and permutation is safe.
                emit(
                    [...transparentArguments]
                        .map((k) => `const ${stagedName(k)} = ${f.name(i.args[k]!)};`)
                        .join(''),
                );
                emit(
                    i.args
                        .map((a, k) => {
                            const source = transparentArguments.has(k) ? stagedName(k) : f.name(a);
                            return `${parameterNames[k]} = ${cast(source, flow(f.fn.type.args[k]!), true)};`;
                        })
                        .join(''),
                );
                const ds = [...required.get(definition!)!];
                if (ds.length)
                    emit(
                        `[${ds.map((p) => 'num_' + f.name(p))}] = [${ds.map((p) => `${cast(dictionary(inst.arguments.find((a) => a.parameter === p)!.type), `Num<${f.name(p)}>`, true)}`)}];`,
                    );
                return code() + 'continue tail;';
            }
        }
        let e: string;
        let structured: Expression | undefined;
        switch (i.op) {
            case 'constant':
                e = literal(i.value);
                break;
            case 'string':
                e =
                    q(i.head) +
                    i.parts
                        .map((p) => ` + scalarDisplay(${f.name(p.value)}) + ${q(p.tail)}`)
                        .join('');
                break;
            case 'tuple': {
                const t = i.out.type;
                e =
                    t.tag === 'plain' && t.value.tag === 'record'
                        ? `{${t.value.fields.map((field, k) => `[${q(field.name)}]: ${f.name(i.items[k]!)}`)}}`
                        : i.items.length
                          ? `[${i.items.map((v) => f.name(v))}]`
                          : 'null';
                break;
            }
            case 'record': {
                const parts = i.parts
                    .map((p) =>
                        p.kind === 'spread'
                            ? `Object.assign(record,${'value' in p.source ? f.name(p.source.value) : `rt.move(${slot(f, p.source.slot, p.type)},true)`});`
                            : p.op === 'remove'
                              ? `delete record[${q(p.name)}];`
                              : `record[${q(p.name)}]=${f.name(p.value!)};`,
                    )
                    .join('');
                e = `(()=>{const record${annotation('Record<string,unknown>')}=Object.create(null);${parts}${options.debug ? 'rt.restored(record);' : ''}return ${cast('record', flow(i.out.type), true)};})()`;
                break;
            }
            case 'global':
                if (directGlobals.has(i.out.id) && !firstClass.has(i.out.id)) continue;
                e = global(m, i.instance);
                break;
            case 'need':
                e = `rt.need${typeArgs([flow(i.out.type)])}(${q(i.name)}${
                    i.out.type.tag === 'plain' && i.out.type.mode === 'shared' ? ', true' : ''
                })`;
                break;
            case 'supply':
                e = `rt.supply(${f.name(i.value)})`;
                break;
            case 'inject':
                e = suspending
                    ? `yield* rt.inject(${q(i.name)},${f.name(i.value)},function*(){${block(f, i.body)}})`
                    : `rt.inject(${q(i.name)},${f.name(i.value)},()=>{${block(f, i.body)}})`;
                break;
            case 'trap':
                statements.push({
                    kind: 'throw',
                    value: {
                        kind: 'opaque',
                        source: `new LaminarTrap(${q(i.diagnostic.code)},${q(i.diagnostic.message)}${i.diagnostic.source ? `,${q(i.diagnostic.source)}` : ''})`,
                    },
                });
                blockTrees.set(b, simplifyValues(statements, completion.kind === 'delegate'));
                return code();
            case 'throw':
                emit(unwindActions(f, effectiveUnwind(m, i)));
                statements.push({
                    kind: 'throw',
                    value: {
                        kind: 'new',
                        callee: {
                            kind: 'verbatim-literal',
                            source: i.uncaught ? 'LaminarUncaught' : 'LaminarThrow',
                        },
                        args: [f.reference(i.value)],
                    },
                });
                blockTrees.set(b, simplifyValues(statements, completion.kind === 'delegate'));
                return code();
            case 'widen':
                e = f.name(i.value);
                break;
            case 'construct':
            case 'variant':
                e = `{tag:${q(i.name)},items:[${i.items.map((v) => f.name(v))}]}`;
                break;
            case 'try': {
                const needed = i.out.type.tag === 'flow' || usedValues.has(i.out.id);
                const next = needed
                    ? { kind: 'assign' as const, target: f.spelling(i.out.id) }
                    : { kind: 'discard' as const };
                if (needed)
                    statements.push({
                        kind: 'declare',
                        spelling: f.spelling(i.out.id),
                        type: js ? undefined : flow(i.out.type),
                    });
                const body = block(f, i.body, false, undefined, next);
                const handler = block(f, i.handler, false, undefined, next);
                statements.push({
                    kind: 'try',
                    body: blockTrees.get(i.body) ?? [{ kind: 'opaque', source: body }],
                    caught: 'error',
                    handler: [
                        {
                            kind: 'local',
                            id: i.caught.id,
                            spelling: f.spelling(i.caught.id),
                            type: js ? undefined : flow(i.caught.type),
                            value: {
                                kind: 'call',
                                callee: { kind: 'verbatim-literal', source: 'caughtValue' },
                                types: js ? undefined : [flow(i.caught.type)],
                                args: [{ kind: 'verbatim-literal', source: 'error' }],
                            },
                        },
                        ...(blockTrees.get(i.handler) ?? [
                            { kind: 'opaque' as const, source: handler },
                        ]),
                    ],
                });
                continue;
            }
            case 'move': {
                if (plan.terminalMoves.has(i)) {
                    // Injection lowers to a callback. TypeScript cannot carry an outer
                    // local's definite-value narrowing into that callback; the verified
                    // terminal move still guarantees that its slot is full.
                    recipes.set(
                        i.out.id,
                        !js && typedPlaces.has(i.slot.place) && plan.injects
                            ? {
                                  kind: 'opaque',
                                  source: `(${cast(f.name(i.slot.place), flow(i.out.type))})`,
                              }
                            : f.reference(i.slot.place),
                    );
                    continue;
                }
                const t = i.out.type;
                if (t.tag !== 'plain') return fail('Lens move');
                const symbolic = symbolicPlaces.get(i.slot.place);
                if (symbolic?.kind === 'focus') {
                    const root = f.name(i.slot.place),
                        path = q(pathOf(f, i.slot));
                    emit(
                        `const ${f.spelling(i.out.id)}${annotation(type(t.value))}=${cast(`rt.getPath(${root},${path})`, type(t.value))};${root}=${cast(`rt.setPath(${root},${path},EMPTY)`, `${type(symbolic.read)} | Empty`)};`,
                    );
                    continue;
                }
                declareCell(f, i.slot.place);
                e =
                    i.slot.path.length || lensPlaces.has(i.slot.place)
                        ? `rt.move(${!options.debug && !i.slot.path.length && directLensParameters.has(i.slot.place) ? f.name(i.slot.place) : slot(f, i.slot, t.value)})`
                        : `(()=>{const value=${cast(f.name(i.slot.place), type(t.value))};${options.debug ? `rt.restored(value);` : ''}${f.name(i.slot.place)}=EMPTY;return value;})()`;
                if (!options.debug && !i.slot.path.length && directLensParameters.has(i.slot.place))
                    structured = {
                        kind: 'call',
                        callee: { kind: 'verbatim-literal', source: 'rt.move' },
                        args: [f.reference(i.slot.place)],
                    };
                break;
            }
            case 'copy-read':
            case 'scalar-read': {
                const t = i.out.type;
                if (t.tag !== 'plain') return fail('Scalar read type');
                if (i.op === 'copy-read' && lensPlaces.has(i.slot.place)) {
                    // An opaque incoming lens may observe replace even when the
                    // preparation is identity-shaped. Keep its ABI preparation;
                    // the borrowed adapter owns no parent completion.
                    const adapter = f.spelling(`${i.out.id}/copy-view`);
                    emit(`const ${adapter}=${slot(f, i.slot, t.value)};`);
                    if (!reading.places.has(i.slot.place))
                        emit(
                            `${adapter}.replace(${cast(materialize(`(${cast(adapter + '.peek()', type(t.value))})`, t.value), type(t.value), true)});`,
                        );
                    e = `rt.copy(rt.read(${adapter}))`;
                    if (options.debug) {
                        emit(`const ${f.name(i.out.id)}=${e};rt.read(${adapter});`);
                        continue;
                    }
                    break;
                }
                if (
                    i.op === 'scalar-read' &&
                    !options.debug &&
                    !i.slot.path.length &&
                    !lensPlaces.has(i.slot.place) &&
                    !cells.has(i.slot.place)
                ) {
                    recipes.set(i.out.id, f.reference(i.slot.place));
                    continue;
                }
                if (cells.has(i.slot.place)) declareCell(f, i.slot.place);
                const base = lensPlaces.has(i.slot.place)
                    ? `(${cast(f.name(i.slot.place), 'Lens<unknown,unknown>')}).peek()`
                    : f.name(i.slot.place);
                e = `rt.scalarRead${typeArgs([type(t.value)])}(${base}${i.slot.path.length ? ',' + q(pathOf(f, i.slot)) : ''})`;
                structured = {
                    kind: 'call',
                    callee: { kind: 'verbatim-literal', source: 'rt.scalarRead' },
                    types: js ? undefined : [type(t.value)],
                    args: [
                        lensPlaces.has(i.slot.place)
                            ? { kind: 'opaque', source: base }
                            : f.reference(i.slot.place),
                        ...(i.slot.path.length
                            ? [
                                  {
                                      kind: 'array' as const,
                                      items: pathOf(f, i.slot).map((value) => ({
                                          kind: 'literal' as const,
                                          value,
                                      })),
                                  },
                              ]
                            : []),
                    ],
                };
                // A shared read of a plain value is an alias. The value is immutable and
                // cannot be written through, so a copy is unobservable; only an owned
                // read (an explicit `dup`/`!`) materializes independent storage.
                if (i.op === 'copy-read' && t.mode !== 'shared') {
                    e = `rt.copy(${e})`;
                    structured = {
                        kind: 'call',
                        callee: { kind: 'verbatim-literal', source: 'rt.copy' },
                        args: [structured!],
                    };
                }
                break;
            }
            case 'acquire': {
                const t = i.out.type;
                if (t.tag !== 'flow') return fail('Acquire type');
                // Phase 4: a proven call argument passes the caller's own lens handle
                // directly. No adapter (and so no prepare or finish) is created.
                if (vectorAccess?.transparentAcquire(i.out.id)) {
                    recipes.set(i.out.id, {
                        kind: 'opaque',
                        source: directLensParameters.has(i.slot.place)
                            ? f.name(i.slot.place)
                            : cast(f.name(i.slot.place), 'Lens<unknown,unknown>'),
                    });
                    continue;
                }
                const aggregate = symbolicPlaces.get(i.slot.place);
                if (aggregate?.kind === 'aggregate' && !i.slot.path.length) {
                    symbolicValues.set(i.out.id, {
                        ...aggregate,
                        borrowed: true,
                        ownership: instructionFacts.get(i)?.ownership,
                    });
                    recipes.set(i.out.id, {
                        kind: 'opaque',
                        source: `rt.borrow${typeArgs([type(t.read), type(t.write)])}(${f.name(i.slot.place)},[])`,
                    });
                    continue;
                }
                symbolicValues.set(i.out.id, {
                    kind: 'root',
                    root: i.slot.place,
                    path: pathOf(f, i.slot),
                    read: t.read,
                    ownership: instructionFacts.get(i)?.ownership,
                });
                if (directSwaps.has(i.out.id)) continue;
                e = slot(f, i.slot, t.read, t.write);
                if (
                    symbolicPlaces.get(i.slot.place)?.kind === 'focus' &&
                    plan.focusedValues.has(i.out.id) &&
                    plan.valueUses.get(i.out.id) === 1 &&
                    instructionFacts.get(i)?.completion === 'empty'
                ) {
                    recipes.set(i.out.id, {
                        kind: 'opaque',
                        source: `(${cast(e, flow(i.out.type))})`,
                    });
                    continue;
                }
                break;
            }
            case 'lens-construct':
            case 'lens-variant':
                e = `rt.constructorLens(${q(i.name)},[${i.items.map((v) => f.name(v))}]${asConst},${q(reportingDescriptor(i.out.type.tag === 'flow' ? i.out.type.read : i.out.type.value, descriptors))})`;
                if (symbolicViews) {
                    symbolicValues.set(i.out.id, {
                        kind: 'aggregate',
                        tag: i.name,
                        items: i.items,
                        children: i.items.map(
                            (id) =>
                                symbolicValues.get(id) ?? {
                                    kind: 'runtime',
                                    value: f.name(id),
                                    ownership: instructionFacts.get(i)?.ownership,
                                },
                        ),
                        ownership: instructionFacts.get(i)?.ownership,
                    });
                    // Creating the aggregate adapter has no reads or effects. Its
                    // children are already evaluated immutable lens references;
                    // defer this public ABI wrapper until it is actually consumed.
                    recipes.set(i.out.id, {
                        kind: 'opaque',
                        source: `(${cast(e, flow(i.out.type))})`,
                    });
                    continue;
                }
                break;
            case 'lens-tuple':
                e = `rt.tupleLens([${i.items.map((v) => f.name(v))}]${asConst})`;
                if (symbolicViews) {
                    symbolicValues.set(i.out.id, {
                        kind: 'aggregate',
                        items: i.items,
                        children: i.items.map(
                            (id) =>
                                symbolicValues.get(id) ?? {
                                    kind: 'runtime',
                                    value: f.name(id),
                                },
                        ),
                        ownership: instructionFacts.get(i)?.ownership,
                    });
                    recipes.set(i.out.id, { kind: 'opaque', source: e });
                    continue;
                }
                break;
            case 'give':
                if ('loan' in i.from && symbolicValues.has(i.from.loan))
                    symbolicValues.set(i.out.id, symbolicValues.get(i.from.loan)!);
                if ('loan' in i.from && symbolicLoans.has(i.from.loan)) {
                    const v = symbolicLoans.get(i.from.loan)!;
                    e = `rt.scoped(${slot(f, { place: v.place, path: [] }, v.read, v.write)},${closeFn(m, v.close)})`;
                } else
                    e =
                        'loan' in i.from
                            ? f.name(i.from.loan)
                            : cast(`ownedState.give(${q(i.from.place)})`, flow(i.out.type));
                break;
            case 'aslens': {
                const t = i.out.type;
                if (t.tag !== 'flow') return fail('aslens type');
                locals.add(i.backing);
                placeTypes.set(i.backing, t.read);
                e = wrap(
                    m,
                    `${f.name(i.backing)}=${f.name(i.initial)};return rt.scoped(${slot(f, { place: i.backing, path: [] }, t.read, t.write)},${closeFn(m, `${options.debug ? 'rt.dispose(' : ''}${suspending ? `yield* (function*(){${block(f, i.cleanup)}})()` : `(()=>{${block(f, i.cleanup)}})()`}${options.debug ? ')' : ''};`)});`,
                );
                break;
            }
            case 'swap': {
                const direct = directSwaps.get(i.lens);
                if (direct) {
                    const symbolic = symbolicPlaces.get(direct.place);
                    if (symbolic?.kind === 'focus') {
                        emit(
                            `${f.name(direct.place)}=${cast(`rt.setPath(${f.name(direct.place)},${q(pathOf(f, direct))},${f.name(i.value)})`, `${type(symbolic.read)} | Empty`)};`,
                        );
                    } else if (lensPlaces.has(direct.place)) {
                        statements.push({
                            kind: 'expression',
                            value: {
                                kind: 'call',
                                callee: {
                                    kind: 'verbatim-literal',
                                    source: `${storedLens(f, direct.place)}.replace`,
                                },
                                args: [f.reference(i.value)],
                            },
                        });
                    } else {
                        locals.add(direct.place);
                        statements.push({
                            kind: 'expression',
                            value: {
                                kind: 'assign',
                                target: f.reference(direct.place),
                                value: f.reference(i.value),
                            },
                        });
                    }
                    recipes.set(i.out.id, { kind: 'literal', value: null });
                    continue;
                }
                e = cast(
                    suspending
                        ? `(yield* rt.swapAsync(${f.name(i.lens)},${f.name(i.value)}))`
                        : `rt.swap(${f.name(i.lens)},${f.name(i.value)})`,
                    flow(i.out.type),
                );
                break;
            }
            case 'native':
            case 'call': {
                const callType =
                    i.op === 'native'
                        ? { tag: 'plain' as const, value: i.instance.type }
                        : values.get(i.callee);
                const signature =
                    callType?.tag === 'plain' && callType.value.tag === 'fn'
                        ? callType.value
                        : undefined;
                if (i.op === 'call' && i.detached) {
                    if (!suspending)
                        throw new BackendDiagnostic(
                            'unsupported-import',
                            'Detached calls require suspending mode',
                        );
                    const returns = signature?.result;
                    if (
                        returns &&
                        !(
                            returns.tag === 'plain' &&
                            (returns.value.tag === 'variable' ||
                                (returns.value.tag === 'tuple' && !returns.value.items.length))
                        )
                    )
                        throw new BackendDiagnostic(
                            'ts-unsupported',
                            'A spawned task must return ()',
                        );
                    // Read the task and its arguments here; the call runs on its own.
                    e = `rt.spawnTask(rt.call(${callee(f, i.callee)},[${i.args.map((v) => f.name(v)).join(',')}]))`;
                    break;
                }
                const callFacts = instructionFacts.get(i)?.call;
                // Phase 4: these arguments pass the caller's own lens handle, so they
                // need neither the identity preparation nor a caller-side finish.
                const transparentArgumentAt = (k: number): boolean =>
                    i.op === 'call' && vectorAccess?.transparentArgument(i, k) === true;
                const argument = (a: (typeof i.args)[number], k: number): string => {
                    const t = signature?.args[k];
                    return transparentArgumentAt(k) && t?.tag === 'flow'
                        ? cast(f.name(a), flow(t), true)
                        : f.name(a);
                };
                const initialize = i.args
                    .map((a, k) => {
                        if (transparentArgumentAt(k) || reading.lenses.has(a)) return '';
                        const t = signature?.args[k];
                        return t?.tag === 'flow' &&
                            (options.debug || callFacts?.materialization[k] !== 'scalar-identity')
                            ? `${f.name(a)}.replace(${cast(materialize(`(${cast(f.name(a) + '.peek()', type(t.read))})`, t.read), type(t.write), true)});`
                            : '';
                    })
                    .join('');
                const invoke =
                    i.op === 'native'
                        ? printExpression(
                              nativeExpression(
                                  i.instance,
                                  i.args.map((v) => f.reference(v)),
                              ),
                          )
                        : suspending
                          ? `yield* rt.call(${callee(f, i.callee)},[${i.args.map(argument).join(',')}])`
                          : `${callee(f, i.callee)}(${i.args.map(argument)})`;
                const borrowed = i.args.filter((_, k) => {
                    const t = signature?.args[k];
                    return t?.tag === 'flow' && t.lensMode !== 'own' && !transparentArgumentAt(k);
                });
                const finish =
                    !options.debug &&
                    instructionFacts.get(i)?.call?.checkedThrow.arguments === 'empty'
                        ? ''
                        : borrowedCompletionOrder(borrowed)
                              .map(
                                  (a) =>
                                      `${options.debug ? `rt.read(${f.name(a)});` : ''}${finishLens(m, f.name(a))}`,
                              )
                              .join('');
                // An uncaught call carries the callee's error past the unit boundary:
                // rethrow it as the class no program `catch` accepts.
                const throwOut = i.uncaught
                    ? 'throw new LaminarUncaught(error.value);'
                    : 'throw error;';
                if (!initialize && !finish && (i.op === 'native' || directGlobals.has(i.callee))) {
                    const invocation: Expression =
                        i.op === 'native'
                            ? nativeExpression(
                                  i.instance,
                                  i.args.map((v) => f.reference(v)),
                              )
                            : suspending
                              ? {
                                    kind: 'delegate',
                                    value: {
                                        kind: 'call',
                                        callee: {
                                            kind: 'verbatim-literal',
                                            source: 'rt.call',
                                        },
                                        types: js ? undefined : [flow(i.out.type)],
                                        args: [
                                            {
                                                kind: 'verbatim-literal',
                                                source: callee(f, i.callee),
                                            },
                                            {
                                                kind: 'array',
                                                items: i.args.map((a, k) =>
                                                    transparentArgumentAt(k)
                                                        ? {
                                                              kind: 'opaque' as const,
                                                              source: argument(a, k),
                                                          }
                                                        : f.reference(a),
                                                ),
                                            },
                                        ],
                                    },
                                }
                              : {
                                    kind: 'call',
                                    callee: {
                                        kind: 'verbatim-literal',
                                        source: callee(f, i.callee),
                                    },
                                    args: i.args.map((a, k) =>
                                        transparentArgumentAt(k)
                                            ? {
                                                  kind: 'opaque' as const,
                                                  source: argument(a, k),
                                              }
                                            : f.reference(a),
                                    ),
                                };
                    if (!effectiveUnwind(m, i).length && !i.uncaught) structured = invocation;
                    else if (
                        i.out.type.tag === 'plain' &&
                        !reportingDescriptor(i.out.type.value, descriptors)
                    ) {
                        statements.push(
                            {
                                kind: 'declare',
                                spelling: f.spelling(i.out.id),
                                type: js ? undefined : flow(i.out.type),
                            },
                            {
                                kind: 'try',
                                body: [
                                    {
                                        kind: 'expression',
                                        value: {
                                            kind: 'assign',
                                            target: f.reference(i.out.id),
                                            value: invocation,
                                        },
                                    },
                                ],
                                caught: 'error',
                                handler: [
                                    {
                                        kind: 'opaque',
                                        source: `if(!(error instanceof LaminarThrow))throw error;${unwindActions(f, effectiveUnwind(m, i))}${throwOut}`,
                                    },
                                ],
                            },
                        );
                        continue;
                    }
                }
                if (
                    (effectiveUnwind(m, i).length || finish || i.uncaught) &&
                    i.out.type.tag === 'plain'
                ) {
                    emit(initialize);
                    statements.push({
                        kind: 'declare',
                        spelling: f.spelling(i.out.id),
                        type: js ? undefined : flow(i.out.type),
                    });
                    statements.push({
                        kind: 'try',
                        caught: 'error',
                        body: [
                            {
                                kind: 'expression',
                                value: {
                                    kind: 'assign',
                                    target: f.reference(i.out.id),
                                    value: { kind: 'opaque', source: invoke },
                                },
                            },
                        ],
                        handler: [
                            {
                                kind: 'opaque',
                                source: `if(!(error instanceof LaminarThrow))throw error;${finish}${unwindActions(f, effectiveUnwind(m, i))}${throwOut}`,
                            },
                        ],
                    });
                    emit(finish);
                    const descriptor = reportingDescriptor(i.out.type.value, descriptors);
                    if (descriptor) emit(`markReported(${f.spelling(i.out.id)},${q(descriptor)});`);
                    continue;
                }
                if (effectiveUnwind(m, i).length || finish || i.uncaught) {
                    const unwind = unwindActions(f, effectiveUnwind(m, i));
                    const body = `${initialize}let result${annotation(flow(i.out.type))};try {result=${invoke};}catch(error){if(!(error instanceof LaminarThrow))throw error;${finish}${unwind}${throwOut}}${i.out.type.tag === 'flow' ? `return rt.scoped(result,${closeFn(m, finish)});` : finish + 'return result;'}`;
                    e = suspending ? `yield* (function*(){${body}})()` : `(()=>{${body}})()`;
                } else {
                    e =
                        suspending && initialize
                            ? `yield* (function*(){${initialize}return ${invoke};})()`
                            : initialize
                              ? `(()=>{${initialize}return ${invoke};})()`
                              : invoke;
                }
                break;
            }
            case 'scope': {
                const needed = i.out.type.tag === 'flow' || usedValues.has(i.out.id);
                if (needed)
                    statements.push({
                        kind: 'declare',
                        spelling: f.spelling(i.out.id),
                        type: js ? undefined : flow(i.out.type),
                    });
                const body = block(
                    f,
                    i.body,
                    false,
                    undefined,
                    needed ? { kind: 'assign', target: f.spelling(i.out.id) } : { kind: 'discard' },
                );
                statements.push({
                    kind: 'block',
                    body: blockTrees.get(i.body) ?? [{ kind: 'opaque', source: body }],
                });
                continue;
            }
            case 'case':
            case 'case-focus': {
                const needed = i.out.type.tag === 'flow' || usedValues.has(i.out.id);
                if (needed)
                    statements.push({
                        kind: 'declare',
                        spelling: f.spelling(i.out.id),
                        type: js ? undefined : flow(i.out.type),
                    });
                statements.push(
                    matchTree(
                        f,
                        i,
                        false,
                        { plain: '', lens: '', prepare: '', sameCompletion: true },
                        needed
                            ? { kind: 'assign', target: f.spelling(i.out.id) }
                            : { kind: 'discard' },
                    ),
                );
                const descriptor =
                    i.out.type.tag === 'plain'
                        ? reportingDescriptor(i.out.type.value, descriptors)
                        : undefined;
                if (descriptor && needed)
                    emit(`markReported(${f.spelling(i.out.id)},${q(descriptor)});`);
                continue;
            }
            case 'closure': {
                const nested = unit.functions.find((v) => v.id === i.function)!;
                // A factory snapshots values, rather than closing over mutable places.
                // Dictionaries can change during a self-tail loop, so snapshot them too.
                // A closure with no state or linear capture is shared by the checker, so
                // debug builds must not treat every holder as the same affine one.
                const shareable = options.debug && nested.type.capture === undefined;
                e = `rt.closure((${nested.captures.map((c, k) => `capture${k}${annotation(c.lens ? `Lens<${type(c.type)},${type(c.lens.write)}>` : type(c.type))}`).join(',')})=>${functionCode(m, unit, nested)},[${i.captures.map((c) => f.name(c.value))}]${asConst},${nested.captures.some((c) => c.lens)}${shareable ? ',true' : ''})`;
                const ds = [...(definition ? required.get(definition)! : [])];
                if (ds.length)
                    e = `((${ds.map((p) => `num_${f.name(p)}${annotation(`Num<${f.name(p)}>`)}`).join(',')})=>${e})(${ds.map((p) => 'num_' + f.name(p))})`;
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
        // Recipes only contain immutable, non-observing values. Char construction,
        // numeric dictionaries, calls, reads and allocations stay at this instruction.
        if (
            !descriptor &&
            (i.op === 'widen' ||
                (i.op === 'constant' &&
                    !(typeof i.value === 'object' && i.value !== null && 'char' in i.value)) ||
                (i.op === 'global' && directGlobals.has(i.out.id)))
        ) {
            recipes.set(
                i.out.id,
                i.op === 'widen' ? f.reference(i.value) : { kind: 'verbatim-literal', source: e },
            );
            continue;
        }
        let value: Expression = descriptor
            ? { kind: 'opaque', source: e }
            : (structured ?? { kind: 'opaque', source: e });
        if (
            i.op === 'tuple' &&
            !descriptor &&
            !(i.out.type.tag === 'plain' && i.out.type.value.tag === 'record')
        )
            value = i.items.length
                ? { kind: 'array', items: i.items.map((v) => f.reference(v)) }
                : { kind: 'literal', value: null };
        const inferred =
            !!structured &&
            structured.kind !== 'opaque' &&
            i.out.type.tag === 'plain' &&
            i.out.type.value.tag === 'con' &&
            ['Int', 'Float', 'Bool', 'U8', 'U32', 'U64', 'Char', 'String'].includes(
                i.out.type.value.name,
            );
        if (!usedValues.has(i.out.id) && i.out.type.tag === 'plain') {
            statements.push({ kind: 'expression', value });
            continue;
        }
        statements.push({
            kind: 'local',
            id: i.out.id,
            spelling: f.spelling(i.out.id),
            type: js || inferred ? undefined : flow(i.out.type),
            value,
        });
    }
    const isLens = values.get(b.result)?.tag === 'flow';
    const close = cleanup(f, b) + (isLens ? after.lens : after.plain);
    const settling = tail && definition && plan.pending;
    const result = settling
        ? `${suspending ? 'yield* ' : ''}settle(${f.name(b.result)})`
        : f.name(b.result);
    if (completion.kind === 'discard') {
        // Evaluation has already occurred at its original instruction. Completion
        // is still ordered even though the branch result has no consumer.
        emit((isLens ? after.prepare : '') + close);
        blockTrees.set(b, simplifyValues(statements, false));
        return code();
    }
    if (completion.kind === 'assign') {
        emit(
            isLens && close
                ? `${after.prepare}${completion.target}=rt.scoped(${f.name(b.result)},${closeFn(m, close)});`
                : `${isLens ? after.prepare : ''}${close}${completion.target}=${result};`,
        );
        blockTrees.set(b, simplifyValues(statements, false));
        return code();
    }
    if (!close && !settling && !after.prepare) {
        const tree = simplifyValues(
            [...statements, { kind: 'return', value: f.reference(b.result) }],
            completion.kind === 'delegate',
        );
        blockTrees.set(b, tree);
        return printStatements(tree);
    }
    return (
        code() +
        (isLens && close
            ? `${after.prepare}return ${settling ? `${suspending ? 'yield* ' : ''}settle(` : ''}rt.scoped(${f.name(b.result)},${closeFn(m, close)})${settling ? ')' : ''};\n`
            : (isLens ? after.prepare : '') + close + `return ${result};\n`)
    );
}
