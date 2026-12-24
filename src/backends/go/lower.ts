import { isExpr, same, type Expr } from '@/src/backend/imperative/code.ts';
import { isLocal, mapScope } from '@/src/backend/imperative/statements.ts';
import {
    blockCleanup,
    borrowLoan,
    finishedLens,
    giveLens,
    indexOutputs,
    markReturned,
    readingOf,
} from '@/src/backend/lowering-frame.ts';
import { takesName } from '@/src/backend/local-names.ts';
import type {
    ConcreteBlock,
    ConcreteCode,
    ConcreteProgram,
} from '@/src/concrete-ir/concrete-ir.ts';
import type { SemanticFlow } from '@/src/frontend/elaborated.ts';
import { positions, type SlotRef } from '@/src/typed-ir/typed-ir.ts';
import { boundaryProgram, startMarshalling } from './boundary-marshal.ts';
import { GoLocals } from './locals.ts';
import { callFamily } from './lower/calls.ts';
import { closureFamily } from './lower/closures.ts';
import { goText } from './lower/code.ts';
import { constantCodes, constantFunctions } from './lower/constants.ts';
import { constructFamily } from './lower/constructs.ts';
import { declareDiagnostics, declareTypes } from './lower/declarations.ts';
import { testProgram } from './lower/entries.ts';
import {
    noFinish,
    nothing,
    type Completion,
    type FunctionContext,
    type Handler,
    type Lens,
    type Lowered,
} from './lower/function.ts';
import { unsupported } from './lower/layouts.ts';
import { matchFamily } from './lower/matches.ts';
import { startModule, type GoLowering, type GoOptions } from './lower/module.ts';
import { projectionFamily } from './lower/projections.ts';
import { printInt, printNumber } from './lower/runtime.ts';
import { flush, incoming, newStorage, read } from './lower/storage.ts';
import { addCallables, addNativeWrappers, addResultAdapters } from './lower/wrappers.ts';
import { expression as code, type Cell, type Data, type Expression, type View } from './storage.ts';
import { goStringRuntime } from './strings.ts';
import type { GoFile, GoFunction, Statement } from './syntax.ts';
import { loopSelfTailCalls } from './tail-calls.ts';
import {
    lowerWritebacks,
    type PendingJoin,
    type Writeback,
    type WriteDestination,
} from './writeback.ts';

/** Lower ConcreteProgram to Go syntax tree. */
export function lowerGo(program: ConcreteProgram, options: GoOptions = {}): GoFile {
    const low = startModule(program);
    const { helpers } = low.registry;
    // The order of these steps is the order of what they declare.
    declareTypes(low);
    declareDiagnostics(low);
    addCallables(low);
    const marshal = options.boundary && startMarshalling(low, options.boundary);
    addNativeWrappers(low, marshal);
    addResultAdapters(low);
    const functions = [...lowerCodes(low), printInt];
    helpers.push(printNumber);
    if (marshal) return boundaryProgram(low, marshal, functions);
    const { main, tests } = testProgram(low, options.dispatch);
    // A Char is printed as the string it makes.
    if (program.layouts.some((l) => l.kind === 'string' || l.kind === 'char'))
        helpers.push(...goStringRuntime());
    return low.registry.finish({
        packageName: 'main',
        imports: ['fmt', 'math', 'strconv', 'strings'],
        functions: [...functions, ...tests, ...helpers, main],
    });
}

/** Lowers each concrete code to a function, and a constant's code to two. */
function lowerCodes(low: GoLowering): GoFunction[] {
    const { program } = low.layouts;
    const constants = constantCodes(program);
    return program.code.flatMap((c) =>
        low.names.refs.within(low.names.codes.get(c.id)!, () => {
            const lowered = lowerCode(low, c);
            return constants.has(c) ? constantFunctions(low, c, lowered) : [lowered];
        }),
    );
}

