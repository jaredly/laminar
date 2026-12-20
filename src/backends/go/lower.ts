import { runtimeDefinition } from '@/src/runtime-services.ts';
import { verifyIR } from '@/src/verification.ts';
import { isLocal, mapScope } from '@/src/backend/imperative/statements.ts';
import { layoutReportingDescriptor, reportingName } from '@/src/reporting.ts';
import { definitionOrigin } from '@/src/typed-ir/typed-ir.ts';
import { goScalars } from './types.ts';
import { isWordStorage } from '@/src/scalars.ts';
import type { SemanticFlow } from '@/src/frontend/elaborated.ts';
import { Declaration, References, typeDependencies } from '@/src/backend/reachable.ts';
import { unionTagNames } from '@/src/backend/type-names.ts';
import type {
    ConcreteProgram,
    ConcreteBlock,
    ConcreteLayout,
} from '@/src/concrete-ir/concrete-ir.ts';
import { boxedUnion } from '@/src/backend/storage.ts';
import { expression as code, type Cell, type Expression, type Data, type View } from './storage.ts';
import { type SlotRef, positions } from '@/src/typed-ir/typed-ir.ts';
import { verifyConcreteProgram } from '@/src/concrete-ir/verify-concrete.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import { identifier, type Statement, type GoFile, type GoFunction } from './syntax.ts';
import { goPart, goPartUses, goStringRuntime } from './strings.ts';
import { requireImport, usesHost } from '@/src/runtime-imports.ts';
import { GoNames, functionNames } from './names.ts';
import { localNames, takesName } from '@/src/backend/local-names.ts';
import { GoLocals } from './locals.ts';
import { derefText, memberText, same, isExpr, type Expr } from '@/src/backend/imperative/code.ts';
import { goTypes } from './types.ts';
import { loopSelfTailCalls } from './tail-calls.ts';
import { importNode, reachableGo } from './reachable.ts';
import type { GoBoundaryOptions } from '@/src/backend/boundary-plan.ts';
import {
    lowerWritebacks,
    type PendingJoin,
    type Writeback,
    type WriteDestination,
} from './writeback.ts';

import type { LowerContext } from './lower/context.ts';
import { unionFamily } from './lower/unions.ts';
import { conversionFamily } from './lower/conversions.ts';
import { vectorFamily } from './lower/vectors.ts';
import { equalityFamily } from './lower/equality.ts';
import { storageFamily } from './lower/storage.ts';
import {
    endpoint as sharedEndpoint,
    sumParts as sharedSumParts,
} from '@/src/backend/lens-storage.ts';
import {
    noFinish,
    type Completion,
    type FunctionContext,
    type Handler,
    type Lens,
    type Lowered,
} from './lower/function.ts';
import { projectionFamily } from './lower/projections.ts';
import { constructFamily } from './lower/constructs.ts';
import { closureFamily } from './lower/closures.ts';
import { callFamily } from './lower/calls.ts';
import { matchFamily } from './lower/matches.ts';
import { ownershipFamily } from './lower/ownership.ts';
import { nativeFamily } from './lower/natives.ts';
import { wrapperFamily } from './lower/wrappers.ts';
import { printFamily } from './lower/print.ts';

const unsupported = (message: string): never => {
    throw new BackendDiagnostic('unsupported-go', message);
};

