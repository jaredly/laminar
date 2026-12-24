import type { ConcreteProgram, ConcreteBlock } from '@/src/concrete-ir/concrete-ir.ts';
import type { SemanticFlow } from '@/src/frontend/elaborated.ts';
import type { Cell, Data, View } from './storage.ts';
import { type SlotRef, positions } from '@/src/typed-ir/typed-ir.ts';
import { addBoundaryExport, startMarshalling } from './boundary-marshal.ts';
import { declareConstants, constantLoader } from './lower/constants.ts';
import { declareFunctions, declareHeaders, declareTypes, signature } from './lower/declarations.ts';
import { testProgram } from './lower/entries.ts';
import { libraryExports } from './lower/exports.ts';
import { unsupported } from './lower/layouts.ts';
import { startModule, type COptions } from './lower/module.ts';
import { drop, duplicate, reaches, shareValue } from './lower/ownership.ts';
import { addRuntime } from './lower/runtime.ts';
import { flush, incoming, newStorage, noFinish } from './lower/storage.ts';
import { addDisposers, addNativeWrappers, addResultAdapters } from './lower/wrappers.ts';
import {
    suppressUnused,
    type FunctionContext,
    type Handler,
    type Lens,
    type Lowered,
    type Variable,
} from './lower/function.ts';
import { projectionFamily } from './lower/projections.ts';
import { closureFamily } from './lower/closures.ts';
import { callFamily } from './lower/calls.ts';
import {
    blockCleanup,
    borrowLoan,
    finishedLens,
    giveLens,
    indexOutputs,
    markReturned,
    readingOf,
} from '@/src/backend/lowering-frame.ts';
import { matchFamily } from './lower/matches.ts';
import { constructFamily } from './lower/constructs.ts';
import { cSyntax, type Statement, type TranslationUnit } from './syntax.ts';
import { Locals } from '@/src/backend/imperative/locals.ts';
import { same, type Expr } from '@/src/backend/imperative/code.ts';
import { isLocal, visit } from '@/src/backend/imperative/statements.ts';
import { stringRuntime } from './strings.ts';
import { loopSelfTailCalls } from './tail-calls.ts';
import { takesName } from '@/src/backend/local-names.ts';

/**
 * Lower to C. Without exports, the translation unit is a test program whose `main`
 * prints each entry's result. With exports, it is a library: each export is a public
 * function with a host ABI, described by the returned header, and there is no `main`.
 */