function lowerCode(low: GoLowering, c: ConcreteCode): GoFunction {
    const { abi, layout, onlyCase, program, usesEnvironment } = low.layouts;
    const { codes, returns, type, use } = low.names;
    const { dot, go, joinCode, member, returning, zero } = low.code;
    const { pkg } = low.registry;
    const locals = new GoLocals(pkg);
    const storage = newStorage(low);
    const checkedResults: { name: string; bind: (needed: boolean) => void }[] = [];
    low.code.activeLocals = locals;
    const { parameterNames, bindingName, versionName, hint } = low.names.bodies.get(c.id)!;
    parameterNames.forEach((name) => locals.reference(name));
    const values = new Map<string, Expression>();
    const pendingJoins = new WeakMap<object, PendingJoin>();
    const writebacks: Writeback[] = [];
    // Known tuple components remain logical data until a consumer needs
    // their representation. A projection need not build discarded siblings.
    const dataValues = new Map<string, Data>();
    const constants = new Set<string>(); // spellings of literal constants
    const lenses = new Map<string, Lens>();
    const places = new Map<string, View>();
    const loans = new Map<string, Lens>();
    /** Owned lenses this function was handed, by place, until it ends or moves them. */
    const held = new Map<string, Lens>();
    const sourceUnit = program.semantic.program.units.find((u) => u.id === c.unit)!;
    const source = sourceUnit.functions.find((f) => f.id === c.function);
    const reading = readingOf(sourceUnit, source);
    const ownsParameter = (n: number): boolean => {
        const argument = source?.type.args[n];
        return argument?.tag === 'flow' && argument.lensMode === 'own';
    };
    let counter = 0;
    const fresh = () => locals.reference(`v${counter++}`);

    const declare = (id: string, expression: Expr, body: Statement[], name = fresh()): string => {
        body.push(
            locals.declaration(name, type(id), expression, {
                zeroInitial: same(expression, zero(id)),
            }),
        );
        return name;
    };

    const parameters: FunctionContext['parameters'] = [];
    const physicalLenses: { expression: Expr; layout: string; data: Data }[] = [];
    const setup: Statement[] = [];
    /** Storage cells that are a focus view over its owner's own storage. */
    const inPlaceCells = new Set<Cell>();
    /** The live leaf an in-place field had before a move emptied it, by cell and path. */
    const homes = new Map<Cell, Map<string, Data>>();

    const flushParameters = (body: Statement[]) => {
        // A lens that is only read is left as it was: what it is of may be shared.
        const requests = parameters
            .filter((p) => !p.readOnly)
            .map((p) => ({ ...p, data: storage.get(p.view) }));
        const at: Statement[] = [];
        body.push(at);
        writebacks.push({
            body: at,
            fallback: () => requests.forEach((p) => flush(low, p.expression, p.layout, p.data, at)),
            destinations: () => {
                const writes: WriteDestination[] = [];
                const value = (pointer: Expr, id: string, data: Data) => {
                    // A split wrapper goes back whole, into its box.
                    if (Array.isArray(data) && !onlyCase(id))
                        layout(id).fields.forEach((f, n) =>
                            value(
                                go`&(*${pointer}).${member(f.name)}`,
                                (f as { layout: string }).layout,
                                data[n]!,
                            ),
                        );
                    else writes.push({ pointer, layout: id, data });
                };
                const lens = (expression: Expr, id: string, data: Data) => {
                    const l = layout(id);
                    const f =
                        l.fields.find((f) => f.name === 'replacement') ??
                        l.fields.find((f) => f.name === 'read');
                    if (f?.kind === 'pointer' && f.layout)
                        value(dot(expression, f.name), f.layout, data);
                    else
                        l.fields
                            .filter((f) => f.name.startsWith('item'))
                            .forEach((f, n) =>
                                lens(
                                    dot(expression, f.name),
                                    (f as { layout: string }).layout,
                                    storage.parts(data)[n]!,
                                ),
                            );
                };
                requests.forEach((p) => lens(p.expression, p.layout, p.data));
                return writes;
            },
        });
    };

    const ref = (s: SlotRef) =>
        storage.project(
            places.get(s.place) ?? unsupported('Unavailable Go place'),
            positions(s.path),
        );

    const outputLayouts = new Map<string, string>();
    const outputTypes = new Map<string, SemanticFlow>();
    indexOutputs(c.body, outputLayouts, outputTypes);
    const lensSlots = new Map<string, SlotRef>();
    const own = abi(c.abi);

    const handlers: Handler[] = [];

    /** Lens-valued instructions whose result is the function's returned lens. */
    const returned = new Set<string>();
    markReturned(returned, c.body, c.body.result);
    /** Cleanup of the blocks being lowered whose result is the function's returned lens. */
    const enclosingFinishes: Completion[] = [];
    /** Enclosing cleanup a forwarding join already ran inside each arm's restoration. */
    const consumed = new Set<Completion>();
    const fn: FunctionContext = {
        c,
        locals,
        storage,
        checkedResults,
        parameterNames,
        bindingName,
        versionName,
        hint,
        values,
        pendingJoins,
        writebacks,
        dataValues,
        constants,
        lenses,
        places,
        loans,
        held,
        source,
        ownsParameter,
        reading,
        fresh,
        declare,
        parameters,
        physicalLenses,
        setup,
        inPlaceCells,
        homes,
        flushParameters,
        ref,
        outputLayouts,
        outputTypes,
        lensSlots,
        own,
        handlers,
        returned,
        enclosingFinishes,
        consumed,
        enterFocus: (...args) => enterFocus(...args),
        defer: (...args) => defer(...args),
        phi: (...args) => phi(...args),
        snapshot: (...args) => snapshot(...args),
        copyRead: (...args) => copyRead(...args),
        copied: (...args) => copied(...args),
        fieldLayout: (...args) => fieldLayout(...args),
        settle: (...args) => settle(...args),
        open: (...args) => open(...args),
        openScattered: (...args) => openScattered(...args),
        rememberHome: (...args) => rememberHome(...args),
        home: (...args) => home(...args),
        through: (...args) => through(...args),
        writeBack: (...args) => writeBack(...args),
        bind: (...args) => bind(...args),
        matches: (...args) => matches(...args),
        emitMatch: (...args) => emitMatch(...args),
        homogeneous: (...args) => homogeneous(...args),
        sameStorage: (...args) => sameStorage(...args),
        adapt: (...args) => adapt(...args),
        sumUnion: (...args) => sumUnion(...args),
        runtimeLens: (...args) => runtimeLens(...args),
        literal: (...args) => literal(...args),
        closureLens: (...args) => closureLens(...args),
        forwardable: (...args) => forwardable(...args),
        leave: (...args) => leave(...args),
        joinStorage: (...args) => joinStorage(...args),
        block: (...args) => block(...args),
    };
    const {
        enterFocus,
        copied,
        fieldLayout,
        settle,
        open,
        openScattered,
        rememberHome,
        home,
        through,
        writeBack,
        bind,
    } = projectionFamily(low, fn);
    const { defer, phi, snapshot, copyRead, lowerConstruct } = constructFamily(low, fn);
    const { homogeneous, sameStorage, sumUnion, runtimeLens, closureLens, lowerClosure } =
        closureFamily(low, fn);
    const { adapt, forwardable, forwardsQuietly, lowerCall } = callFamily(low, fn);
    const { matches, emitMatch, literal, leave, joinStorage, lowerBranch } = matchFamily(low, fn);
    c.parameters.forEach((p, i) => {
        // An owned lens is not written back for the caller: it ends here, or moves on.
        if (p.lensPlace && ownsParameter(i)) return;
        if (p.lensPlace) {
            const view = incoming(low, storage, parameterNames[i]!, p.layout);
            places.set(p.lensPlace, view);
            parameters.push({
                expression: parameterNames[i]!,
                layout: p.layout,
                view,
                readOnly: reading.places.has(p.lensPlace),
            });
            physicalLenses.push({
                expression: parameterNames[i]!,
                layout: p.layout,
                data: storage.get(view),
            });
        } else {
            bind(p.pattern, { expression: parameterNames[i]!, layout: p.layout });
        }
    });

    const block = (b: ConcreteBlock, output: Statement[]): Expression => {
        const finish = blockCleanup(
            b,
            { loans, held },
            (slot) => storage.put(ref(slot), nothing(low)),
            unsupported,
        );
        const tracked = returned.has(b.result);
        if (tracked) enclosingFinishes.push(finish);
        for (const i of b.instructions) {
            const body: Statement[] = [];
            output.push(body);
            // Deferred restoration can lower the same IR block on several
            // edges. Capture operand expressions now, before later edges
            // install another physical version under the same IR value ID.
            const operandIds =
                i.op === 'bind' || i.op === 'swap' || i.op === 'case' || i.op === 'throw'
                    ? [i.value]
                    : i.op === 'aslens'
                      ? [i.initial]
                      : i.op === 'native'
                        ? i.args
                        : i.op === 'invoke'
                          ? [i.callee, ...i.args]
                          : i.op === 'make-callable'
                            ? i.captures.map((c) => c.value)
                            : i.op === 'string'
                              ? i.parts.map((p) => p.value)
                              : i.op === 'tuple' || i.op === 'construct'
                                ? i.items
                                : [];
            const operands = new Map(operandIds.map((id) => [id, values.get(id)!]));
            const value = (id: string) =>
                code(operands.get(id) ?? unsupported('Missing Go operand'));
            const operandData = new Map(
                operandIds.map((id) => [
                    id,
                    dataValues.get(id) ?? {
                        expression: operands.get(id)!,
                        layout: outputLayouts.get(id)!,
                        key: fresh(),
                    },
                ]),
            );
            const datum = (id: string): Data =>
                operandData.get(id) ?? unsupported('Missing Go data operand');
            if ('out' in i) dataValues.delete(i.out.id);

            if (i.op === 'bind') {
                bind(i.pattern, datum(i.value), body);
                continue;
            }
            if (i.op === 'borrow') {
                borrowLoan(
                    { loans, places },
                    program.semantic.program.units.find((u) => u.id === c.unit)?.loans ?? [],
                    i.loan,
                    lenses.get(i.lens)!,
                    unsupported,
                );
                continue;
            }
            if (i.op === 'trap') {
                const d = i.diagnostic;
                body.push(
                    go`${use('laminarFatal')}(${use('laminarDiagnostic')}{code: ${JSON.stringify(d.code)}, message: ${JSON.stringify(d.message)}, file: ${JSON.stringify(d.source?.file ?? '')}, start: ${d.source?.span.start ?? -1}, end: ${d.source?.span.end ?? -1}})`,
                );
                continue;
            }
            if (i.op === 'give') {
                giveLens({ lenses, loans, held }, i.out.id, i.from, unsupported);
                continue;
            }

            const id = i.out.layout;
            const hinted = hint(i, (id) => lensSlots.get(id));
            const name = hinted && takesName(i) ? versionName(hinted) : fresh();
            let lowered: Lowered | undefined;
            switch (i.op) {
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
                case 'aslens':
                    lowered = lowerConstruct(i, body, id, name, value, datum);
                    break;
                case 'make-callable':
                    lowered = lowerClosure(i, body, id, value);
                    break;
                case 'scope':
                case 'throw':
                case 'try':
                case 'case':
                case 'case-focus':
                    lowered = lowerBranch(i, body, id, value, datum);
                    break;
                case 'native':
                case 'invoke':
                    lowered = lowerCall(i, body, id, name, hinted, value, operands);
                    break;
                default:
                    return unsupported(goText`Unknown operation ${(i as { op: string }).op}`);
            }
            if (!lowered) continue;
            const { expr, constructed } = lowered;

            values.set(
                i.out.id,
                layout(id).kind === 'unit'
                    ? zero(id)
                    : i.op === 'constant' || (i.op === 'make-callable' && !i.captures.length)
                      ? expr
                      : defer(
                            id,
                            () => code(expr),
                            body,
                            name,
                            i.op === 'string' ||
                                i.op === 'tuple' ||
                                // Naming a wrapper's box does nothing, and reaching into
                                // it may leave the wrapper itself unread.
                                (i.op === 'construct' && !!onlyCase(id)),
                            !hinted,
                        ).expression,
            );
            if (constructed)
                dataValues.set(i.out.id, {
                    expression: values.get(i.out.id)!,
                    key: name,
                    layout: id,
                    constructed,
                });
        }

        const body = output;
        if (tracked) enclosingFinishes.pop();
        // Everything it held went out with the throw.
        if (b.diverges) return zero(b.layout);

        if (lenses.has(b.result)) {
            lenses.set(b.result, finishedLens(lenses.get(b.result)!, finish, consumed));
            return '';
        }

        finish(body);
        return values.get(b.result) ?? unsupported('Missing Go block result');
    };

    const body: Statement[] = [...setup];

    const hold = (place: string, name: string, layoutId: string) => {
        const lens = runtimeLens(name, layoutId, noFinish);
        held.set(place, lens);
        places.set(place, lens.view);
    };
    c.parameters.forEach((p, i) => {
        if (p.lensPlace && ownsParameter(i)) hold(p.lensPlace, parameterNames[i]!, p.layout);
    });
    c.captures.forEach((capture, n) => {
        if (source?.captures[n]?.lens) {
            const name = fresh();
            body.push(
                locals.declaration(
                    name,
                    type(capture.layout),
                    go`environment.(*${type(c.environment)}).capture${n}`,
                ),
            );
            hold(capture.place, name, capture.layout);
            return;
        }
        const base = bindingName({ place: capture.place, path: [] });
        places.set(
            capture.place,
            storage.own(
                defer(
                    capture.layout,
                    () => go`environment.(*${type(c.environment)}).capture${n}`,
                    body,
                    base ? versionName(base) : fresh(),
                ),
            ),
        );
    });
    const result = block(c.body, body);
    const forwardedResult = lenses.get(c.body.result)?.forwarded;
    // Nothing is left to restore: the lens already restores itself.
    const returnsForwarded = forwardedResult && forwardsQuietly(forwardedResult.rest);
    if (c.body.diverges) {
        // Every path has returned already, which Go cannot always see.
        body.push('panic("unreachable")');
    } else if (returnsForwarded) {
        body.push(locals.returnValue(returning(own, code(forwardedResult!.expression))));
    } else if (lenses.has(c.body.result)) {
        const out = closureLens(lenses.get(c.body.result)!, c.body.layout, body, true);
        body.push(locals.returnValue(returning(own, out)));
    } else {
        flushParameters(body);
        body.push(locals.returnValue(returning(own, code(result))));
    }

    const sig = go`func ${codes.get(c.id)}(${joinCode(
        [
            ...(usesEnvironment(c.id) ? ['environment any'] : []),
            ...c.parameters.map((p, i) => go`${parameterNames[i]} ${type(p.layout)}`),
        ],
        ', ',
    )}) ${returns(own)}`;
    lowerWritebacks(
        body,
        writebacks,
        pendingJoins,
        (data, id) => read(low, data, id),
        (pointers, values) =>
            go`${joinCode(
                pointers.map((p) => go`*${p}`),
                ', ',
            )} = ${joinCode(values, ', ')}`,
    );
    const placed = locals.place(body);
    // A pure consumer can disappear during local simplification after requesting
    // a checked result. Select its ABI component from surviving structured reads.
    const live = locals.reads(placed);
    checkedResults.forEach((result) => result.bind(live.has(result.name)));
    const refresh = (body: Statement[]): Statement[] =>
        body.map((s): Statement => {
            if (Array.isArray(s)) return refresh(s);
            const expression = (e: Expr) => locals.rewriteReferences(e, new Map());
            if (isExpr(s)) return expression(s);
            if (isLocal(s)) return s.value === undefined ? s : { ...s, value: expression(s.value) };
            return mapScope(s, expression, refresh);
        });
    low.code.activeLocals = undefined;
    return loopSelfTailCalls({ signature: String(sig), body: refresh(placed) });
}