/** Lower ConcreteProgram to Go syntax tree. */
export function lowerGo(
    program: ConcreteProgram,
    options: {
        dispatch?: boolean;
        /** Stage-2 synchronous host boundary: conversions, host calls and entry run functions. */
        boundary?: GoBoundaryOptions;
    } = {},
): GoFile {
    // Keep references attached to emitted expressions as they are assembled.
    // Local-bearing templates/joins use these helpers; external formatters must
    // supply their input references with format/derive; field names are literals.
    let activeLocals: GoLocals | undefined;
    // Package text (declarations, signatures, generated names, diagnostics) is
    // never optimized; it needs no expression structure.
    const goText = (strings: TemplateStringsArray, ...parts: unknown[]): string =>
        strings.reduce((s, piece, i) => s + (i ? String(parts[i - 1]) : '') + piece, '');
    const go = (strings: TemplateStringsArray, ...parts: unknown[]): Expr =>
        activeLocals ? activeLocals.template(strings, ...parts) : goText(strings, ...parts);
    const joinCode = (parts: readonly unknown[], separator = ','): Expr =>
        activeLocals ? activeLocals.join(parts, separator) : parts.join(separator);
    const stringPart = (kind: string, value: Expr) => {
        goPartUses(kind).forEach(use);
        const text = goPart(kind, String(value));
        return activeLocals ? activeLocals.format((v) => goPart(kind, v), value) : text;
    };
    const field = (name: string) =>
        activeLocals ? activeLocals.literal(identifier(name)) : identifier(name);
    /** A constructor's tag, as text of a string. A nested wrapper's has dots, as in `G.R`. */
    const tagText = (name: string): Expr => {
        const text = reportingName(name);
        return activeLocals ? activeLocals.literal(text) : text;
    };
    /** `base.name` and `*operand`, parenthesizing only where binding requires it. */
    const dot = (base: Expr, name: string): Expr =>
        activeLocals
            ? activeLocals.access(base, '.', field(name))
            : memberText(base, '.', identifier(name));
    const star = (operand: Expr): Expr =>
        activeLocals ? activeLocals.deref(operand) : derefText(operand);
    if (verifyIR) verifyConcreteProgram(program);
    // Every import reaching Go must be registered, implemented and available on the target.
    const imports = program.semantic.program.imports
        .map((i) => runtimeDefinition(program.semantic.program, i.definition))
        .filter((d) => d.startsWith('native/'));
    program.semantic.program.imports.forEach((entry) => {
        const definition = runtimeDefinition(program.semantic.program, entry.definition);
        if (definition.startsWith('native/'))
            requireImport(
                definition,
                'go',
                program.target,
                definitionOrigin(program.semantic.program, entry.definition),
            );
    });
    const hostImports = new Set<string>();

    const layouts = new Map(program.layouts.map((l) => [l.id, l]));
    const codes = functionNames(program);
    const { names, abis: abiNames, allocator: packageNames } = goTypes(program, codes.values());
    const tags = unionTagNames(program, names, packageNames);
    const tagValue = (id: string, n: number) => use(tags.get(id)![n]!);

    // Which package symbols each generated declaration mentions, as lowering mentions them
    // (see References): `within` attributes a body's mentions to it, `use` records one.
    const refs = new References();
    const use = <T extends string>(name: T): T => refs.use(name);
    /** A mention of an imported package, by import path. */
    const pkg = (path: string): void => {
        use(importNode(path));
    };
    /** Add a generated function. What its text mentions belongs to it, not to whoever asked for it. */
    const addHelper = (name: string, make: () => GoFunction, into: GoFunction[] = helpers) =>
        refs.within(name, () => {
            into.push(make());
        });
    const type = (id: string): string => {
        const union = boxedUnion(id);
        return union === undefined ? use(names.get(id)!) : `*${type(variant(union, 0).layout)}`;
    };
    /** The package-level ABI type name, mentioned. */
    const abiName = (id: string): string => use(abiNames.get(id)!);
    /** A generated function's name, mentioned. */
    const codeName = (id: string): string => use(codes.get(id)!);
    const codeById = new Map(program.code.map((c) => [c.id, c]));
    const usesEnvironment = (id: string) => !!codeById.get(id)!.captures.length;
    const callCode = (id: string, environment: () => Expr, args: Expr[]) =>
        go`${codeName(id)}(${joinCode([...(usesEnvironment(id) ? [environment()] : []), ...args], ', ')})`;
    const wrapperUsesEnvironment = (id: string): boolean => {
        const w = program.wrappers.find((w) => w.id === id)!;
        return w.kind === 'invoke'
            ? usesEnvironment(w.code)
            : w.kind === 'adapt-lens-result'
              ? wrapperUsesEnvironment(w.source)
              : false;
    };
    const layout = (id: string): ConcreteLayout =>
        boxedUnion(id) !== undefined
            ? // A pointer, which nothing looks inside of: see `boxLayout`.
              { id, key: id, kind: 'bool', fields: [] }
            : layouts.get(id)!;
    /** The one case of a union with a single case, which a wrapper is. */
    const onlyCase = (id: string) =>
        layout(id).kind === 'union' && layout(id).fields.length === 1 ? variant(id, 0) : undefined;
    const sumParts = (id: string) => sharedSumParts(layout, id);
    const endpoint = (id: string, which: 'read' | 'replacement') =>
        sharedEndpoint(layout, program, unsupported, id, which);
    const unit = program.layouts.find((l) => l.kind === 'unit')!;
    /** The unit value as a deferred leaf: spelled (and its type mentioned) only if something reads it. */
    const unitLeaf = { expression: () => zero(unit.id), key: goText`${names.get(unit.id)}{}` };
    /** Element layout of a vector layout. */
    const element = (id: string): string => {
        const f = layout(id).fields[0];
        return f?.kind === 'pointer' && f.layout
            ? f.layout
            : unsupported('Malformed vector layout');
    };

    const zero = (id: string): Expr => {
        if (boxedUnion(id) !== undefined) return 'nil';
        const l = layout(id);
        if (l.kind === 'i64') return 'int64(0)';
        if (isWordStorage(l.kind)) return `${goScalars[l.kind]}(0)`;
        if (l.kind === 'char') return 'rune(0)';
        if (l.kind === 'f64') return '0.0';
        if (l.kind === 'bool') return 'false';
        if (l.kind === 'string') return '""';
        return go`${type(id)}{}`;
    };
    const declarations: Declaration[] = [];
    const helpers: GoFunction[] = [];
    const backingTypes = new Map<string, string>();
    let helperCounter = 0;
    let raisedCounter = 0;
    const ctx: LowerContext = {
        program,
        use,
        pkg,
        addHelper,
        go,
        goText,
        joinCode,
        field,
        tagText,
        dot,
        star,
        layout,
        variant: (id, n) => variant(id, n),
        tagOf: (id, name) => tagOf(id, name),
        payload: (expr, id, n) => payload(expr, id, n),
        tagValue,
        type,
        element,
        zero,
        copyValue: (expr, id) => copyValue(expr, id),
        vectorHelper: (kind, id, make) => vectorHelper(kind, id, make),
        hostImports,
        packageNames,
        unsupported,
        refs,
        declarations,
        codeById,
        callCode,
        layouts,
        boundary: options.boundary,
        returns: (abi) => returns(abi),
        get activeLocals() {
            return activeLocals;
        },
        onlyCase,
        sumParts: (id) => sumParts(id),
        sumValue: (expression, id) => sumValue(expression, id),
        charList: (result) => charList(result),
        declarePackage: (name, text, dependencies) => declarePackage(name, text, dependencies),
        equalValues: (left, right, id) => equalValues(left, right, id),
        vectorSlice: (id) => vectorSlice(id),
        swapElements: (id) => swapElements(id),
        writeBytes: (id) => writeBytes(id),
        vectorArray: (id) => vectorArray(id),
        stringPart,
        codes,
        helpers,
        returning: (abi, value) => returning(abi, value),
        unit,
        get storage() {
            return storage;
        },
        read: (data, id) => read(data, id),
        endpoint: (id, which) => endpoint(id, which),
        incoming: (expression, id) => incoming(expression, id),
        flush: (expression, id, data, body) => flush(expression, id, data, body),
        declareOnce: (name, text, uses) => declareOnce(name, text, uses),
        hostFunction: (name, make) => hostFunction(name, make),
        table: () => table(),
        simpleNative: (op, args, result, parameters) => simpleNative(op, args, result, parameters),
        unitLeaf,
        display: (id, expr, nested) => display(id, expr, nested),
        reachesHeap: (id) => reachesHeap(id),
        get callableEntries() {
            return callableEntries;
        },
        get nativeCodes() {
            return nativeCodes;
        },
        get resultAdapters() {
            return resultAdapters;
        },
        sumWriteBack: (expression, id, replacement, body) =>
            sumWriteBack(expression, id, replacement, body),
        backingTypes,
        nextHelper: () => helperCounter++,
        nextRaised: () => raisedCounter++,
        nativeParameters: (w) => nativeParameters(w),
        wrapperUsesEnvironment,
        vectorAt: (id) => vectorAt(id),
        vectorUnsliced: (id) => vectorUnsliced(id),
        converted: (error, from, to) => converted(error, from, to),
        print: (expr, id, body) => print(expr, id, body),
    };

    const { sumValue, sumWriteBack } = unionFamily(ctx);
    const { storage, read, incoming, flush } = storageFamily(ctx);

    const declarationTypes = typeDependencies(program, names, abiNames);
    const declarePackage = (
        name: string,
        text: string,
        dependencies: readonly string[] = declarationTypes.get(name) ?? [],
    ) => declarations.push(new Declaration(name, text, dependencies));

    // Layout type definitions. Their field types are already the declarations' dependencies.
    refs.ignoring(() => {
        for (const l of program.layouts) {
            if (l.kind === 'unit') {
                declarePackage(type(l.id), goText`type ${type(l.id)} struct{}`);
            } else if (l.kind === 'record') {
                const fields = l.fields.map((f) => {
                    if (f.kind === 'value') return go`\t${field(f.name)} ${type(f.layout)}`;
                    if (f.kind === 'pointer')
                        return go`\t${field(f.name)} ${f.layout ? '*' + type(f.layout) : 'any'}`;
                    if (f.kind === 'tag') return go`\t${field(f.name)} uint32`;
                    return go`\t${field(f.name)} ${abiNames.get(f.abi)}`;
                });
                declarePackage(
                    type(l.id),
                    goText`type ${type(l.id)} struct {\n${joinCode(fields, '\n')}\n}`,
                );
            } else if (l.kind === 'vector') {
                declarePackage(type(l.id), goText`type ${type(l.id)} []${type(element(l.id))}`);
            } else if (l.kind === 'union') {
                l.fields.forEach((_, n) =>
                    declarePackage(
                        tagValue(l.id, n),
                        goText`const ${tagValue(l.id, n)} uint32 = ${n}`,
                        [],
                    ),
                );
                // Tagged union; boxed variants share immutable payloads under Go's GC.
                const variants = l.fields.map((f, n) =>
                    f.kind === 'value'
                        ? go`\tv${n} ${type(f.layout)}`
                        : f.kind === 'pointer' && f.layout
                          ? go`\tv${n} *${type(f.layout)}`
                          : unsupported('Union variant requires data storage'),
                );
                declarePackage(
                    type(l.id),
                    goText`type ${type(l.id)} struct {\n\ttag uint32\n${joinCode(variants, '\n')}\n}`,
                );
            }
        }
    });

    /** What a function returns: with errors, its result, the error, and whether it threw. */
    const returns = (abi: { result: string; error?: string }): string =>
        abi.error ? goText`(${type(abi.result)}, ${type(abi.error)}, bool)` : type(abi.result);
    /** The values a function with this ABI returns when it does not throw. */
    const returning = (abi: { error?: string }, value: Expr): Expr =>
        abi.error ? go`${value}, ${zero(abi.error)}, false` : value;
    const abiOf = (id: string) => program.abis.find((a) => a.id === id)!;
    const { converted, charList } = conversionFamily(ctx);

    // ABI function types
    refs.ignoring(() => {
        for (const a of program.abis) {
            const args = joinCode(
                a.arguments.map((id, i) => go`arg${i} ${type(id)}`),
                ', ',
            );
            declarePackage(
                abiNames.get(a.id)!,
                goText`type ${abiNames.get(a.id)} func(environment any${String(args) ? goText`, ${args}` : ''}) ${returns(a)}`,
            );
        }
    });

    declarePackage(
        'laminarDiagnostic',
        'type laminarDiagnostic struct { code string; message string; file string; start int; end int }',
        [],
    );
    helpers.push({
        signature: 'func laminarFatal(diagnostic laminarDiagnostic)',
        uses: ['laminarDiagnostic', importNode('fmt'), importNode('os')],
        body: [
            'fmt.Fprintf(os.Stderr, "laminar trap [%s]: %s\\n", diagnostic.code, diagnostic.message)',
            {
                head: 'if diagnostic.file != ""',
                body: [
                    'fmt.Fprintf(os.Stderr, "%s:%d-%d\\n", diagnostic.file, diagnostic.start, diagnostic.end)',
                ],
            },
            'panic(diagnostic)',
        ],
    });
    hostImports.add('os');
    // Callable records retain their exact environment-first ABI. Ordinary
    // capture-free bodies need that convention only at first-class entry points.
    const callableEntries = new Map<string, string>();
    for (const w of program.wrappers) {
        if (w.kind !== 'invoke' || usesEnvironment(w.code)) continue;
        const name = packageNames.unique(`${codes.get(w.code)}_callable`);
        callableEntries.set(w.id, name);
        const abi = program.abis.find((a) => a.id === w.abi)!;
        addHelper(name, () => {
            const args = abi.arguments.map((id, n) => go`arg${n} ${type(id)}`);
            return {
                signature: goText`func ${name}(_ any${args.length ? goText`, ${joinCode(args, ', ')}` : ''}) ${returns(abi)}`,
                body: [
                    go`return ${callCode(
                        w.code,
                        () => 'nil',
                        abi.arguments.map((_, n) => go`arg${n}`),
                    )}`,
                ],
            };
        });
    }
    const variant = (id: string, n: number) => {
        const f = layout(id).fields[n]!;
        if (f.kind === 'code' || !f.layout)
            return unsupported('Union variant requires data storage');
        return { boxed: f.kind === 'pointer', layout: f.layout };
    };
    const tagOf = (id: string, name: string): number => {
        const n = layout(id).fields.findIndex((f) => f.name === name);
        return n < 0 ? unsupported(goText`Constructor ${name} is absent from its union layout`) : n;
    };
    // A boxed payload has exactly one owner: `dup` copies it (`copyValue`) and a move
    // leaves its source dead, so the owner may write it in place.
    const payload = (expr: Expr, id: string, n: number): Expr =>
        variant(id, n).boxed ? star(dot(expr, `v${n}`)) : dot(expr, `v${n}`);
    const {
        vectorHelper,
        vectorSlice,
        vectorUnsliced,
        swapElements,
        writeBytes,
        vectorArray,
        vectorAt,
    } = vectorFamily(ctx);
    const { reachesHeap, copyValue, display } = ownershipFamily(ctx);
    const { equalValues } = equalityFamily(ctx);
    const { nativeParameters, hostFunction, declareOnce, table, simpleNative } = nativeFamily(ctx);
    const { resultAdapters, emitGoRun, boundaryHelpers, nativeCodes } = wrapperFamily(ctx);
    const { print, descriptors } = printFamily(ctx);
    const functions: GoFunction[] = program.code.map((c) =>
        refs.within(codes.get(c.id)!, () => {
            const locals = new GoLocals(pkg);
            const checkedResults: { name: string; bind: (needed: boolean) => void }[] = [];
            activeLocals = locals;
            const { parameterNames, bindingName, versionName, hint } = localNames(
                program,
                c,
                new GoNames([
                    ...codes.values(),
                    ...callableEntries.values(),
                    ...names.values(),
                    ...abiNames.values(),
                    ...[...tags.values()].flat(),
                    'environment',
                    'replacement',
                    'focus',
                    'write',
                    'result',
                ]),
            );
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
            const source = program.semantic.program.units
                .find((u) => u.id === c.unit)
                ?.functions.find((f) => f.id === c.function);
            const ownsParameter = (n: number): boolean => {
                const argument = source?.type.args[n];
                return argument?.tag === 'flow' && !!argument.owned;
            };
            let counter = 0;
            const fresh = () => locals.reference(`v${counter++}`);

            const declare = (
                id: string,
                expression: Expr,
                body: Statement[],
                name = fresh(),
            ): string => {
                body.push(
                    locals.declaration(name, type(id), expression, {
                        zeroInitial: same(expression, zero(id)),
                    }),
                );
                return name;
            };

            const parameters: { expression: Expr; layout: string; view: View }[] = [];
            const physicalLenses: { expression: Expr; layout: string; data: Data }[] = [];
            const setup: Statement[] = [];
            /** Storage cells that are a focus view over its owner's own storage. */
            const inPlaceCells = new Set<Cell>();
            /** The live leaf an in-place field had before a move emptied it, by cell and path. */
            const homes = new Map<Cell, Map<string, Data>>();

            const flushParameters = (body: Statement[]) => {
                const requests = parameters.map((p) => ({ ...p, data: storage.get(p.view) }));
                const at: Statement[] = [];
                body.push(at);
                writebacks.push({
                    body: at,
                    fallback: () =>
                        requests.forEach((p) => flush(p.expression, p.layout, p.data, at)),
                    destinations: () => {
                        const writes: WriteDestination[] = [];
                        const value = (pointer: Expr, id: string, data: Data) => {
                            // A split wrapper goes back whole, into its box.
                            if (Array.isArray(data) && !onlyCase(id))
                                layout(id).fields.forEach((f, n) =>
                                    value(
                                        go`&(*${pointer}).${field(f.name)}`,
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
            /** Whether the callee in `value` takes argument `n` as an owned lens. */
            const movesArgument = (value: string, n: number): boolean => {
                const t = outputTypes.get(value);
                if (t?.tag !== 'plain' || t.value.tag !== 'fn') return false;
                const argument = t.value.args[n];
                return argument?.tag === 'flow' && !!argument.owned;
            };
            const index = (b: ConcreteBlock) =>
                b.instructions.forEach((i) => {
                    if ('out' in i && i.op !== 'trap') {
                        outputLayouts.set(i.out.id, i.out.layout);
                        outputTypes.set(i.out.id, i.out.type);
                    }
                    if (i.op === 'scope') index(i.body);
                    if (i.op === 'aslens') index(i.cleanup);
                    if (i.op === 'case' || i.op === 'case-focus')
                        i.cases.forEach((a) => index(a.body));
                    if (i.op === 'try') {
                        outputLayouts.set(i.caught.id, i.caught.layout);
                        index(i.body);
                        index(i.handler);
                    }
                });
            index(c.body);
            const lensSlots = new Map<string, SlotRef>();
            const own = abiOf(c.abi);

            const handlers: Handler[] = [];

            /** Lens-valued instructions whose result is the function's returned lens. */
            const returned = new Set<string>();
            const markReturned = (b: ConcreteBlock, id: string): void => {
                returned.add(id);
                const found = b.instructions.find((s) => 'out' in s && s.out.id === id);
                if (found?.op === 'scope') markReturned(found.body, found.body.result);
                else if (found?.op === 'case' || found?.op === 'case-focus')
                    found.cases.forEach((a) => markReturned(a.body, a.body.result));
            };
            markReturned(c.body, c.body.result);
            /** Cleanup of the blocks being lowered whose result is the function's returned lens. */
            const enclosingFinishes: Completion[] = [];
            /** Enclosing cleanup a forwarding join already ran inside each arm's restoration. */
            const consumed = new Set<Completion>();
            const count = (s: Statement[]): number =>
                s.reduce<number>((n, x) => n + (Array.isArray(x) ? count(x) : 1), 0);
            const fn: FunctionContext = {
                c,
                locals,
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
                movesArgument,
                lensSlots,
                own,
                handlers,
                returned,
                enclosingFinishes,
                consumed,
                count,
                enterFocus: (...args) => enterFocus(...args),
                defer: (...args) => defer(...args),
                phi: (...args) => phi(...args),
                snapshot: (...args) => snapshot(...args),
                copyRead: (...args) => copyRead(...args),
                copied: (...args) => copied(...args),
                nothing: (...args) => nothing(...args),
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
                irrefutable: (...args) => irrefutable(...args),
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
                forgetGone: (...args) => forgetGone(...args),
                block: (...args) => block(...args),
            };
            const {
                enterFocus,
                copied,
                nothing,
                fieldLayout,
                settle,
                open,
                openScattered,
                rememberHome,
                home,
                through,
                writeBack,
                bind,
            } = projectionFamily(ctx, fn);
            const { defer, phi, snapshot, copyRead, lowerConstruct } = constructFamily(ctx, fn);
            const { homogeneous, sameStorage, sumUnion, runtimeLens, closureLens, lowerClosure } =
                closureFamily(ctx, fn);
            const { adapt, forwardable, lowerCall } = callFamily(ctx, fn);
            const {
                matches,
                irrefutable,
                emitMatch,
                literal,
                leave,
                joinStorage,
                forgetGone,
                lowerBranch,
            } = matchFamily(ctx, fn);
            c.parameters.forEach((p, i) => {
                // An owned lens is not written back for the caller: it ends here, or moves on.
                if (p.lensPlace && ownsParameter(i)) return;
                if (p.lensPlace) {
                    const view = incoming(parameterNames[i]!, p.layout);
                    places.set(p.lensPlace, view);
                    parameters.push({ expression: parameterNames[i]!, layout: p.layout, view });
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
                const finish = (body: Statement[]) =>
                    b.cleanup.forEach((cl) => {
                        if (cl.kind === 'release') {
                            const lens = loans.get(cl.loan);
                            if (lens) lens.finish(body);
                        } else if (cl.kind === 'end') {
                            (held.get(cl.slot.place) ?? unsupported('Missing owned lens')).finish(
                                body,
                            );
                        } else if (cl.kind === 'drop-place') {
                            storage.put(ref(cl.slot), {
                                ...unitLeaf,
                                layout: unit.id,
                            });
                        }
                    });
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
                        const loan = program.semantic.program.units
                            .find((u) => u.id === c.unit)
                            ?.loans.find((l) => l.id === i.loan);
                        if (!loan) unsupported('Missing loan');
                        const lens = lenses.get(i.lens)!;
                        if (loan!.owners) places.set(loan!.place, lens.view);
                        loans.set(i.loan, lens);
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
                        // The lens leaves with its pending restoration; nothing runs here.
                        const [holder, key] =
                            'loan' in i.from ? [loans, i.from.loan] : [held, i.from.place];
                        lenses.set(i.out.id, holder.get(key) ?? unsupported('Missing owned lens'));
                        holder.delete(key);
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
                            return unsupported(
                                goText`Unknown operation ${(i as { op: string }).op}`,
                            );
                    }
                    if (!lowered) continue;
                    const { expr, constructed } = lowered;

                    values.set(
                        i.out.id,
                        layout(id).kind === 'unit'
                            ? zero(id)
                            : i.op === 'constant' ||
                                (i.op === 'make-callable' && !i.captures.length)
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
                    const lens = lenses.get(b.result)!;
                    // A forwarding join inside already ran this block's cleanup in its arms.
                    const cleanup = (body: Statement[]) => {
                        if (!consumed.has(finish)) finish(body);
                    };
                    lenses.set(b.result, {
                        view: lens.view,
                        finish: (body) => {
                            lens.finish(body);
                            cleanup(body);
                        },
                        ...(lens.forwarded
                            ? {
                                  forwarded: {
                                      expression: lens.forwarded.expression,
                                      rest: (body: Statement[]) => {
                                          lens.forwarded!.rest(body);
                                          cleanup(body);
                                      },
                                  },
                              }
                            : {}),
                    });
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
                if (p.lensPlace && ownsParameter(i))
                    hold(p.lensPlace, parameterNames[i]!, p.layout);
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
            const returnsForwarded =
                forwardedResult &&
                (() => {
                    // Nothing is left to restore: the lens already restores itself.
                    const saved = storage.snapshot();
                    const trial: Statement[] = [];
                    try {
                        forwardedResult.rest(trial);
                        parameters.forEach((p) =>
                            flush(p.expression, p.layout, storage.get(p.view), trial),
                        );
                    } catch (error) {
                        if (error instanceof BackendDiagnostic) return false;
                        throw error;
                    } finally {
                        storage.reset(saved);
                    }
                    return count(trial) === 0;
                })();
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
                read,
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
                    if (isLocal(s))
                        return s.value === undefined ? s : { ...s, value: expression(s.value) };
                    return mapScope(s, expression, refresh);
                });
            activeLocals = undefined;
            return loopSelfTailCalls({ signature: String(sig), body: refresh(placed) });
        }),
    );

    // Helper functions
    helpers.push({
        signature: 'func printNumber(x float64)',
        uses: [importNode('fmt'), importNode('math'), importNode('strconv')],
        body: [
            {
                head: 'if math.IsNaN(x)',
                body: ['fmt.Print("{\\"number\\":\\"NaN\\"}")'],
            },
            {
                head: 'else if math.IsInf(x, 1)',
                body: ['fmt.Print("{\\"number\\":\\"Infinity\\"}")'],
            },
            {
                head: 'else if math.IsInf(x, -1)',
                body: ['fmt.Print("{\\"number\\":\\"-Infinity\\"}")'],
            },
            {
                head: 'else if x == 0 && math.Signbit(x)',
                body: ['fmt.Print("{\\"number\\":\\"-0\\"}")'],
            },
            {
                head: 'else',
                body: ["fmt.Print(strconv.FormatFloat(x, 'g', -1, 64))"],
            },
        ],
    });

    functions.push({
        signature: 'func printInt(x int64)',
        uses: [importNode('fmt')],
        body: ['fmt.Print(x)'],
    });

    // Printing unit (including tuples made only of units) observes no result
    // storage. Execute the entry for its effects without introducing a local.
    const printedValue = (id: string): boolean => {
        const l = layout(id);
        if (layoutReportingDescriptor(l.key, descriptors)) return false;
        return l.kind === 'unit'
            ? false
            : l.kind === 'record'
              ? l.fields.some((f) => f.kind === 'value' && printedValue(f.layout))
              : true;
    };
    if (options.boundary) {
        for (const entry of options.boundary.exports) emitGoRun(entry);
        boundaryHelpers.push({
            signature: 'func lmBoundaryPanicInfo(value any) (string, string)',
            uses: ['lmBoundaryFailure', 'laminarDiagnostic'],
            body: [
                'switch v := value.(type) {',
                'case lmBoundaryFailure:',
                '\treturn v.code, v.message',
                'case laminarDiagnostic:',
                '\treturn "deferred-type-error", v.message',
                'default:',
                '\treturn "panic", "host or runtime panic"',
                '}',
            ],
        });
        functions.push(...helpers, ...boundaryHelpers);
        const boundaryFile = {
            packageName: options.boundary.packageName,
            imports: [
                ...new Set(['fmt', 'math', 'strconv', 'strings', 'unicode/utf8', ...hostImports]),
            ],
            declarations,
            functions,
        };
        const boundaryRoots = [
            ...options.boundary.exports.map((entry) => entry.runFunction),
            'lmBoundaryPanicInfo',
        ];
        const live = reachableGo(boundaryFile, refs, boundaryRoots);
        // Bind the executable graph once per instance. Forward function variables support
        // recursion and first-class functions naturally capture this instance; no goroutine
        // identifier or process-global current host is needed.
        const localFunctions = live.functions!.filter(
            (f) => !f.signature.startsWith('func lmBoundaryPanicInfo('),
        );
        const parts = localFunctions.map((f) => {
            const match = /^func ([A-Za-z_]\w*)([\s\S]*)$/.exec(f.signature)!;
            return { name: match[1]!, suffix: match[2]!, body: f.body };
        });
        const entryNames = new Set(options.boundary.exports.map((e) => e.runFunction));
        const entries = parts.filter((f) => entryNames.has(f.name));
        return {
            ...live,
            declarations: [
                ...live.declarations!,
                `type lmBoundaryProgram struct {\n${entries.map((f) => `\t${f.name} func${f.suffix}`).join('\n')}\n}`,
            ],
            functions: [
                ...live.functions!.filter((f) =>
                    f.signature.startsWith('func lmBoundaryPanicInfo('),
                ),
                {
                    signature: 'func lmBoundaryNewProgram(instance *Instance) *lmBoundaryProgram',
                    body: [
                        ...parts.map((f) => `var ${f.name} func${f.suffix}`),
                        ...parts.map((f) => ({
                            head: `${f.name} = func${f.suffix}`,
                            body: f.body,
                        })),
                        `return &lmBoundaryProgram{${entries.map((f) => `${f.name}:${f.name}`).join(', ')}}`,
                    ],
                },
            ],
        };
    }
    const mainBody: Statement[] = [];
    /** Run one entry and print what it returns. */
    const runEntry = (entry: string, v: Expr, body: Statement[]) => {
        pkg('fmt');
        const c = program.code.find((c) => c.id === entry)!;
        if (c.parameters.length) {
            unsupported('Function entry requires an explicit host adapter');
        }
        body.push(
            !printedValue(c.body.layout)
                ? callCode(entry, () => 'nil', [])
                : go`${v} := ${callCode(entry, () => 'nil', [])}`,
        );
        // With host output on stdout, a record separator (U+001E) introduces each result.
        if (usesHost(imports)) body.push('fmt.Print("\\x1e")');
        print(v, c.body.layout, body);
        body.push('fmt.Println()');
    };
    refs.within('main', () => {
        if (options.dispatch) {
            // Each entry is a function of its own, and the argument picks the one to run.
            hostImports.add('os');
            pkg('os');
            mainBody.push('switch os.Args[1] {');
            program.entries.forEach((entry, i) => {
                const name = packageNames.unique(`test_${i}`);
                const body: Statement[] = [];
                refs.within(name, () => runEntry(entry, go`result0`, body));
                functions.push({ signature: goText`func ${name}()`, body });
                mainBody.push(`case "${i}":`, `\t${use(name)}()`);
            });
            mainBody.push('default:', '\tos.Exit(2)', '}');
        } else
            for (const entry of program.entries)
                runEntry(entry, go`result${mainBody.length}`, mainBody);
    });

    // A Char is printed as the string it makes.
    if (program.layouts.some((l) => l.kind === 'string' || l.kind === 'char'))
        helpers.push(...goStringRuntime());
    functions.push(...helpers, { signature: 'func main()', body: mainBody });

    const file = {
        packageName: 'main',
        imports: [...new Set(['fmt', 'math', 'strconv', 'strings', ...hostImports])],
        declarations,
        functions,
    };
    return reachableGo(file, refs);
}