export function lowerC(program: ConcreteProgram, options: COptions = {}): TranslationUnit {
    const low = startModule(program, options);
    const { layouts, names, code, registry } = low;
    const { codes, refs, type, use } = names;
    const { cc, returning, zero } = code;
    const { layout, unit } = layouts;
    const strings = program.layouts.some((l) => l.kind === 'string') ? stringRuntime() : undefined;
    // The order of these steps is the order of what they declare.
    declareHeaders(low, options.boundary);
    declareTypes(low, strings);
    declareFunctions(low, strings);
    addDisposers(low);
    const marshal = options.boundary && startMarshalling(low, options.boundary);
    addNativeWrappers(low, marshal);
    addResultAdapters(low);
    const constants = declareConstants(low);
    // Unit captures carry no information or ownership. Keep the concrete ABI and
    // verifier contract intact; reconstruct these values at the C boundary.
    const erasedEnvironment = (captures: readonly { layout: string }[]) =>
        !!options.optimize && captures.every((c) => layout(c.layout).kind === 'unit');
    const functions: TranslationUnit['functions'] = program.code.flatMap((c) =>
        refs.within(codes.get(c.id)!, () => {
            // A value nothing reads is never spelled, so it mentions no types.
            const values = new Map<string, Expr | (() => Expr)>(),
                lenses = new Map<string, Lens>(),
                places = new Map<string, View>();
            const locals = new Locals(cSyntax);
            code.activeLocals = locals;
            const storage = newStorage(low);
            let counter = 0;
            const fresh = () => locals.reference(`v${counter++}`);
            const {
                parameterNames: sources,
                bindingName,
                versionName,
                hint,
            } = names.bodies.get(c.id)!;
            const parameterNames = ['environment', ...sources];
            parameterNames.forEach((n) => locals.reference(n));
            const variables: Variable[] = c.parameters.map((p, i) => ({
                name: sources[i]!,
                type: type(p.layout),
            }));
            const lensSlots = new Map<string, SlotRef>();
            const own = layouts.abi(c.abi);
            const handlers: Handler[] = [];
            /** Owned lenses this function was handed, by place, until it ends or moves them. */
            const held = new Map<string, Lens>();
            const sourceUnit = program.semantic.program.units.find((u) => u.id === c.unit)!;
            const source = sourceUnit.functions.find((f) => f.id === c.function);
            const reading = readingOf(sourceUnit, source);
            const ownsParameter = (n: number): boolean => {
                const argument = source?.type.args[n];
                return argument?.tag === 'flow' && argument.lensMode === 'own';
            };
            /** The layout of each local `declare` made, by name. */
            const declaredLayouts = new Map<string, string>();
            /** Mention the types of the declarations that survive in `body`. */
            const mentionDeclared = <T extends Statement[]>(body: T): T => {
                visit(body, (s) => {
                    const id =
                        isLocal(s) && s.kind === 'local' ? declaredLayouts.get(s.name) : undefined;
                    if (id !== undefined) type(id);
                });
                return body;
            };
            const declare = (
                id: string,
                expression: Expr,
                body: Statement[],
                name = fresh(),
                options: { pure?: boolean; inline?: boolean; effect?: boolean } = {},
            ): string => {
                // A declaration the passes prune mentions nothing: `mentionDeclared` records the
                // types of those that survive.
                declaredLayouts.set(name, id);
                const [declaredType, zeroed] = refs.ignoring(() => [type(id), zero(id)] as const);
                variables.push({ name, type: declaredType, layout: id });
                const zeroInitial = same(expression, zeroed);
                body.push(
                    locals.declaration(name, declaredType, expression, {
                        ...options,
                        // A zero value nothing reads or writes has no purpose.
                        pure: options.pure || zeroInitial,
                        zeroInitial,
                    }),
                );
                return name;
            };
            /** A local that raw statements write through or address: never substituted or pruned. */
            const cell = (
                name: string,
                ctype: string,
                init: Expr | undefined,
                body: Statement[],
            ) => {
                variables.push({ name, type: ctype });
                body.push(locals.declaration(name, ctype, init));
                locals.mutable(name);
                return name;
            };
            const setup: Statement[] = [];
            /** Storage cells that are a focus view over its owner's own storage. */
            const inPlaceCells = new Set<Cell>();
            /** The live leaf an in-place field had before a move emptied it, by cell and path. */
            const homes = new Map<Cell, Map<string, Data>>();
            const parameters: FunctionContext['parameters'] = [];
            // Incoming lenses as passed, so a call that needs the same lens can forward one.
            const physicalLenses: { expression: string; layout: string; data: Data }[] = [];
            // A lens that is only read is left as it was: what it is of may be shared.
            const flushParameters = (body: Statement[]) =>
                parameters.forEach(
                    (p) =>
                        p.readOnly || flush(low, p.expression, p.layout, storage.get(p.view), body),
                );
            const ref = (s: SlotRef) =>
                storage.project(
                    places.get(s.place) ?? unsupported('Unavailable C place'),
                    positions(s.path),
                );
            const spelled = (v: Expr | (() => Expr) | undefined): Expr | undefined =>
                typeof v === 'function' ? v() : v;
            const value = (id: string): Expr =>
                spelled(values.get(id)) ?? unsupported('Indirect/function value requires phase 6');
            /** Cleanup of the blocks being lowered whose result is the function's returned lens. */
            const enclosingFinishes: ((body: Statement[]) => void)[] = [];
            /** Enclosing cleanup a forwarding join already ran inside each arm's restoration. */
            const consumed = new Set<(body: Statement[]) => void>();
            const loans = new Map<string, Lens>();
            const outputLayouts = new Map<string, string>();
            const outputTypes = new Map<string, SemanticFlow>();
            /** Values whose type is shared: other holders may reference their allocations. */
            const sharedValues = new Set<string>();
            /** Lens-valued instructions whose result is the function's returned lens. */
            const returned = new Set<string>();
            const fn: FunctionContext = {
                c,
                storage,
                optimize: options.optimize,
                values,
                lenses,
                places,
                locals,
                contexts: 0,
                fresh,
                sources,
                bindingName,
                versionName,
                hint,
                parameterNames,
                variables,
                lensSlots,
                own,
                handlers,
                held,
                source,
                ownsParameter,
                reading,
                declaredLayouts,
                mentionDeclared,
                declare,
                cell,
                setup,
                inPlaceCells,
                homes,
                parameters,
                physicalLenses,
                flushParameters,
                ref,
                spelled,
                value,
                enclosingFinishes,
                consumed,
                loans,
                outputLayouts,
                outputTypes,
                sharedValues,
                returned,
                rememberHome: (...args) => rememberHome(...args),
                home: (...args) => home(...args),
                through: (...args) => through(...args),
                writeBack: (...args) => writeBack(...args),
                bind: (...args) => bind(...args),
                copied: (...args) => copied(...args),
                nothing: (...args) => nothing(...args),
                fieldLayout: (...args) => fieldLayout(...args),
                settle: (...args) => settle(...args),
                open: (...args) => open(...args),
                openScattered: (...args) => openScattered(...args),
                enterFocus: (...args) => enterFocus(...args),
                homogeneous: (...args) => homogeneous(...args),
                sameStorage: (...args) => sameStorage(...args),
                closureLens: (...args) => closureLens(...args),
                runtimeLens: (...args) => runtimeLens(...args),
                forwardable: (...args) => forwardable(...args),
                adapt: (...args) => adapt(...args),
                literal: (...args) => literal(...args),
                matches: (...args) => matches(...args),
                emitMatch: (...args) => emitMatch(...args),
                leave: (...args) => leave(...args),
                joinPaths: (...args) => joinPaths(...args),
                block: (...args) => block(...args),
            };
            const {
                rememberHome,
                home,
                through,
                writeBack,
                bind,
                copied,
                nothing,
                fieldLayout,
                settle,
                open,
                openScattered,
                enterFocus,
            } = projectionFamily(low, fn);
            const { homogeneous, sameStorage, closureLens, runtimeLens, lowerClosure } =
                closureFamily(low, fn);
            const { forwardable, forwardsQuietly, adapt, lowerCall } = callFamily(low, fn);
            const { literal, matches, emitMatch, leave, joinPaths, lowerBranch } = matchFamily(
                low,
                fn,
            );
            const { lowerConstruct } = constructFamily(low, fn);
            c.parameters.forEach((p, i) => {
                // An owned lens is not written back for the caller: it ends here, or moves on.
                if (p.lensPlace && ownsParameter(i)) return;
                if (p.lensPlace) {
                    const view = incoming(low, storage, sources[i]!, p.layout);
                    places.set(p.lensPlace, view);
                    parameters.push({
                        expression: sources[i]!,
                        layout: p.layout,
                        view,
                        readOnly: reading.places.has(p.lensPlace),
                    });
                    physicalLenses.push({
                        expression: sources[i]!,
                        layout: p.layout,
                        data: storage.get(view),
                    });
                } else
                    bind(p.pattern, { expression: sources[i]!, layout: p.layout }, undefined, true);
            });
            const block = (b: ConcreteBlock, body: Statement[]): Expr => {
                const finish = blockCleanup(
                    b,
                    { loans, held },
                    (slot, body) => {
                        drop(low, storage.get(ref(slot)), body);
                        storage.put(ref(slot), { expression: zero(unit.id), layout: unit.id });
                    },
                    unsupported,
                );
                const tracked = returned.has(b.result);
                if (tracked) enclosingFinishes.push(finish);
                for (const i of b.instructions) {
                    if (i.op === 'bind') {
                        bind(
                            i.pattern,
                            {
                                expression: value(i.value),
                                layout: outputLayouts.get(i.value)!,
                            },
                            body,
                            sharedValues.has(i.value),
                        );
                        continue;
                    }
                    if (i.op === 'borrow') {
                        borrowLoan(
                            { loans, places },
                            program.semantic.program.units.find((u) => u.id === c.unit)?.loans ??
                                [],
                            i.loan,
                            lenses.get(i.lens)!,
                            unsupported,
                        );
                        continue;
                    }
                    if (i.op === 'trap') {
                        const d = i.diagnostic;
                        body.push(
                            cc`${use('laminar_trap')}(${JSON.stringify(d.code)}, ${JSON.stringify(d.message)}, ${d.source ? JSON.stringify(d.source.file) : 'NULL'}, ${d.source?.span.start ?? -1}, ${d.source?.span.end ?? -1});`,
                        );
                        continue;
                    }
                    if (i.op === 'give') {
                        giveLens({ lenses, loans, held }, i.out.id, i.from, unsupported);
                        continue;
                    }
                    const hinted = hint(i, (id) => lensSlots.get(id));
                    const id = i.out.layout,
                        name =
                            hinted && takesName(i)
                                ? locals.reference(versionName(hinted))
                                : fresh();
                    let lowered: Lowered | undefined;
                    switch (i.op) {
                        case 'aslens':
                        case 'constant':
                        case 'string':
                        case 'construct':
                        case 'tuple':
                        case 'copy-read':
                        case 'scalar-read':
                        case 'move':
                        case 'acquire':
                        case 'lens-tuple':
                        case 'lens-construct':
                        case 'swap':
                            lowered = lowerConstruct(i, body, id, name);
                            break;
                        case 'make-callable':
                            lowered = lowerClosure(i, body, id);
                            break;
                        case 'throw':
                        case 'try':
                        case 'scope':
                        case 'case':
                        case 'case-focus':
                            lowered = lowerBranch(i, body, id, name);
                            break;
                        case 'native':
                        case 'invoke':
                            lowered = lowerCall(i, body, id, name);
                            break;
                        default:
                            return unsupported(`Unknown operation ${(i as { op: string }).op}`);
                    }
                    if (!lowered) continue;
                    declare(id, lowered.expr, body, name, {
                        pure: lowered.pure || lowered.removable,
                    });
                    values.set(i.out.id, name);
                }
                if (tracked) enclosingFinishes.pop();
                // Everything it held went out with the throw.
                if (b.diverges) return zero(b.layout);
                if (lenses.has(b.result)) {
                    lenses.set(b.result, finishedLens(lenses.get(b.result)!, finish, consumed));
                    return '';
                }
                finish(body);
                return value(b.result);
            };
            indexOutputs(c.body, outputLayouts, outputTypes, (out) => {
                if (out.type.tag === 'plain' && out.type.mode === 'shared')
                    sharedValues.add(out.id);
            });
            markReturned(returned, c.body, c.body.result);
            const body: Statement[] = [...setup];
            const hold = (place: string, name: string, layoutId: string) => {
                const lens = runtimeLens(name, layoutId, noFinish);
                held.set(place, lens);
                places.set(place, lens.view);
            };
            c.parameters.forEach((p, i) => {
                if (p.lensPlace && ownsParameter(i)) hold(p.lensPlace, sources[i]!, p.layout);
            });
            c.captures.forEach((capture, i) => {
                const base = bindingName({ place: capture.place, path: [] });
                // The sole holder moves its captures out; a holder of a shared environment copies
                // them, so each call owns what it uses and the others still see theirs.
                const captured = cc`((${type(c.environment)} *)${'environment'})->capture${i}`;
                if (source?.captures[i]?.lens) {
                    // A closure holding a lens cannot be shared, so it is always moved out.
                    hold(capture.place, declare(capture.layout, captured, body), capture.layout);
                    return;
                }
                const name = declare(
                    capture.layout,
                    erasedEnvironment(c.captures)
                        ? zero(capture.layout)
                        : reaches(layouts, capture.layout)
                          ? cc`(${use('unique_context')}(${'environment'}) ? ${captured} : ${duplicate(low, captured, capture.layout)})`
                          : captured,
                    body,
                    base ? locals.reference(versionName(base)) : fresh(),
                );
                places.set(
                    capture.place,
                    storage.own({ expression: name, layout: capture.layout }),
                );
            });
            if (c.captures.length && !erasedEnvironment(c.captures))
                body.push(cc`${use('release_context')}(environment);`);
            const result = block(c.body, body);
            const forwardedResult = lenses.get(c.body.result)?.forwarded;
            // Nothing is left to restore: the struct already restores itself.
            const returnsForwarded = forwardedResult && forwardsQuietly(forwardedResult.rest);
            if (c.body.diverges) {
                // Every path has returned already, which the compiler cannot always see.
                body.push('abort();');
            } else if (returnsForwarded) {
                body.push(locals.returnValue(returning(own, forwardedResult!.expression)));
            } else if (lenses.has(c.body.result)) {
                const out = closureLens(lenses.get(c.body.result)!, c.body.layout, body, true);
                body.push(cc`return ${returning(own, out)};`);
            } else {
                flushParameters(body);
                body.push(locals.returnValue(returning(own, result)));
            }
            const placed = locals.place(body);
            code.activeLocals = undefined;
            const lowered = {
                name: codes.get(c.id)!,
                signature: signature(low, c),
                body: loopSelfTailCalls(
                    {
                        name: codes.get(c.id)!,
                        parameters: c.parameters.map((p, i) => ({
                            name: names.bodies.get(c.id)!.parameterNames[i]!,
                            type: type(p.layout),
                        })),
                        // Spelled here, since asking `zero` for it would keep the type.
                        unit: `(${names.spelling(unit.id)}){0}`,
                    },
                    mentionDeclared(suppressUnused(locals, placed, parameterNames)),
                ),
            };
            const kept = constants.get(c.id);
            if (!kept) return [lowered];
            // The function that was lowered is the builder. The name that readers call is a
            // function that gives the value the loader kept.
            const reader = cc`return ${shareValue(low, kept.pool, c.body.layout)};`;
            use(kept.pool);
            use(kept.build);
            return [
                {
                    name: kept.build,
                    signature: String(lowered.signature).replace(
                        `${kept.reader}(void *environment`,
                        `${kept.build}(void *environment`,
                    ),
                    body: lowered.body,
                },
                { ...lowered, body: ['(void)environment;', reader] },
            ];
        }),
    );
    // Helpers generated while emitting the entry adapter (result printing and drops) follow.
    const { helpers } = registry;
    const emittedHelpers = helpers.length;
    functions.push(
        ...helpers,
        ...addRuntime(low, strings, {
            boundary: options.boundary,
            constants: constants.size > 0,
        }),
    );
    let header: string[] | undefined;
    if (marshal) {
        for (const entry of marshal.boundary.exports) addBoundaryExport(low, marshal, entry);
        functions.push(...helpers.slice(emittedHelpers), ...marshal.functions);
    } else if (options.exports) {
        const library = libraryExports(low, options.exports, constants);
        header = library.header;
        functions.push(...helpers.slice(emittedHelpers), ...library.functions);
    } else {
        functions.push(...testProgram(low, options.dispatch));
        functions.push(...helpers.slice(emittedHelpers));
    }
    functions.push(...constantLoader(low, constants));
    return { ...registry.finish(functions), ...(header && { header }) };
}
