import { runtimeDefinition } from '@/src/runtime-services.ts';
import { verifyIR } from '@/src/verification.ts';
import { isLocal, mapScope } from '@/src/backend/imperative/statements.ts';
import { errorRowMapping, forwardedErrorCleanup } from '@/src/optimized-ir/errors.ts';
import { nativeCallOperation } from '@/src/backend/native-call.ts';
import { borrowedCompletionOrder } from '@/src/typed-ir/place-semantics.ts';
import { reportingDescriptors, layoutReportingDescriptor, reportingName } from '@/src/reporting.ts';
import { definitionOrigin } from '@/src/typed-ir/typed-ir.ts';
import {
    maxCollectionLength,
    maxCollectionBytes,
    arrayResourceMessage,
} from '@/src/resource-limits.ts';
import { isScalarStorage } from '@/src/scalars.ts';
import { goChar, goSyntax } from './syntax.ts';
import { goWordHelper } from './words.ts';
import { goScalars } from './types.ts';
import { wordConversions, wordOperations } from '@/src/backend/words.ts';
import { isIntegerStorage, isWordStorage, scalarTypes, type WordStorage } from '@/src/scalars.ts';
import { constructorArity } from '@/src/concrete-ir/layout-definitions.ts';
import type { SemanticFlow } from '@/src/frontend/elaborated.ts';
import { Declaration, References, typeDependencies } from '@/src/backend/reachable.ts';
import { unionTagNames } from '@/src/backend/type-names.ts';
import type {
    ConcreteProgram,
    ConcreteBlock,
    ConcreteLayout,
} from '@/src/concrete-ir/concrete-ir.ts';
import { boxLayout, boxedUnion, boxPart } from '@/src/backend/storage.ts';
import {
    Storage,
    expression as code,
    type Expression,
    type Data,
    type Leaf,
    type View,
} from './storage.ts';
import {
    decodeLiteral,
    isEncodedChar,
    isEncodedInt,
    isEncodedWord,
    type IRPattern,
    type SlotRef,
    type UnwindStep,
    positions,
} from '@/src/typed-ir/typed-ir.ts';
import { verifyConcreteProgram } from '@/src/concrete-ir/verify-concrete.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import {
    printGoStatements,
    identifier,
    type Statement,
    type GoFile,
    type GoFunction,
} from './syntax.ts';
import { goBytes, goPart, goPartUses, goStringRuntime } from './strings.ts';
import { infixImports, requireImport, usesHost } from '@/src/runtime-imports.ts';
import { GoNames, functionNames } from './names.ts';
import { localNames, takesName } from '@/src/backend/local-names.ts';
import { GoLocals } from './locals.ts';
import { derefText, memberText, same, isExpr, type Expr } from '@/src/backend/imperative/code.ts';
import { goTypes, fingerprint } from './types.ts';
import { loopSelfTailCalls } from './tail-calls.ts';
import { importNode, reachableGo } from './reachable.ts';
import type {
    GoBoundaryExportPlan,
    GoBoundaryOptions,
    WireValuePlan,
} from '@/src/backend/boundary-plan.ts';
import {
    goUnionNames,
    goUnionTypeName,
    LM_WIRE_MAX_DEPTH,
    mapConcreteCase,
    wireDeep,
} from '@/src/backend/boundary-wire.ts';
import {
    lowerWritebacks,
    type JoinGroup,
    type PendingJoin,
    type Writeback,
    type WriteDestination,
} from './writeback.ts';

type Completion = (body: Statement[]) => void;
/**
 * `forwarded`: the lens is an existing runtime lens whose restoration is entirely its own
 * callback or direct write. `rest` is what must still run after it (argument backing, block
 * cleanup); a function may return it as is when `rest` emits nothing.
 */
type Lens = {
    view: View;
    finish: Completion;
    forwarded?: { expression: Expr; rest: Completion };
};
const noFinish = (_body: Statement[]) => {};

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

    const storage = new Storage((s) => {
        const wrapped = onlyCase(s.layout);
        if (wrapped) return splitWrapper(s, wrapped);
        return layout(s.layout).fields.map((f, i) => {
            if (f.kind !== 'value' || !f.name.startsWith('item')) {
                return unsupported('Non-data projection');
            }
            return {
                expression: () => dot(code(s.expression), f.name),
                key: goText`${s.key ?? s.expression}.${f.name}`,
                layout: f.layout,
                ...(s.address
                    ? {
                          address: go`&(*${s.address}).${field(f.name)}`,
                          ...(s.heap ? { heap: true } : {}),
                      }
                    : {}),
            };
        });
    });
    /** What a wrapper holds, as storage, then the box it is in if it is boxed. */
    const splitWrapper = (s: Leaf, held: ReturnType<typeof variant>): Data[] => {
        if (s.scattered) {
            // Its parts are what the lens points at, read and written where they are.
            const { lens, layout: lensLayout } = s.scattered;
            const pointers = sumParts(lensLayout)!.pointers.sort((a, b) => a.index - b.index);
            const leaf = (q: (typeof pointers)[number]): Data => ({
                expression: () => star(dot(lens, q.name)),
                key: goText`${lens}.${q.name}`,
                layout: q.layout,
                address: dot(lens, q.name),
                heap: true,
            });
            if (pointers.length)
                return [pointers[0]!.name.includes('_') ? pointers.map(leaf) : leaf(pointers[0]!)];
        }
        const slot = () => dot(code(s.expression), 'v0');
        const key = goText`${s.key ?? s.expression}.v0`;
        if (held.boxed)
            return [
                {
                    expression: () => star(slot()),
                    key: goText`*${key}`,
                    layout: held.layout,
                    address: slot(),
                    heap: true,
                },
                { expression: slot, key, layout: boxLayout(s.layout) },
            ];
        return [
            {
                expression: slot,
                key,
                layout: held.layout,
                ...(s.address
                    ? {
                          address: go`&(*${s.address}).${field('v0')}`,
                          ...(s.heap ? { heap: true } : {}),
                      }
                    : {}),
            },
        ];
    };
    /** A split wrapper as a value again, in the box it came in if it has one. */
    const rewraps = new Map<string, string>();
    const rewrap = (data: Data[], id: string): Expr => {
        const held = onlyCase(id)!;
        const contents = read(data[0]!, held.layout);
        const box = boxPart(data);
        if (!box) return go`${type(id)}{tag: ${tagValue(id, 0)}, v0: ${contents}}`;
        // A helper, so that what is held is all read before any of it is overwritten.
        let name = rewraps.get(id);
        if (!name) {
            rewraps.set(id, (name = packageNames.unique(goText`rewrap_${type(id)}`)));
            const helper = name;
            addHelper(helper, () => ({
                signature: goText`func ${helper}(box ${type(boxLayout(id))}, value ${type(held.layout)}) ${type(id)}`,
                body: [
                    '*box = value',
                    goText`return ${type(id)}{tag: ${tagValue(id, 0)}, v0: box}`,
                ],
            }));
        }
        return go`${use(name)}(${code(box.expression)}, ${contents})`;
    };

    const read = (data: Data, id: string): Expr => {
        if (layout(id).kind === 'unit') return zero(id);
        if (!Array.isArray(data) && data.layout === id) return code(data.expression);
        if (Array.isArray(data) && onlyCase(id)) return rewrap(data, id);
        const parts = storage.parts(data);
        const fields = layout(id).fields;
        if (!fields.length || parts.length !== fields.length) {
            return unsupported('Mismatched storage read');
        }
        const items = parts.map((d, i) => read(d, (fields[i] as { layout: string }).layout));
        const value = go`${type(id)}{${joinCode(
            items.map((item, i) => go`${field(fields[i]!.name)}: ${item}`),
            ', ',
        )}}`;
        return activeLocals ? activeLocals.aggregate(value, items) : value;
    };

    /** A scattered constructor lens: a tag plus a pointer to each payload field. */
    const sumParts = (
        id: string,
    ):
        | {
              union: string;
              pointers: { name: string; variant: number; index: number; layout: string }[];
          }
        | undefined => {
        const l = layout(id);
        const tag = l.fields.find((f) => f.kind === 'tag');
        if (tag?.kind !== 'tag') return undefined;
        return {
            union: tag.layout,
            pointers: l.fields.flatMap((f) => {
                const m = /^v(\d+)(?:_(\d+))?$/.exec(f.name);
                return f.kind === 'pointer' && f.layout && m
                    ? [
                          {
                              name: f.name,
                              variant: Number(m[1]),
                              index: m[2] === undefined ? 0 : Number(m[2]),
                              layout: f.layout,
                          },
                      ]
                    : [];
            }),
        };
    };
    const endpoint = (id: string, which: 'read' | 'replacement'): string => {
        const scattered = sumParts(id);
        if (scattered) return scattered.union;
        const l = layout(id);
        const f = l.fields.find((f) => f.name === which) ?? l.fields.find((f) => f.name === 'read');
        if (f?.kind === 'pointer' && f.layout) return f.layout;
        const abi = l.fields.find((f) => f.name === 'restore');
        if (abi?.kind !== 'code') return unsupported('Missing restoration ABI');
        if (which === 'replacement')
            return program.abis.find((a) => a.id === abi.abi)!.arguments[0]!;
        const children = l.fields
            .filter((f) => f.name.startsWith('item'))
            .map((f) => endpoint((f as { layout: string }).layout, which));
        return (
            program.layouts.find(
                (l) =>
                    l.kind === 'record' &&
                    l.fields.length === children.length &&
                    l.fields.every((f, i) => f.kind === 'value' && f.layout === children[i]),
            )?.id ?? unsupported('Missing lens read aggregate')
        );
    };

    /** The union value a scattered lens currently denotes, read through its field pointers. */
    const sumValue = (expression: Expr, id: string): Expr => {
        const parts = sumParts(id)!;
        const arms = layout(parts.union).fields.map((_, k) => {
            const v = variant(parts.union, k);
            const pointers = parts.pointers
                .filter((p) => p.variant === k)
                .sort((a, b) => a.index - b.index);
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
                k,
                value: go`${type(parts.union)}{tag: ${tagValue(parts.union, k)}, v${k}: ${contents}}`,
            };
        });
        if (arms.length === 1) return arms[0]!.value;
        return go`func() ${type(parts.union)} {
\tswitch ${dot(expression, 'tag')} {
${joinCode(
    arms
        .slice(0, -1)
        .map((a) => go`\tcase ${tagValue(parts.union, a.k)}:\n\t\treturn ${a.value}\n`),
    '',
)}\t}
\treturn ${arms[arms.length - 1]!.value}
}()`;
    };
    /** Write a replacement union back through a scattered lens's field pointers. */
    const sumWriteBack = (expression: Expr, id: string, replacement: Expr, body: Statement[]) => {
        const parts = sumParts(id)!;
        body.push({
            kind: 'if',
            arms: [
                {
                    condition: go`${dot(replacement, 'tag')} != ${dot(expression, 'tag')}`,
                    body: ['panic("constructor lens tag mismatch")'],
                },
            ],
        });
        layout(parts.union).fields.forEach((_, k) => {
            const pointers = parts.pointers
                .filter((p) => p.variant === k)
                .sort((a, b) => a.index - b.index);
            if (!pointers.length) return;
            const payloadOf = payload(replacement, parts.union, k);
            body.push({
                kind: 'if',
                arms: [
                    {
                        condition: go`${dot(replacement, 'tag')} == ${tagValue(parts.union, k)}`,
                        body: pointers.map((p) =>
                            pointers[0]!.name.includes('_')
                                ? go`${star(dot(expression, p.name))} = ${dot(payloadOf, `item${p.index}`)}`
                                : go`${star(dot(expression, p.name))} = ${payloadOf}`,
                        ),
                    },
                ],
            });
        });
    };
    const incoming = (expression: Expr, id: string): View => {
        if (sumParts(id))
            return storage.own({
                // Built only if something reads the whole union: a match dispatches on the tag
                // and binds the field pointers instead.
                expression: () => sumValue(expression, id),
                key: goText`scattered ${expression}`,
                layout: sumParts(id)!.union,
                scattered: { lens: expression, layout: id },
            });
        const l = layout(id);
        const f = l.fields.find((f) => f.name === 'read');
        if (f?.kind === 'pointer' && f.layout)
            return storage.own({
                expression: star(dot(expression, 'read')),
                layout: f.layout,
                address: dot(expression, 'read'),
                heap: true,
            });
        return l.fields
            .filter((f) => f.name.startsWith('item'))
            .map((f) => incoming(dot(expression, f.name), (f as { layout: string }).layout));
    };

    const flush = (expression: Expr, id: string, data: Data, body: Statement[]) => {
        const l = layout(id);
        const f =
            l.fields.find((f) => f.name === 'replacement') ??
            l.fields.find((f) => f.name === 'read');
        if (f?.kind === 'pointer' && f.layout) {
            // An address denotes a live read of that exact storage, not a
            // snapshot. Restoring it to itself cannot change the owner.
            if (
                !Array.isArray(data) &&
                data.layout === f.layout &&
                same(data.address, dot(expression, f.name))
            )
                return;
            body.push(go`${star(dot(expression, f.name))} = ${read(data, f.layout)}`);
            return;
        }
        const parts = storage.parts(data);
        l.fields
            .filter((f) => f.name.startsWith('item'))
            .forEach((f, i) =>
                flush(dot(expression, f.name), (f as { layout: string }).layout, parts[i]!, body),
            );
    };

    const declarationTypes = typeDependencies(program, names, abiNames);
    const declarations: Declaration[] = [];
    const declarePackage = (
        name: string,
        text: string,
        dependencies: readonly string[] = declarationTypes.get(name) ?? [],
    ) => declarations.push(new Declaration(name, text, dependencies));
    const backingTypes = new Map<string, string>();
    let helperCounter = 0;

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
    const conversions = new Map<string, string>();
    /** An error as one of a larger union, whose cases are numbered differently. */
    const converted = (error: Expr, from: string, to: string): Expr => {
        if (from === to) return error;
        // A closed singleton has exactly one possible tag. Preserve its payload
        // ownership and evaluate it once; no routing function or test is needed.
        if (layout(from).fields.length === 1) {
            const mapping = errorRowMapping(
                layout(from).fields.map((f) => f.name),
                layout(to).fields.map((f) => f.name),
            );
            const at = mapping.cases[0]!.to;
            if (at < 0) return unsupported('An error its handler does not expect');
            return go`${type(to)}{tag: ${tagValue(to, at)}, v${at}: ${dot(error, 'v0')}}`;
        }
        const key = goText`${from}>${to}`;
        let name = conversions.get(key);
        if (!name) {
            conversions.set(
                key,
                (name = packageNames.unique(goText`convertError${conversions.size}`)),
            );
            const target = layout(to).fields;
            const mapping = errorRowMapping(
                layout(from).fields.map((f) => f.name),
                target.map((f) => f.name),
            );
            const helper = name;
            addHelper(helper, () => ({
                signature: goText`func ${helper}(from ${type(from)}) ${type(to)}`,
                body: [
                    ...layout(from).fields.map((f, n): Statement => {
                        const at = mapping.cases[n]!.to;
                        if (at < 0) return unsupported('An error its handler does not expect');
                        return {
                            head: goText`if from.tag == ${tagValue(from, n)}`,
                            body: [
                                goText`return ${type(to)}{tag: ${tagValue(to, at)}, v${at}: from.v${n}}`,
                            ],
                        };
                    }),
                    'panic("unmatched case")',
                ],
            }));
        }
        return go`${use(name)}(${error})`;
    };
    let raisedCounter = 0;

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

    const helpers: GoFunction[] = [];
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
    const nativeEntries = new Set([
        ...program.wrappers
            .filter((w) => w.kind === 'native' && program.abis.find((a) => a.id === w.abi)?.error)
            .map((w) => w.id),
        ...program.callables
            .filter((c) => c.descriptor.kind === 'native')
            .flatMap((c) => c.entries.map((e) => e.wrapper)),
        ...program.wrappers.flatMap((w) => ('source' in w ? [w.source] : [])),
    ]);
    // Stage-2 host-boundary support. The generated `bindings` package declares the wire
    // types, lifecycle and outcome protocol; `program.go` (this file) emits conversions,
    // host-call glue and the per-export run functions.
    const boundary = options.boundary;
    const boundaryHelpers: GoFunction[] = [];
    const boundaryHelperNames = new Map<string, string>();
    const boundaryHelperTaken = new Set<string>();
    let boundaryVariables = 0;
    const boundaryVar = (base: string) => `${base}${boundaryVariables++}`;
    const goWireType = (plan: WireValuePlan): string => {
        switch (plan.kind) {
            case 'unit':
                return 'struct{}';
            case 'bool':
                return 'bool';
            case 'u8':
                return 'uint8';
            case 'u32':
                return 'uint32';
            case 'int':
                return 'int64';
            case 'u64':
                return 'uint64';
            case 'float':
                return 'float64';
            case 'string':
                return 'string';
            case 'bytes':
                return '[]byte';
            case 'resource':
                return 'uint64';
            case 'record':
                return `Lm_${plan.fingerprint}`;
            case 'union':
                return goUnionTypeName(plan.fingerprint);
            case 'ref':
                return plan.target === 'union'
                    ? goUnionTypeName(plan.fingerprint)
                    : `Lm_${plan.fingerprint}`;
            case 'list':
                return `[]${goWireType(plan.element)}`;
        }
    };
    const goWireField = (plan: { hex: string }): string => `F_${plan.hex}`;
    const goZeroWire = (plan: WireValuePlan): string => {
        switch (plan.kind) {
            case 'unit':
                return 'struct{}{}';
            case 'bool':
                return 'false';
            case 'string':
                return '""';
            case 'bytes':
            case 'list':
                return 'nil';
            case 'record':
            case 'union':
                return `${goWireType(plan)}{}`;
            case 'ref':
                return 'nil';
            default:
                return '0';
        }
    };
    if (boundary)
        declarations.push(
            new Declaration(
                'lmBoundaryFailure',
                'type lmBoundaryFailure struct { code string; message string }',
            ),
        );
    // Platform unions 04: the deepest nesting of recursive values a conversion accepts (see
    // `LM_WIRE_MAX_DEPTH` in the generator). Only a recursive boundary has the constant.
    if (
        boundary?.aggregates.some(
            (entry) => (entry.kind === 'record' || entry.kind === 'union') && entry.recursive,
        )
    )
        declarations.push(
            new Declaration('lmWireMaxDepth', `const lmWireMaxDepth = ${LM_WIRE_MAX_DEPTH}`),
        );
    /** The depth argument of a helper call (nothing when the plan does not involve recursion). */
    const da = (plan: WireValuePlan, depth = 'depth'): string =>
        wireDeep(plan) ? `, ${depth}` : '';
    /** The aggregate a `ref` names; its body is declared in the aggregate table. */
    const refTarget = (plan: Extract<WireValuePlan, { kind: 'ref' }>) =>
        boundary?.aggregates.find(
            (entry) => entry.kind === plan.target && entry.fingerprint === plan.fingerprint,
        ) ?? unsupported(`A reference to ${plan.fingerprint} has no declaration`);
    /**
     * A recursive reference held in a record field, union payload item or constructor slot is a
     * `*T`: never nil for a present value. Input rejects nil and converts the pointee one level
     * deeper; output converts the target one level deeper into fresh storage and returns its
     * address, so no pointer of the host's is kept and none of the program's is handed out.
     */
    const refHelper = (
        plan: Extract<WireValuePlan, { kind: 'ref' }>,
        layoutId: string,
        direction: 'in' | 'out',
    ): string => {
        const key = `ref:${direction}:${plan.fingerprint}:${layoutId}`;
        const cached = boundaryHelperNames.get(key);
        if (cached) return use(cached);
        let name = `lmBoundaryWireRef${direction === 'in' ? 'In' : 'Out'}_${plan.fingerprint}`;
        while (boundaryHelperTaken.has(name)) name += 'X';
        boundaryHelperTaken.add(name);
        boundaryHelperNames.set(key, name);
        const helper = name;
        addHelper(
            helper,
            () => {
                const concrete = type(layoutId);
                const wire = goWireType(plan);
                const signature =
                    direction === 'in'
                        ? `func ${helper}(value *${wire}, depth int) (${concrete}, bool)`
                        : `func ${helper}(value ${concrete}, depth int) (*${wire}, bool)`;
                const child = wireHelper(refTarget(plan), layoutId, direction);
                return {
                    signature,
                    body:
                        direction === 'in'
                            ? [
                                  {
                                      head: 'if value == nil',
                                      body: [`return ${zero(layoutId)}, false`],
                                  },
                                  `return ${child}(*value, depth+1)`,
                              ]
                            : [
                                  'node, ok := ' + `${child}(value, depth+1)`,
                                  { head: 'if !ok', body: ['return nil, false'] },
                                  'return &node, true',
                              ],
                };
            },
            boundaryHelpers,
        );
        return use(helper);
    };
    const wireHelper = (plan: WireValuePlan, layoutId: string, direction: 'in' | 'out'): string => {
        // Platform unions 04, stage 8: a recursive reference is a pointer slot onto its target.
        if (plan.kind === 'ref') return refHelper(plan, layoutId, direction);
        const key = `${direction}:${plan.fingerprint}:${layoutId}`;
        const cached = boundaryHelperNames.get(key);
        if (cached) return use(cached);
        let name = `lmBoundaryWire${direction === 'in' ? 'In' : 'Out'}_${plan.fingerprint}`;
        while (boundaryHelperTaken.has(name)) name += 'X';
        boundaryHelperTaken.add(name);
        boundaryHelperNames.set(key, name);
        const helperName = name;
        // What the helper's text mentions belongs to the helper, not to whoever asked for it.
        addHelper(
            helperName,
            () => {
                const concrete = type(layoutId);
                const wire = goWireType(plan);
                // A plan that involves recursion also takes the depth reached so far (a `ref` hop is one
                // level deeper); every other helper keeps its signature.
                const deepPlan = wireDeep(plan);
                const dp = deepPlan ? ', depth int' : '';
                const signature =
                    direction === 'in'
                        ? `func ${name}(value ${wire}${dp}) (${concrete}, bool)`
                        : `func ${name}(value ${concrete}${dp}) (${wire}, bool)`;
                const body: Statement[] = [];
                // Every node of a type cycle is a level check: a value nested deeper than the cap (or a
                // host's cyclic pointer graph) is invalid instead of overflowing the stack.
                if ((plan.kind === 'record' || plan.kind === 'union') && plan.recursive)
                    body.push({
                        head: `if depth >= ${use('lmWireMaxDepth')}`,
                        body: [
                            `return ${direction === 'in' ? zero(layoutId) : goZeroWire(plan)}, false`,
                        ],
                    });
                const concreteLayout = layout(layoutId);
                // A resource is a one-case wrapper around its handle scalar; a borrowed `~Resource`
                // is the ordinary lens struct. Both project to the wire handle before the host call.
                if (plan.kind === 'resource') {
                    if (concreteLayout.kind === 'record') {
                        const read = concreteLayout.fields.find((field) => field.name === 'read');
                        const readLayout =
                            read && read.kind !== 'code' && read.kind !== 'tag'
                                ? read.layout
                                : undefined;
                        if (direction === 'in' || !readLayout)
                            unsupported('A resource borrow has no wire conversion');
                        else {
                            const child = wireHelper(plan, readLayout, 'out');
                            body.push(
                                { head: 'if value.read == nil', body: ['return 0, false'] },
                                `return ${child}(*value.read)`,
                            );
                        }
                    } else if (
                        concreteLayout.kind === 'union' &&
                        concreteLayout.fields.length === 1
                    ) {
                        const tag = tagValue(layoutId, 0);
                        if (direction === 'in')
                            body.push(`return ${concrete}{tag: ${tag}, v0: value}, true`);
                        else
                            body.push(
                                { head: `if value.tag != ${tag}`, body: ['return 0, false'] },
                                'return value.v0, true',
                            );
                    } else unsupported('A resource needs a one-case concrete layout');
                } else if (plan.kind === 'list') {
                    // A host slice and a concrete vector or boxed cons chain. Both directions copy, so
                    // no storage is shared with the host's slice, and neither recurses: chains are built
                    // from the back and walked forward in loops, so any length converts.
                    const failure = direction === 'in' ? zero(layoutId) : 'nil';
                    const out = boundaryVar('out');
                    const ok = boundaryVar('ok');
                    const index = boundaryVar('index');
                    const item = boundaryVar('item');
                    // A `ref` element is stored in place in the slice, not behind a pointer slot, so the
                    // list converts it with the target's own helper itself, one level deeper.
                    const elementPlan =
                        plan.element.kind === 'ref' ? refTarget(plan.element) : plan.element;
                    const elementDepth = plan.element.kind === 'ref' ? 'depth+1' : 'depth';
                    if (concreteLayout.kind === 'vector') {
                        const elementLayout = element(layoutId);
                        const helper = wireHelper(elementPlan, elementLayout, direction);
                        if (direction === 'in') {
                            body.push(
                                {
                                    head: 'if len(value) == 0',
                                    body: [`return ${concrete}{}, true`],
                                },
                                `${out} := make(${concrete}, len(value))`,
                                `var ${ok} bool`,
                                {
                                    head: `for ${index}, ${item} := range value`,
                                    body: [
                                        `${out}[${index}], ${ok} = ${helper}(${item}${da(elementPlan, elementDepth)})`,
                                        { head: `if !${ok}`, body: [`return ${failure}, false`] },
                                    ],
                                },
                                `return ${out}, true`,
                            );
                        } else {
                            body.push(
                                { head: 'if len(value) == 0', body: ['return nil, true'] },
                                `${out} := make(${wire}, len(value))`,
                                `var ${ok} bool`,
                                {
                                    head: `for ${index}, ${item} := range value`,
                                    body: [
                                        `${out}[${index}], ${ok} = ${helper}(${item}${da(elementPlan, elementDepth)})`,
                                        { head: `if !${ok}`, body: [`return ${failure}, false`] },
                                    ],
                                },
                                `return ${out}, true`,
                            );
                        }
                    } else {
                        const cons = mapConcreteCase((id) => layouts.get(id), layoutId, {
                            name: 'cons',
                            payload: [0, 1],
                        });
                        const nil = mapConcreteCase((id) => layouts.get(id), layoutId, {
                            name: 'nil',
                            payload: [],
                        });
                        if (
                            concreteLayout.kind !== 'union' ||
                            !cons ||
                            !nil ||
                            cons.storage !== 'boxed' ||
                            !cons.payloadLayout ||
                            !cons.items[0]
                        )
                            return unsupported(
                                'A wire list needs a vector or a boxed cons list layout',
                            );
                        const headLayout = cons.items[0];
                        const consTag = tagValue(layoutId, cons.index);
                        const nilTag = tagValue(layoutId, nil.index);
                        const consMember = `v${cons.index}`;
                        const helper = wireHelper(elementPlan, headLayout, direction);
                        if (direction === 'in') {
                            const cell = boundaryVar('cell');
                            const head = boundaryVar('head');
                            body.push(
                                `${out} := ${concrete}{tag: ${nilTag}}`,
                                `var ${ok} bool`,
                                `var ${head} ${type(headLayout)}`,
                                {
                                    head: `for ${index} := len(value) - 1; ${index} >= 0; ${index}--`,
                                    body: [
                                        `${head}, ${ok} = ${helper}(value[${index}]${da(elementPlan, elementDepth)})`,
                                        { head: `if !${ok}`, body: [`return ${failure}, false`] },
                                        `${cell} := new(${type(cons.payloadLayout)})`,
                                        `*${cell} = ${type(
                                            cons.payloadLayout,
                                        )}{item0: ${head}, item1: ${out}}`,
                                        `${out} = ${concrete}{tag: ${consTag}, ${consMember}: ${cell}}`,
                                    ],
                                },
                                `return ${out}, true`,
                            );
                        } else {
                            const cursor = boundaryVar('cursor');
                            const count = boundaryVar('count');
                            const cell = boundaryVar('cell');
                            body.push(
                                `${count} := 0`,
                                `${cursor} := value`,
                                {
                                    head: `for ${cursor}.tag == ${consTag}`,
                                    body: [
                                        {
                                            head: `if ${cursor}.${consMember} == nil`,
                                            body: [`return ${failure}, false`],
                                        },
                                        `${count}++`,
                                        `${cursor} = ${cursor}.${consMember}.item1`,
                                    ],
                                },
                                {
                                    head: `if ${cursor}.tag != ${nilTag}`,
                                    body: [`return ${failure}, false`],
                                },
                                { head: `if ${count} == 0`, body: ['return nil, true'] },
                                `${out} := make(${wire}, ${count})`,
                                `var ${ok} bool`,
                                `${cursor} = value`,
                                {
                                    head: `for ${index} := 0; ${index} < ${count}; ${index}++`,
                                    body: [
                                        `${cell} := ${cursor}.${consMember}`,
                                        `${out}[${index}], ${ok} = ${helper}(${cell}.item0${da(elementPlan, elementDepth)})`,
                                        { head: `if !${ok}`, body: [`return ${failure}, false`] },
                                        `${cursor} = ${cell}.item1`,
                                    ],
                                },
                                `return ${out}, true`,
                            );
                        }
                    }
                } else if (plan.kind === 'union') {
                    // A structural union. Public cases (one-based, canonical order) and the compiler's
                    // concrete cases are matched by NAME only. Only the active case's payload is
                    // validated and copied: inactive wire fields are ignored on input and left zero on
                    // output, and an unknown or zero `Case` fails the conversion (an invalid-value fatal).
                    if (concreteLayout.kind !== 'union')
                        return unsupported('A wire union needs a concrete union layout');
                    const names = goUnionNames(plan);
                    const fail = `return ${direction === 'in' ? zero(layoutId) : goZeroWire(plan)}, false`;
                    plan.cases.forEach((entry, caseIndex) => {
                        const wireCase = names.cases[caseIndex]!;
                        const mapped =
                            mapConcreteCase((id) => layouts.get(id), layoutId, entry) ??
                            unsupported(`Union case ${entry.name} has no concrete storage`);
                        const concreteTag = tagValue(layoutId, mapped.index);
                        const member = `v${mapped.index}`;
                        const itemLayout = (item: number) =>
                            mapped.items[item] ??
                            unsupported(`Union case ${entry.name} lost a payload layout`);
                        const arm: Statement[] = [];
                        if (direction === 'in') {
                            const construct = (contents?: string) =>
                                `return ${concrete}{tag: ${concreteTag}${contents ? `, ${member}: ${contents}` : ''}}, true`;
                            if (mapped.storage === 'none') {
                                // A nullary case may still be boxed in the concrete layout; give it a
                                // fresh empty cell so a later read never meets a nil pointer.
                                const cell =
                                    mapped.field.kind === 'pointer' && mapped.field.layout
                                        ? `&${type(mapped.field.layout)}{}`
                                        : undefined;
                                arm.push(construct(cell));
                            } else {
                                const values = entry.payload.map((payload, item) => {
                                    const value = boundaryVar('item');
                                    const ok = boundaryVar('ok');
                                    const helper = wireHelper(payload, itemLayout(item), 'in');
                                    arm.push(
                                        `${value}, ${ok} := ${helper}(value.${wireCase.fields[item]}${da(payload)})`,
                                        {
                                            head: `if !${ok}`,
                                            body: [fail],
                                        },
                                    );
                                    return value;
                                });
                                let contents: string;
                                if (entry.payload.length === 1) contents = values[0]!;
                                else {
                                    const tuple = boundaryVar('tuple');
                                    const tupleType = type(
                                        mapped.payloadLayout ??
                                            unsupported(
                                                `Union case ${entry.name} lost its payload tuple`,
                                            ),
                                    );
                                    arm.push(
                                        `${tuple} := ${tupleType}{${values
                                            .map((value, item) => `item${item}: ${value}`)
                                            .join(', ')}}`,
                                    );
                                    contents = tuple;
                                }
                                if (mapped.storage === 'boxed') {
                                    const box = boundaryVar('box');
                                    arm.push(
                                        `${box} := new(${type(mapped.payloadLayout!)})`,
                                        `*${box} = ${contents}`,
                                    );
                                    contents = box;
                                }
                                arm.push(construct(contents));
                            }
                            body.push({ head: `if value.Case == ${wireCase.tag}`, body: arm });
                        } else {
                            const out = boundaryVar('out');
                            const ok = boundaryVar('ok');
                            arm.push(`var ${out} ${wire}`);
                            if (mapped.storage !== 'none') {
                                arm.push(`var ${ok} bool`);
                                if (mapped.storage === 'boxed')
                                    arm.push({ head: `if value.${member} == nil`, body: [fail] });
                                entry.payload.forEach((payload, item) => {
                                    const helper = wireHelper(payload, itemLayout(item), 'out');
                                    const source =
                                        entry.payload.length === 1
                                            ? mapped.storage === 'boxed'
                                                ? `*value.${member}`
                                                : `value.${member}`
                                            : mapped.storage === 'boxed'
                                              ? `value.${member}.item${item}`
                                              : `value.${member}.item${item}`;
                                    arm.push(
                                        `${out}.${wireCase.fields[item]}, ${ok} = ${helper}(${source}${da(payload)})`,
                                        { head: `if !${ok}`, body: [fail] },
                                    );
                                });
                            }
                            arm.push(`${out}.Case = ${wireCase.tag}`, `return ${out}, true`);
                            body.push({ head: `if value.tag == ${concreteTag}`, body: arm });
                        }
                    });
                    // A zero, out-of-range or unknown tag: nothing was read from any payload.
                    body.push(fail);
                } else if (
                    plan.kind === 'record' &&
                    concreteLayout.kind === 'union' &&
                    concreteLayout.fields.length === 1 &&
                    concreteLayout.fields[0]!.kind !== 'code' &&
                    concreteLayout.fields[0]!.kind !== 'tag' &&
                    concreteLayout.fields[0]!.layout
                ) {
                    const variant = concreteLayout.fields[0]!;
                    const boxed = variant.kind === 'pointer';
                    const payload = variant.layout!;
                    const payloadType = type(payload);
                    const tag = tagValue(layoutId, 0);
                    const child = wireHelper(plan, payload, direction);
                    if (direction === 'in') {
                        const value0 = boundaryVar('payload');
                        const ok = boundaryVar('ok');
                        body.push(`${value0}, ${ok} := ${child}(value${da(plan)})`);
                        body.push(`if !${ok} { return ${zero(layoutId)}, false }`);
                        if (boxed) {
                            body.push(
                                `${value0}Box := new(${payloadType})`,
                                `*${value0}Box = ${value0}`,
                                `return ${type(layoutId)}{tag: ${tag}, v0: ${value0}Box}, true`,
                            );
                        } else {
                            body.push(`return ${type(layoutId)}{tag: ${tag}, v0: ${value0}}, true`);
                        }
                    } else {
                        const value0 = boundaryVar('payload');
                        body.push(`if value.tag != ${tag} { return ${goZeroWire(plan)}, false }`);
                        if (boxed) {
                            body.push(
                                `if value.v0 == nil { return ${goZeroWire(plan)}, false }`,
                                `${value0} := *value.v0`,
                            );
                        } else {
                            body.push(`${value0} := value.v0`);
                        }
                        body.push(`return ${child}(${value0}${da(plan)})`);
                    }
                } else if (plan.kind === 'record') {
                    const record = layout(layoutId);
                    if (record.kind === 'unit' || plan.fields.length === 0) {
                        // An empty record erases to the unit layout; the wire side is an empty struct.
                        body.push(
                            direction === 'in'
                                ? `return ${zero(layoutId)}, true`
                                : 'return struct{}{}, true',
                        );
                    } else {
                        if (record.kind !== 'record')
                            unsupported('Wire record conversion needs a concrete record layout');
                        if (direction === 'in') {
                            const out = boundaryVar('out');
                            const ok = boundaryVar('ok');
                            body.push(`var ${out} ${concrete}`, `var ${ok} bool`);
                            for (const field of plan.fields) {
                                const child = record.fields[field.concreteIndex];
                                if (!child || child.kind !== 'value')
                                    return unsupported(
                                        'Wire record field has no concrete value storage',
                                    );
                                const helper = wireHelper(field.plan, child.layout, 'in');
                                body.push(
                                    `${out}.item${field.concreteIndex}, ${ok} = ${helper}(value.${goWireField(field)}${da(field.plan)})`,
                                    { head: `if !${ok}`, body: [`return ${out}, false`] },
                                );
                            }
                            body.push(`return ${out}, true`);
                        } else {
                            const out = boundaryVar('out');
                            const ok = boundaryVar('ok');
                            body.push(`var ${out} ${wire}`, `var ${ok} bool`);
                            for (const field of plan.fields) {
                                const child = record.fields[field.concreteIndex];
                                if (!child || child.kind !== 'value')
                                    return unsupported(
                                        'Wire record field has no concrete value storage',
                                    );
                                const helper = wireHelper(field.plan, child.layout, 'out');
                                body.push(
                                    `${out}.${goWireField(field)}, ${ok} = ${helper}(value.item${field.concreteIndex}${da(field.plan)})`,
                                    { head: `if !${ok}`, body: [`return ${out}, false`] },
                                );
                            }
                            body.push(`return ${out}, true`);
                        }
                    }
                } else if (plan.kind === 'unit') {
                    body.push(
                        direction === 'in'
                            ? `return ${zero(layoutId)}, true`
                            : 'return struct{}{}, true',
                    );
                } else if (plan.kind === 'string') {
                    pkg('unicode/utf8');
                    body.push(
                        {
                            head: 'if !utf8.ValidString(value)',
                            body: [`return ${zero(layoutId)}, false`],
                        },
                        'return value, true',
                    );
                } else if (plan.kind === 'bytes') {
                    if (direction === 'in') {
                        const out = boundaryVar('out');
                        body.push(
                            { head: 'if value == nil', body: [`return ${zero(layoutId)}, true`] },
                            `${out} := make(${concrete}, len(value))`,
                            `copy(${out}, value)`,
                            `return ${out}, true`,
                        );
                    } else body.push('return append([]byte(nil), value...), true');
                } else {
                    // Scalars and Bool use identical Go spellings on both sides.
                    body.push('return value, true');
                }
                return { signature, body };
            },
            boundaryHelpers,
        );
        return use(helperName);
    };
    /** The concrete union variant index and payload layout of one checked-error case. */
    const goErrorPayload = (errorLayout: string, caseName: string) => {
        const union = layout(errorLayout);
        const index = union.fields.findIndex((field) => field.name === caseName);
        if (index < 0) return undefined;
        const variant = union.fields[index]!;
        if (variant.kind !== 'value' && variant.kind !== 'pointer') return undefined;
        if (!variant.layout) return undefined;
        return {
            index,
            layout: variant.layout,
            tag: tagValue(errorLayout, index),
            boxed: variant.kind === 'pointer',
        };
    };
    const emitGoHostWrapper = (
        w: Extract<ConcreteProgram['wrappers'][number], { kind: 'host' }>,
    ) => {
        if (!boundary) return;
        const plan =
            boundary.hosts.find((entry) => entry.definition === w.definition) ??
            unsupported(`Missing host plan for ${w.definition}`);
        const abi = program.abis.find((entry) => entry.id === w.abi)!;
        const name = goText`native${nativeCodes.size}`;
        nativeCodes.set(w.id, name);
        refs.within(name, () => {
            use('lmBoundaryFailure');
            const parameters = abi.arguments.map((id, i) => goText`arg${i} ${type(id)}`).join(', ');
            const signature = goText`func ${name}(_ any${parameters ? goText`, ${parameters}` : ''}) ${returns(abi)}`;
            const body: Statement[] = [
                '// Host dispatch captures the instance in the program closure.',
                {
                    head: 'if instance == nil',
                    body: [
                        'panic(lmBoundaryFailure{code: "host-fault", message: "no current instance"})',
                    ],
                },
            ];
            const wireArgs: string[] = [];
            plan.signature.parameters.forEach((parameter, index) => {
                if (parameter.kind === 'unit') return;
                const helper = wireHelper(parameter, abi.arguments[index]!, 'out');
                const value = boundaryVar('wire');
                const ok = boundaryVar('ok');
                body.push(`${value}, ${ok} := ${helper}(arg${index}${da(parameter, '0')})`, {
                    head: `if !${ok}`,
                    body: [
                        'panic(lmBoundaryFailure{code: "invalid-value", message: "invalid operation argument"})',
                    ],
                });
                wireArgs.push(value);
            });
            const outcome = boundaryVar('outcome');
            body.push(
                `${outcome} := instance.host.${plan.symbol}(${wireArgs.join(', ')})`,
                `switch ${outcome}.Status {`,
                'case StatusOk:',
                ...(() => {
                    const helper = wireHelper(plan.signature.result, abi.result, 'in');
                    const value = boundaryVar('value');
                    const ok = boundaryVar('ok');
                    return [
                        `\t${value}, ${ok} := ${helper}(${outcome}.Value${da(plan.signature.result, '0')})`,
                        `\tif !${ok} { panic(lmBoundaryFailure{code: "invalid-value", message: "invalid host result"}) }`,
                        abi.error
                            ? `\treturn ${value}, ${zero(abi.error)}, false`
                            : `\treturn ${value}`,
                    ];
                })(),
            );
            if (abi.error) {
                body.push('case StatusDeclaredError:');
                const errorType = type(abi.error);
                const err = boundaryVar('err');
                const ok = boundaryVar('ok');
                const lines: string[] = [`var ${err} ${errorType}`];
                // Payloadless error rows need only the discriminator, not a conversion guard.
                if (plan.signature.errors.cases.some((entry) => entry.payload.length > 0))
                    lines.push(`var ${ok} bool`);
                lines.push(`switch ${outcome}.Error.Case {`);
                plan.signature.errors.cases.forEach((entry) => {
                    const concrete = goErrorPayload(abi.error!, entry.name);
                    if (!concrete) return;
                    lines.push(`case ${entry.discriminator}:`);
                    lines.push(`\t${err}.tag = ${concrete.tag}`);
                    const box = concrete.boxed ? boundaryVar('errorBox') : undefined;
                    if (box) lines.push(`\t${box} := new(${type(concrete.layout)})`);
                    entry.payload.forEach((payload, item) => {
                        const payloadLayout =
                            entry.payload.length === 1
                                ? concrete.layout
                                : (() => {
                                      const field = layout(concrete.layout).fields[item];
                                      return field && field.kind === 'value'
                                          ? field.layout
                                          : undefined;
                                  })();
                        if (!payloadLayout) return;
                        const helper = wireHelper(payload, payloadLayout, 'in');
                        const target = box
                            ? entry.payload.length === 1
                                ? `*${box}`
                                : `${box}.item${item}`
                            : entry.payload.length === 1
                              ? `${err}.v${concrete.index}`
                              : `${err}.v${concrete.index}.item${item}`;
                        lines.push(
                            `\t${target}, ${ok} = ${helper}(${outcome}.Error.${wireErrorField(entry.discriminator, item)}${da(payload, '0')})`,
                            `\tif !${ok} { panic(lmBoundaryFailure{code: "invalid-value", message: "invalid declared error"}) }`,
                        );
                    });
                    if (box) lines.push(`\t${err}.v${concrete.index} = ${box}`);
                    lines.push(`\treturn ${zero(abi.result)}, ${err}, true`);
                });
                lines.push('default:');
                lines.push(
                    '\tpanic(lmBoundaryFailure{code: "invalid-value", message: "invalid declared error tag"})',
                );
                lines.push('}');
                body.push('\t' + lines.join('\n\t'));
            }
            body.push(
                'default:',
                `\tif ${outcome}.Status == StatusFatal {`,
                `\t\tif ${outcome}.Failure != nil {`,
                `\t\t\tpanic(lmBoundaryFailure{code: ${outcome}.Failure.Code, message: ${outcome}.Failure.Message})`,
                '\t\t}',
                '\t\tpanic(lmBoundaryFailure{code: "host-fault", message: "host operation failed"})',
                '\t}',
                '\tpanic(lmBoundaryFailure{code: "invalid-value", message: "invalid host outcome status"})',
                '}',
            );
            boundaryHelpers.push({ signature, body });
        });
    };
    const emitGoRun = (entry: GoBoundaryExportPlan) => {
        if (!boundary) return;
        const codeId = program.entries[entry.entry];
        if (!codeId) unsupported('Missing exported entry code');
        const abi = program.abis.find((candidate) => candidate.id === codeById.get(codeId)!.abi)!;
        const alias = entry.outcomeAlias;
        refs.within(entry.runFunction, () => {
            const argsParameter = entry.argsType ? `args ${entry.argsType}` : '';
            const signature = `func ${entry.runFunction}(${argsParameter}) ${alias}`;
            const body: Statement[] = [];
            const callArgs: string[] = [];
            entry.signature.parameters.forEach((parameter, index) => {
                const helper = wireHelper(parameter, abi.arguments[index]!, 'in');
                const value = boundaryVar('argument');
                const ok = boundaryVar('ok');
                const source = entry.argsType ? `args.A${index}` : undefined;
                if (!source) unsupported('Parameter without an argument struct');
                body.push(`${value}, ${ok} := ${helper}(${source}${da(parameter, '0')})`, {
                    head: `if !${ok}`,
                    body: [
                        `return ${alias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "invalid entry argument"}}`,
                    ],
                });
                callArgs.push(value);
            });
            const call = String(callCode(codeId, () => 'nil', callArgs));
            const resultHelper = wireHelper(entry.signature.result, abi.result, 'out');
            if (abi.error) {
                const result = boundaryVar('result');
                const err = boundaryVar('error');
                const failed = boundaryVar('failed');
                body.push(`${result}, ${err}, ${failed} := ${call}`);
                const errorType = `LmE_${entry.signature.errors.fingerprint}`;
                const wireErr = boundaryVar('wireError');
                const ok = boundaryVar('ok');
                body.push(
                    `if ${failed} {`,
                    `\tvar ${wireErr} ${errorType}`,
                    ...(entry.signature.errors.cases.some((casePlan) => casePlan.payload.length > 0)
                        ? [`\tvar ${ok} bool`]
                        : []),
                    `\tswitch ${err}.tag {`,
                );
                entry.signature.errors.cases.forEach((casePlan) => {
                    const concrete = goErrorPayload(abi.error!, casePlan.name);
                    if (!concrete) return;
                    body.push(`\tcase ${concrete.tag}:`);
                    body.push(`\t\t${wireErr}.Case = ${casePlan.discriminator}`);
                    if (concrete.boxed)
                        body.push(
                            `\t\tif ${err}.v${concrete.index} == nil { return ${alias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "null declared error payload"}} }`,
                        );
                    casePlan.payload.forEach((payload, item) => {
                        const payloadLayout =
                            casePlan.payload.length === 1
                                ? concrete.layout
                                : (() => {
                                      const field = layout(concrete.layout).fields[item];
                                      return field && field.kind === 'value'
                                          ? field.layout
                                          : undefined;
                                  })();
                        if (!payloadLayout) return;
                        const helper = wireHelper(payload, payloadLayout, 'out');
                        const field = `${wireErr}.${wireErrorField(casePlan.discriminator, item)}`;
                        const source = concrete.boxed
                            ? casePlan.payload.length === 1
                                ? `*${err}.v${concrete.index}`
                                : `${err}.v${concrete.index}.item${item}`
                            : casePlan.payload.length === 1
                              ? `${err}.v${concrete.index}`
                              : `${err}.v${concrete.index}.item${item}`;
                        body.push(
                            `\t\t${field}, ${ok} = ${helper}(${source}${da(payload, '0')})`,
                            `\t\tif !${ok} { return ${alias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "invalid declared error"}} }`,
                        );
                    });
                    body.push(
                        `\t\treturn ${alias}{Status: StatusDeclaredError, Error: ${wireErr}}`,
                    );
                });
                body.push(
                    `\tdefault:`,
                    `\t\treturn ${alias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "invalid declared error tag"}}`,
                    `\t}`,
                    `}`,
                );
                const value = boundaryVar('value');
                const ok2 = boundaryVar('ok');
                body.push(
                    `${value}, ${ok2} := ${resultHelper}(${result}${da(entry.signature.result, '0')})`,
                    {
                        head: `if !${ok2}`,
                        body: [
                            `return ${alias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "invalid entry result"}}`,
                        ],
                    },
                    `return ${alias}{Status: StatusOk, Value: ${value}}`,
                );
            } else {
                const result = boundaryVar('result');
                body.push(`${result} := ${call}`);
                const value = boundaryVar('value');
                const ok = boundaryVar('ok');
                body.push(
                    `${value}, ${ok} := ${resultHelper}(${result}${da(entry.signature.result, '0')})`,
                    {
                        head: `if !${ok}`,
                        body: [
                            `return ${alias}{Status: StatusFatal, Failure: &Fatal{Code: "invalid-value", Message: "invalid entry result"}}`,
                        ],
                    },
                    `return ${alias}{Status: StatusOk, Value: ${value}}`,
                );
            }
            boundaryHelpers.push({ signature, body });
        });
    };
    const wireErrorField = (discriminator: number, item: number): string =>
        `C${discriminator}V${item}`;
    const nativeCodes = new Map<string, string>();
    /** `charList` splits a string at code point boundaries into a list, built last first. */
    const charLists = new Map<string, string>();
    const charList = (result: string): string => {
        const existing = charLists.get(result);
        if (existing) return use(existing);
        const name = packageNames.unique(`char_list_${type(result)}`);
        charLists.set(result, name);
        const nil = tagOf(result, 'nil'),
            cons = tagOf(result, 'cons'),
            cell = variant(result, cons);
        if (!cell.boxed) return unsupported('List cells must be boxed');
        addHelper(name, () => ({
            signature: goText`func ${name}(value string) ${type(result)}`,
            body: [
                // The conversion reads each byte that begins no character as U+FFFD.
                'points := []rune(value)',
                go`out := ${type(result)}{tag: ${tagValue(result, nil)}}`,
                {
                    head: 'for n := len(points) - 1; n >= 0; n--',
                    body: [
                        go`cell := new(${type(cell.layout)})`,
                        go`*cell = ${type(cell.layout)}{item0: points[n], item1: out}`,
                        go`out = ${type(result)}{tag: ${tagValue(result, cons)}, v${cons}: cell}`,
                    ],
                },
                'return out',
            ],
        }));
        return use(name);
    };

    /** Vector operations are Go functions generated once per vector layout on first use. */
    const vectorHelpers = new Map<string, string>();
    const vectorHelper = (kind: string, id: string, make: (name: string) => GoFunction): string => {
        const key = `${kind}:${id}`;
        const existing = vectorHelpers.get(key);
        if (existing) return use(existing);
        const name = packageNames.unique(`vector_${kind}_${type(id)}`);
        vectorHelpers.set(key, name);
        addHelper(name, () => make(name));
        return use(name);
    };
    /** `slice(start, end)`: part of a vector, capped so that growing it moves it. */
    const vectorSlice = (id: string): string =>
        vectorHelper('slice', id, (name) => ({
            signature: goText`func ${name}(value ${type(id)}, start int64, end int64) ${type(id)}`,
            body: [
                {
                    head: 'if start < 0 || end < start || end > int64(len(value))',
                    body: ['panic("slice bounds out of range")'],
                },
                'return value[start:end:end]',
            ],
        }));
    /** Traps unless a slice focus ends holding the view it began with. */
    const vectorUnsliced = (id: string): string =>
        vectorHelper('unsliced', id, (name) => ({
            signature: goText`func ${name}(view ${type(id)}, original ${type(id)})`,
            body: [
                {
                    head: 'if len(view) != len(original) || cap(view) != len(view) || (len(view) > 0 && &view[0] != &original[0])',
                    body: ['panic("a slice view was replaced or resized")'],
                },
            ],
        }));
    /** `swapElements(i, j, ~v)`: moves two elements, writing through the shared array. */
    const swapElements = (id: string): string =>
        vectorHelper('swap', id, (name) => ({
            signature: goText`func ${name}(value ${type(id)}, i int64, j int64)`,
            body: ['value[i], value[j] = value[j], value[i]'],
        }));
    /** `writeBytes(path, ~bytes)` only reads the vector. */
    const writeBytes = (id: string): string => {
        hostImports.add('os');
        return vectorHelper('write_bytes', id, (name) => ({
            signature: goText`func ${name}(path string, value ${type(id)})`,
            uses: [importNode('os')],
            body: [
                {
                    head: 'if err := os.WriteFile(path, value, 0o644); err != nil',
                    body: ['panic(err)'],
                },
            ],
        }));
    };
    /**
     * Whether values of a layout can reach heap data that is written in place: a
     * vector buffer or a boxed union payload. Every live value owns its allocations.
     */
    const heapReach = new Map<string, boolean>();
    const reachesHeap = (id: string): boolean => {
        const known = heapReach.get(id);
        if (known !== undefined) return known;
        heapReach.set(id, false);
        const l = layout(id);
        const result =
            l.kind === 'vector' ||
            (l.kind === 'union' && l.fields.some((f) => f.kind === 'pointer')) ||
            l.fields.some((f) => f.kind !== 'code' && !!f.layout && reachesHeap(f.layout));
        heapReach.set(id, result);
        return result;
    };
    /**
     * Copy for affine `dup`. Vector buffers and boxed payloads are written in place by
     * their owner, so every allocation reached is copied.
     */
    const copyValue = (expr: Expr, id: string): Expr => {
        if (!reachesHeap(id)) return expr;
        const l = layout(id);
        if (l.kind === 'vector')
            return go`${vectorHelper('dup', id, (name) => ({
                signature: goText`func ${name}(value ${type(id)}) ${type(id)}`,
                body: [
                    go`out := make(${type(id)}, len(value))`,
                    {
                        head: 'for i := range value',
                        body: [go`out[i] = ${copyValue('value[i]', element(id))}`],
                    },
                    'return out',
                ],
            }))}(${expr})`;
        if (l.kind === 'union')
            return go`${vectorHelper('dup', id, (name) => ({
                signature: goText`func ${name}(value ${type(id)}) ${type(id)}`,
                body: [
                    ...l.fields.flatMap((_, n): Statement[] => {
                        const v = variant(id, n);
                        if (!v.boxed && !reachesHeap(v.layout)) return [];
                        return [
                            {
                                head: go`if value.tag == ${tagValue(id, n)}`,
                                body: v.boxed
                                    ? [
                                          go`box := new(${type(v.layout)})`,
                                          go`*box = ${copyValue(go`(*value.v${n})`, v.layout)}`,
                                          go`value.v${n} = box`,
                                      ]
                                    : [go`value.v${n} = ${copyValue(go`value.v${n}`, v.layout)}`],
                            },
                        ];
                    }),
                    'return value',
                ],
            }))}(${expr})`;
        if (l.kind === 'record')
            return go`${type(id)}{${joinCode(
                l.fields.map((f) =>
                    f.kind === 'value'
                        ? go`${field(f.name)}: ${copyValue(dot(expr, f.name), f.layout)}`
                        : go`${field(f.name)}: ${dot(expr, f.name)}`,
                ),
                ', ',
            )}}`;
        return expr;
    };
    const display = (id: string, expr: Expr, nested = false): Expr => {
        const l = layout(id);
        if (nested && l.kind === 'string') return go`${use('quoteDisplay')}(${expr})`;
        if (l.kind !== 'record' && l.kind !== 'unit') return stringPart(l.kind, expr);
        const helper = vectorHelper('display', id, (name) => {
            const parts: Expr[] = [goBytes('(')];
            l.fields.forEach((f, i) => {
                if (f.kind !== 'value') return unsupported('Invalid tuple display layout');
                if (i) parts.push(goBytes(', '));
                parts.push(display(f.layout, dot('v', f.name), true));
            });
            parts.push(goBytes(')'));
            return {
                signature: goText`func ${name}(v ${type(id)}) string`,
                body: [go`return ${joinCode(parts, ' + ')}`],
            };
        });
        return go`${helper}(${expr})`;
    };
    /** The ABI argument layouts of a wrapper's native call. */
    const nativeParameters = (w: { abi: string }): readonly string[] =>
        program.abis.find((a) => a.id === w.abi)!.arguments;
    /** Structural equality of two values of one layout, as a Go boolean. */
    const equalValues = (left: Expr, right: Expr, id: string): Expr => {
        const l = layout(id);
        if (isScalarStorage(l.kind) || l.kind === 'unit') return go`(${left} == ${right})`;
        const helper = (body: (name: string) => Statement[]) =>
            go`${vectorHelper('equal', id, (name) => ({
                signature: goText`func ${name}(left ${type(id)}, right ${type(id)}) bool`,
                body: body(name),
            }))}(${left}, ${right})`;
        if (l.kind === 'union')
            return helper(() => [
                { head: 'if left.tag != right.tag', body: ['return false'] },
                ...l.fields.map((_, n): Statement => ({
                    head: go`if left.tag == ${tagValue(id, n)}`,
                    body: [
                        go`return ${equalValues(payload('left', id, n), payload('right', id, n), variant(id, n).layout)}`,
                    ],
                })),
                'return true',
            ]);
        if (l.kind === 'vector')
            return helper(() => [
                { head: 'if len(left) != len(right)', body: ['return false'] },
                {
                    head: 'for i := range left',
                    body: [
                        {
                            head: go`if !${equalValues('left[i]', 'right[i]', element(id))}`,
                            body: ['return false'],
                        },
                    ],
                },
                'return true',
            ]);
        if (l.fields.some((f) => f.kind !== 'value'))
            return unsupported('Equality of a value holding code');
        return helper(() => [
            go`return ${joinCode(
                l.fields.length
                    ? l.fields.map((f) =>
                          equalValues(
                              dot('left', f.name),
                              dot('right', f.name),
                              (f as { layout: string }).layout,
                          ),
                      )
                    : ['true'],
                ' && ',
            )}`,
        ]);
    };
    const vectorArray = (id: string): string =>
        vectorHelper('array', id, (name) => ({
            signature: goText`func ${name}(length int64, init ${type(element(id))}) ${type(id)}`,
            uses: [importNode('math')],
            body: [
                {
                    head: 'if length < 0 || length > math.MaxInt32',
                    body: ['panic("array length must be a non-negative integer")'],
                },
                go`out := make(${type(id)}, int(length))`,
                {
                    head: 'for i := range out',
                    body: [
                        {
                            head: 'if i+1 == len(out)',
                            body: ['out[i] = init'],
                        },
                        { head: 'else', body: [go`out[i] = ${copyValue('init', element(id))}`] },
                    ],
                },
                'return out',
            ],
        }));
    /** Address of element `index`, trapping unless it is an integer in range. */
    const vectorAt = (id: string): string =>
        vectorHelper('at', id, (name) => ({
            signature: goText`func ${name}(value ${type(id)}, index int64) *${type(element(id))}`,
            body: [
                {
                    head: 'if index < 0 || index >= int64(len(value))',
                    body: ['panic("vector index out of bounds")'],
                },
                'return &value[int(index)]',
            ],
        }));
    const hostHelpers = new Map<string, string>();
    // Go forbids generic function values, and a boundary program binds its functions as local
    // variables. One helper per received type keeps both the ordinary and boundary programs
    // compiling; the channel still carries every `Chan(a)` as `chan any`.
    const hostChanRecvNames = new Map<string, string>();
    // The lowering of a call site runs once per call, so package state is declared once.
    const declareOnce = (name: string, text: string, uses: readonly string[] = []) => {
        if (!hostHelpers.has(`var ${name}`)) {
            hostHelpers.set(`var ${name}`, name);
            declarePackage(name, text, uses);
        }
        return use(name);
    };
    /** A host function, built (and so its mentions attributed to it) the first time it is asked for. */
    const hostFunction = (name: string, make: () => GoFunction) => {
        if (!hostHelpers.has(name)) {
            hostHelpers.set(name, name);
            addHelper(name, make);
        }
        return use(name);
    };
    // Handles name host objects (channels, listeners, connections) in one locked table, so
    // the program only ever holds numbers and the host decides what they mean.
    const table = () => {
        hostImports.add('sync');
        declareOnce('hostMu', 'var hostMu sync.Mutex', [importNode('sync')]);
        declareOnce('hostObjects', 'var hostObjects = map[int64]any{}');
        declareOnce('hostNext', 'var hostNext int64');
        hostFunction('hostRegister', () => ({
            signature: 'func hostRegister(object any) int64',
            uses: ['hostMu', 'hostNext', 'hostObjects'],
            body: [
                'hostMu.Lock()',
                'defer hostMu.Unlock()',
                'hostNext++',
                'hostObjects[hostNext] = object',
                'return hostNext',
            ],
        }));
        hostFunction('hostLookup', () => ({
            signature: 'func hostLookup(handle int64) any',
            uses: ['hostMu', 'hostObjects'],
            body: ['hostMu.Lock()', 'defer hostMu.Unlock()', 'return hostObjects[handle]'],
        }));
    };
    /** Natives that take and return plain data, by registered name. Lens natives are separate. */
    const simpleNative = (
        op: string,
        args: Expr[],
        result: string,
        parameters: readonly string[] = [],
    ): Expr | undefined => {
        if ((op === '==' || op === '!=') && parameters[0]) {
            const same = equalValues(args[0]!, args[1]!, parameters[0]);
            return op === '==' ? same : go`(!${same})`;
        }
        const operands = parameters[0] ? layout(parameters[0]).kind : undefined;
        const binary = (left: Expr, spelled: string, right: Expr): Expr =>
            activeLocals
                ? activeLocals.binary(spelled, left, right)
                : go`(${left} ${spelled} ${right})`;
        /** A constant the shared passes can fold into the operator it is given to. */
        const constant = (value: number | bigint): Expr => {
            const text = goSyntax.scalar(value);
            return activeLocals ? activeLocals.scalar(text, value) : text;
        };
        // Go wraps `+`, `-` and `*` itself. Dividing can panic, and a constant zero divisor
        // would not compile, so it is a call.
        const converted = wordConversions[op];
        if (converted) {
            // A call, as for `toFloat` below: converting a constant out of range will not compile.
            const to = goScalars[converted],
                from = goScalars[operands as 'i64' | WordStorage];
            const name = hostFunction(`laminar_${to}_of_${from}`, () => ({
                signature: `func laminar_${to}_of_${from}(x ${from}) ${to}`,
                body: [`return ${to}(x)`],
            }));
            return go`${name}(${args[0]})`;
        }
        if (isWordStorage(operands)) {
            const suffix = wordOperations[op];
            if (suffix) {
                const name = `laminar_${operands}_${suffix}`;
                hostFunction(name, () => goWordHelper(operands, suffix, name));
                return go`${use(name)}(${joinCode(args, ', ')})`;
            }
        }
        if (operands === 'i64' && (op === '/' || op === '%')) {
            const name = op === '/' ? 'laminarDiv' : 'laminarRem';
            hostFunction(name, () => ({
                signature: `func ${name}(a int64, b int64) int64`,
                body: [`return a ${op} b`],
            }));
            return go`${use(name)}(${args[0]}, ${args[1]})`;
        }
        if (infixImports.includes(op)) return binary(args[0]!, op, args[1]!);
        if (op === '~-')
            return operands === 'i64'
                ? binary(constant(0n), '-', args[0]!)
                : // Times -1, which also swaps the two zeros.
                  binary(constant(-1), '*', args[0]!);
        if (op === 'charCode' || op === 'charFromCode') {
            const name = op === 'charCode' ? 'laminarCode' : 'laminarChar';
            hostFunction(name, () =>
                op === 'charCode'
                    ? // A call, as for `toFloat` below.
                      { signature: 'func laminarCode(c rune) int64', body: ['return int64(c)'] }
                    : {
                          signature: 'func laminarChar(code int64) rune',
                          body: [
                              {
                                  head: 'if code < 0 || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF)',
                                  body: ['panic("no Char has this code")'],
                              },
                              'return rune(code)',
                          ],
                      },
            );
            return go`${use(name)}(${args[0]})`;
        }
        // A conversion of a constant is a constant to Go, which then refuses to divide by a
        // zero one, so this is a call.
        if (op === 'toFloat') {
            hostFunction('laminarFloat', () => ({
                signature: 'func laminarFloat(x int64) float64',
                body: ['return float64(x)'],
            }));
            return go`${use('laminarFloat')}(${args[0]})`;
        }
        if (op === 'floor' || op === 'ceil' || op === 'trunc' || op === 'round') {
            hostFunction('laminarInt', () => ({
                signature: 'func laminarInt(x float64) int64',
                body: [
                    {
                        // Written so that NaN fails too. Both bounds are exact.
                        head: 'if !(x >= -9223372036854775808.0 && x < 9223372036854775808.0)',
                        body: ['panic("no Int for this Float")'],
                    },
                    'return int64(x)',
                ],
            }));
            if (op !== 'round') {
                const rounded = { floor: 'Floor', ceil: 'Ceil', trunc: 'Trunc' }[op];
                pkg('math');
                return go`${use('laminarInt')}(math.${rounded}(${args[0]}))`;
            }
            hostFunction('laminarRound', () => ({
                signature: 'func laminarRound(x float64) float64',
                uses: [importNode('math')],
                body: [
                    // Halves go toward +Infinity.
                    'rounded := math.Floor(x)',
                    { head: 'if x-rounded >= 0.5', body: ['rounded++'] },
                    'return rounded',
                ],
            }));
            return go`${use('laminarInt')}(${use('laminarRound')}(${args[0]}))`;
        }
        if (op === 'not') return go`(!${args[0]})`;
        if (op === '%') {
            // math.Mod is a software loop; whole numbers, the common case, take the integer path.
            hostFunction('laminarMod', () => ({
                signature: 'func laminarMod(a float64, b float64) float64',
                uses: [importNode('math')],
                body: [
                    {
                        head: 'if b != 0 && a == math.Trunc(a) && b == math.Trunc(b) && math.Abs(a) < 9007199254740992 && math.Abs(b) < 9007199254740992',
                        body: [
                            'r := float64(int64(a) % int64(b))',
                            // The result keeps the dividend's sign, even for zero.
                            {
                                head: 'if r == 0 && math.Signbit(a)',
                                body: ['return math.Copysign(0, -1)'],
                            },
                            'return r',
                        ],
                    },
                    'return math.Mod(a, b)',
                ],
            }));
            return go`${use('laminarMod')}(${args[0]}, ${args[1]})`;
        }
        if (op === 'charList') return go`${charList(result)}(${args[0]})`;
        if (op === 'heapsize') return constant(0n);
        if (op === '[::]') return zero(result);
        if (op === '[:push:]') return go`append(${args[0]}, ${args[1]})`;
        if (op === 'array') return go`${vectorArray(result)}(${args[0]}, ${args[1]})`;
        /** A call of a host helper, made on first use; `make` runs inside the helper's scope. */
        const helper = (name: string, make: () => GoFunction, declaration?: string) => {
            if (!hostHelpers.has(name)) {
                const actual = /^host(Print|Write)_/.test(name) ? packageNames.unique(name) : name;
                hostHelpers.set(name, actual);
                addHelper(actual, () => {
                    const fn = make();
                    return {
                        ...fn,
                        signature: fn.signature.replace(/^func [A-Za-z_]\w*/, `func ${actual}`),
                    };
                });
                if (declaration)
                    refs.ignoring(() =>
                        declarePackage('stdin', declaration, [importNode('bufio')]),
                    );
            }
            return go`${use(hostHelpers.get(name)!)}(${args[0]})`;
        };
        if (op === 'print')
            return helper(goText`hostPrint_${type(result)}`, () => ({
                signature: goText`func hostPrint_${type(result)}(value string) ${type(result)}`,
                uses: [importNode('fmt')],
                body: ['fmt.Print(value + "\\n")', go`return ${zero(result)}`],
            }));
        if (op === 'write')
            return helper(goText`hostWrite_${type(result)}`, () => ({
                signature: goText`func hostWrite_${type(result)}(value string) ${type(result)}`,
                uses: [importNode('fmt')],
                body: ['fmt.Print(value)', go`return ${zero(result)}`],
            }));
        if (op === 'spawn')
            return unsupported('spawn runs a task detached, which only dual mode can express');
        const unit = () => go`return ${zero(result)}`;
        if (op === 'sleep') {
            hostImports.add('time');
            hostFunction('hostSleep', () => ({
                signature: goText`func hostSleep(milliseconds int64) ${type(result)}`,
                uses: [importNode('time')],
                body: ['time.Sleep(time.Duration(milliseconds) * time.Millisecond)', unit()],
            }));
            return go`${use('hostSleep')}(${args[0]})`;
        }
        if (op === 'chanNew') {
            table();
            // One Go channel type carries every `Chan(a)`: the checker keeps each to one type.
            hostFunction('hostChanNew', () => ({
                signature: 'func hostChanNew() int64',
                uses: ['hostRegister'],
                body: ['return hostRegister(make(chan any))'],
            }));
            return go`${use('hostChanNew')}()`;
        }
        if (op === 'chanSend') {
            table();
            hostFunction('hostChanSend', () => ({
                signature: goText`func hostChanSend(handle int64, value any) ${type(result)}`,
                uses: ['hostLookup'],
                body: [
                    'channel, ok := hostLookup(handle).(chan any)',
                    { head: 'if !ok', body: ['panic("not a channel handle")'] },
                    'channel <- value',
                    unit(),
                ],
            }));
            return go`${use('hostChanSend')}(${args[0]}, ${args[1]})`;
        }
        if (op === 'chanRecv') {
            table();
            // The assertion is inside, so a discarded receive is still a call statement.
            const element = refs.ignoring(() => type(result));
            let name = hostChanRecvNames.get(element);
            if (!name) {
                name = packageNames.unique(`hostChanRecv${hostChanRecvNames.size}`);
                hostChanRecvNames.set(element, name);
            }
            const received = name;
            hostFunction(received, () => ({
                signature: goText`func ${received}(handle int64) ${type(result)}`,
                uses: ['hostLookup'],
                body: [
                    'channel, ok := hostLookup(handle).(chan any)',
                    { head: 'if !ok', body: ['panic("not a channel handle")'] },
                    `return (<-channel).(${type(result)})`,
                ],
            }));
            return go`${use(received)}(${args[0]})`;
        }
        if (op === 'listen') {
            table();
            hostImports.add('net').add('strconv');
            hostFunction('hostListen', () => ({
                signature: 'func hostListen(port int64) int64',
                uses: ['hostRegister', importNode('net'), importNode('strconv')],
                body: [
                    {
                        head: 'if port < 0 || port >= 65536',
                        body: ['panic("listen needs a port from 0 to 65535")'],
                    },
                    'listener, err := net.Listen("tcp", ":"+strconv.Itoa(int(port)))',
                    { head: 'if err != nil', body: ['panic(err)'] },
                    'return hostRegister(listener)',
                ],
            }));
            return go`${use('hostListen')}(${args[0]})`;
        }
        if (op === 'accept') {
            table();
            hostImports.add('net');
            hostFunction('hostAccept', () => ({
                signature: 'func hostAccept(handle int64) int64',
                uses: ['hostLookup', 'hostRegister', importNode('net')],
                body: [
                    'listener, ok := hostLookup(handle).(net.Listener)',
                    { head: 'if !ok', body: ['panic("not a listener handle")'] },
                    'connection, err := listener.Accept()',
                    { head: 'if err != nil', body: ['panic(err)'] },
                    'return hostRegister(connection)',
                ],
            }));
            return go`${use('hostAccept')}(${args[0]})`;
        }
        if (op === 'recv') {
            table();
            hostImports.add('net');
            hostFunction('hostRecv', () => ({
                signature: 'func hostRecv(handle int64) string',
                uses: ['hostLookup', importNode('net')],
                body: [
                    'connection, ok := hostLookup(handle).(net.Conn)',
                    { head: 'if !ok', body: ['return ""'] },
                    'buffer := make([]byte, 8192)',
                    'n, _ := connection.Read(buffer)',
                    'return string(buffer[:n])',
                ],
            }));
            return go`${use('hostRecv')}(${args[0]})`;
        }
        if (op === 'send') {
            table();
            hostImports.add('net');
            hostFunction('hostSend', () => ({
                signature: goText`func hostSend(handle int64, text string) ${type(result)}`,
                uses: ['hostLookup', importNode('net')],
                body: [
                    'connection, ok := hostLookup(handle).(net.Conn)',
                    { head: 'if ok', body: ['connection.Write([]byte(text))'] },
                    unit(),
                ],
            }));
            return go`${use('hostSend')}(${args[0]}, ${args[1]})`;
        }
        if (op === 'closeHandle') {
            table();
            hostImports.add('net');
            hostFunction('hostClose', () => ({
                signature: goText`func hostClose(handle int64) ${type(result)}`,
                uses: ['hostMu', 'hostObjects', importNode('net')],
                body: [
                    'hostMu.Lock()',
                    'object := hostObjects[handle]',
                    'delete(hostObjects, handle)',
                    'hostMu.Unlock()',
                    {
                        head: 'switch object := object.(type)',
                        body: [
                            'case net.Conn:',
                            '\tobject.Close()',
                            'case net.Listener:',
                            '\tobject.Close()',
                        ],
                    },
                    unit(),
                ],
            }));
            return go`${use('hostClose')}(${args[0]})`;
        }
        if (op === 'readBytes') {
            hostImports.add('os');
            return helper('hostReadBytes', () => ({
                signature: goText`func hostReadBytes(path string) ${type(result)}`,
                uses: [importNode('os')],
                body: [
                    'data, err := os.ReadFile(path)',
                    { head: 'if err != nil', body: ['panic(err)'] },
                    'return data',
                ],
            }));
        }
        if (op === 'writeFile') {
            hostImports.add('os');
            hostFunction('hostWriteFile', () => ({
                signature: goText`func hostWriteFile(path string, bytes ${type(parameters[1]!)}) ${type(result)}`,
                uses: [importNode('os')],
                body: [
                    'out := make([]byte, len(bytes))',
                    {
                        head: 'for i, b := range bytes',
                        body: [
                            {
                                head: 'if b < 0 || b >= 256',
                                body: ['panic("writeFile bytes must be integers in [0, 255]")'],
                            },
                            'out[i] = byte(b)',
                        ],
                    },
                    {
                        head: 'if err := os.WriteFile(path, out, 0o644); err != nil',
                        body: ['panic(err)'],
                    },
                    go`return ${zero(result)}`,
                ],
            }));
            return go`${use('hostWriteFile')}(${args[0]}, ${args[1]})`;
        }
        if (op === 'random') {
            hostImports.add('os').add('time');
            declareOnce('hostRandomState', 'var hostRandomState uint32');
            return helper('hostRandom', () => ({
                signature: 'func hostRandom(bound int64) int64',
                uses: [
                    'hostRandomState',
                    importNode('os'),
                    importNode('strconv'),
                    importNode('time'),
                ],
                body: [
                    {
                        head: 'if bound < 1 || bound >= 4294967296',
                        body: ['panic("random bound must be an integer in [1, 2^32)")'],
                    },
                    {
                        head: 'if hostRandomState == 0',
                        body: [
                            'hostRandomState = uint32(time.Now().UnixNano())',
                            {
                                head: 'if seed, ok := os.LookupEnv("LAMINAR_SEED"); ok',
                                body: [
                                    'n, _ := strconv.ParseUint(seed, 10, 64)',
                                    'hostRandomState = uint32(n)',
                                ],
                            },
                            {
                                head: 'if hostRandomState == 0',
                                body: ['hostRandomState = 2463534242'],
                            },
                        ],
                    },
                    'hostRandomState ^= hostRandomState << 13',
                    'hostRandomState ^= hostRandomState >> 17',
                    'hostRandomState ^= hostRandomState << 5',
                    'return int64(hostRandomState % uint32(bound))',
                ],
            }));
        }
        if (op === 'waitKey') {
            hostImports.add('os').add('os/exec').add('strings').add('sync').add('time');
            declareOnce('hostKeys', 'var hostKeys chan byte');
            declareOnce('hostKeysOnce', 'var hostKeysOnce sync.Once', [importNode('sync')]);
            return helper('hostKey', () => ({
                signature: 'func hostKey(milliseconds int64) string',
                uses: [
                    'hostKeys',
                    'hostKeysOnce',
                    importNode('fmt'),
                    importNode('os'),
                    importNode('os/exec'),
                    importNode('strings'),
                    importNode('time'),
                ],
                body: [
                    'fmt.Print("")',
                    // One reader goroutine owns stdin; a closed channel means end of input.
                    'hostKeysOnce.Do(func() {',
                    '\thostKeys = make(chan byte, 64)',
                    '\tgo func() {',
                    '\t\tdefer close(hostKeys)',
                    '\t\tone := make([]byte, 1)',
                    '\t\tfor {',
                    '\t\t\tn, err := os.Stdin.Read(one)',
                    '\t\t\tif n == 1 {',
                    '\t\t\t\thostKeys <- one[0]',
                    '\t\t\t}',
                    '\t\t\tif err != nil {',
                    '\t\t\t\treturn',
                    '\t\t\t}',
                    '\t\t}',
                    '\t}()',
                    '})',
                    // On a terminal, input is unbuffered and unechoed only while waiting.
                    'restore := func() {}',
                    'if info, err := os.Stdin.Stat(); err == nil && info.Mode()&os.ModeCharDevice != 0 {',
                    '\tquery := exec.Command("stty", "-g")',
                    '\tquery.Stdin = os.Stdin',
                    '\tif saved, err := query.Output(); err == nil {',
                    '\t\traw := exec.Command("stty", "-icanon", "-echo")',
                    '\t\traw.Stdin = os.Stdin',
                    '\t\traw.Run()',
                    '\t\trestore = func() {',
                    '\t\t\tback := exec.Command("stty", strings.TrimSpace(string(saved)))',
                    '\t\t\tback.Stdin = os.Stdin',
                    '\t\t\tback.Run()',
                    '\t\t}',
                    '\t}',
                    '}',
                    'defer restore()',
                    'select {',
                    'case b, ok := <-hostKeys:',
                    '\tif !ok {',
                    '\t\treturn ""',
                    '\t}',
                    '\treturn string([]byte{b})',
                    'case <-time.After(time.Duration(milliseconds) * time.Millisecond):',
                    '\treturn ""',
                    '}',
                ],
            }));
        }
        if (op === 'getInput') {
            hostImports.add('bufio').add('os');
            return helper(
                'hostInput',
                () => ({
                    signature: 'func hostInput(prompt string) string',
                    uses: ['stdin', importNode('bufio'), importNode('fmt'), importNode('os')],
                    body: [
                        'fmt.Print(prompt)',
                        { head: 'if stdin == nil', body: ['stdin = bufio.NewReader(os.Stdin)'] },
                        "line, _ := stdin.ReadString('\\n')",
                        {
                            head: "if len(line) > 0 && line[len(line)-1] == '\\n'",
                            body: ['line = line[:len(line)-1]'],
                        },
                        'return line',
                    ],
                }),
                'var stdin *bufio.Reader',
            );
        }
        return undefined;
    };

    for (const w of program.wrappers) {
        if (w.kind === 'host') {
            emitGoHostWrapper(w);
            continue;
        }
        if (w.kind !== 'native' || !nativeEntries.has(w.id)) continue;
        const abi = program.abis.find((a) => a.id === w.abi)!;
        const name = goText`native${nativeCodes.size}`;
        nativeCodes.set(w.id, name);
        refs.within(name, () => {
            const args = joinCode(
                abi.arguments.map((id, i) => go`, arg${i} ${type(id)}`),
                '',
            );
            const signature = goText`func ${name}(environment any${args}) ${returns(abi)}`;
            const body: Statement[] = [];
            let result: Expr;
            const op = requireImport(
                runtimeDefinition(program.semantic.program, w.definition),
                'go',
            ).name;
            const failure = (label: string, payload?: Expr): Statement[] => {
                if (!abi.error) return unsupported('A checked native requires an error ABI');
                const statements: Statement[] = [];
                const n = tagOf(abi.error, label);
                const v = variant(abi.error, n);
                const contents = v.boxed ? '&failurePayload' : (payload ?? zero(v.layout));
                if (v.boxed) statements.push(go`failurePayload := ${payload ?? zero(v.layout)}`);
                statements.push(
                    go`return ${zero(abi.result)}, ${type(abi.error)}{tag: ${tagValue(abi.error, n)}, v${n}: ${contents}}, true`,
                );
                return statements;
            };
            const recordPayload = (label: string, items: Expr[]): Expr => {
                const payload = variant(abi.error!, tagOf(abi.error!, label)).layout;
                return go`${type(payload)}{${joinCode(
                    layout(payload).fields.map((f, n) => go`${field(f.name)}: ${items[n]}`),
                    ', ',
                )}}`;
            };
            if (
                abi.error &&
                [
                    'print',
                    'write',
                    'getInput',
                    'waitKey',
                    'readBytes',
                    'writeFile',
                    'writeBytes',
                    'listen',
                    'accept',
                    'recv',
                    'send',
                    'closeHandle',
                ].includes(op)
            ) {
                const io = (resource: Expr, message: Expr): Statement[] =>
                    failure('IoError', recordPayload('IoError', [message, goBytes(op), resource]));
                hostImports.add('os').add('io');
                const finish = (result: Expr = zero(abi.result)) =>
                    body.push(go`return ${returning(abi, result)}`);
                const error = (resource: Expr) => ({
                    head: 'if err != nil',
                    body: io(resource, 'err.Error()'),
                });
                if (op === 'print' || op === 'write' || op === 'getInput') {
                    pkg('os');
                    pkg('io');
                    body.push(
                        go`outputText := arg0${op === 'print' ? ' + "\\n"' : ''}`,
                        'written, err := io.WriteString(os.Stdout, outputText)',
                        {
                            head: 'if err == nil && written != len(outputText)',
                            body: ['err = io.ErrShortWrite'],
                        },
                        error('"stdout"'),
                    );
                    if (op === 'getInput') {
                        hostImports.add('bufio');
                        pkg('bufio');
                        declareOnce('checkedStdin', 'var checkedStdin *bufio.Reader', [
                            importNode('bufio'),
                        ]);
                        body.push(
                            {
                                head: 'if checkedStdin == nil',
                                body: ['checkedStdin = bufio.NewReader(os.Stdin)'],
                            },
                            "line, err := checkedStdin.ReadString('\\n')",
                            {
                                head: 'if err != nil && err != io.EOF',
                                body: io('"stdin"', 'err.Error()'),
                            },
                            {
                                head: "if len(line) > 0 && line[len(line)-1] == '\\n'",
                                body: ['line = line[:len(line)-1]'],
                            },
                        );
                        finish('line');
                    } else finish();
                } else if (op === 'readBytes') {
                    pkg('os');
                    body.push('contents, err := os.ReadFile(arg0)', error('arg0'));
                    finish(go`${type(abi.result)}(contents)`);
                } else if (op === 'writeBytes' || op === 'writeFile') {
                    if (op === 'writeFile') {
                        body.push('contents := make([]byte, len(arg1))', {
                            head: 'for index, value := range arg1',
                            body: [
                                {
                                    head: 'if value < 0 || value > 255',
                                    body: failure(
                                        'InvalidByte',
                                        recordPayload('InvalidByte', ['int64(index)', 'value']),
                                    ),
                                },
                                'contents[index] = byte(value)',
                            ],
                        });
                    } else {
                        const vector = endpoint(abi.arguments[1]!, 'read');
                        body.push(
                            go`contents := []byte(${read(storage.get(incoming('arg1', abi.arguments[1]!)), vector)})`,
                        );
                    }
                    pkg('os');
                    body.push('err := os.WriteFile(arg0, contents, 0o644)', error('arg0'));
                    finish();
                } else if (op === 'waitKey') {
                    hostImports.add('sync').add('time').add('os/exec').add('strings');
                    declareOnce('checkedKeys', 'var checkedKeys = make(chan byte, 1)');
                    declareOnce('checkedKeysOnce', 'var checkedKeysOnce sync.Once', [
                        importNode('sync'),
                    ]);
                    declareOnce('checkedKeyFailure', 'var checkedKeyFailure error');
                    hostFunction('checkedWaitKey', () => ({
                        signature:
                            'func checkedWaitKey(milliseconds int64) (value string, failure error)',
                        uses: [
                            'checkedKeys',
                            'checkedKeysOnce',
                            'checkedKeyFailure',
                            importNode('io'),
                            importNode('os'),
                            importNode('os/exec'),
                            importNode('strings'),
                            importNode('time'),
                        ],
                        body: [
                            'info, err := os.Stdin.Stat()',
                            { head: 'if err != nil', body: ['return "", err'] },
                            {
                                head: 'if info.Mode()&os.ModeCharDevice != 0',
                                body: [
                                    'query := exec.Command("stty", "-g")',
                                    'query.Stdin = os.Stdin',
                                    'saved, err := query.Output()',
                                    { head: 'if err != nil', body: ['return "", err'] },
                                    'raw := exec.Command("stty", "-icanon", "-echo")',
                                    'raw.Stdin = os.Stdin',
                                    {
                                        head: 'if err := raw.Run(); err != nil',
                                        body: ['return "", err'],
                                    },
                                    'defer func() { back := exec.Command("stty", strings.TrimSpace(string(saved))); back.Stdin = os.Stdin; if err := back.Run(); failure == nil { failure = err } }()',
                                ],
                            },
                            'checkedKeysOnce.Do(func() { go func() { defer close(checkedKeys); buffer := make([]byte, 1); for { n, err := os.Stdin.Read(buffer); if n > 0 { checkedKeys <- buffer[0] }; if err != nil { if err != io.EOF { checkedKeyFailure = err }; return } } }() })',
                            { head: 'if milliseconds < 0', body: ['milliseconds = 0'] },
                            {
                                head: 'if milliseconds > 9223372036854',
                                body: ['milliseconds = 9223372036854'],
                            },
                            'select {',
                            'case keyByte, ok := <-checkedKeys:',
                            '\tif !ok { return "", checkedKeyFailure }',
                            '\treturn string([]byte{keyByte}), nil',
                            'case <-time.After(time.Duration(milliseconds) * time.Millisecond):',
                            '\treturn "", nil',
                            '}',
                        ],
                    }));
                    body.push(`key, err := ${use('checkedWaitKey')}(arg0)`, error('"stdin"'));
                    finish('key');
                } else {
                    table();
                    hostImports.add('net').add('strconv');
                    pkg('strconv');
                    const invalid = (): Statement[] =>
                        failure(
                            'InvalidHandle',
                            recordPayload('InvalidHandle', ['arg0', goBytes(op)]),
                        );
                    if (op === 'listen') {
                        body.push(
                            {
                                head: 'if arg0 < 0 || arg0 >= 65536',
                                body: failure('InvalidPort', 'arg0'),
                            },
                            'listener, err := net.Listen("tcp", ":"+strconv.FormatInt(arg0, 10))',
                            error('strconv.FormatInt(arg0, 10)'),
                        );
                        pkg('net');
                        finish(`${use('hostRegister')}(listener)`);
                    } else if (op === 'accept') {
                        body.push(
                            'listener, valid := hostLookup(arg0).(net.Listener)',
                            { head: 'if !valid', body: invalid() },
                            'connection, err := listener.Accept()',
                            error('strconv.FormatInt(arg0, 10)'),
                        );
                        pkg('net');
                        use('hostLookup');
                        finish(`${use('hostRegister')}(connection)`);
                    } else if (op === 'closeHandle') {
                        use('hostMu');
                        use('hostObjects');
                        body.push(
                            'hostMu.Lock()',
                            'object := hostObjects[arg0]',
                            {
                                head: 'if object == nil',
                                body: [
                                    'hostMu.Unlock()',
                                    go`return ${returning(abi, zero(abi.result))}`,
                                ],
                            },
                            'closer, valid := object.(interface { Close() error })',
                            { head: 'if !valid', body: ['hostMu.Unlock()', ...invalid()] },
                            'delete(hostObjects, arg0)',
                            'hostMu.Unlock()',
                            'err := closer.Close()',
                            error('strconv.FormatInt(arg0, 10)'),
                        );
                        finish();
                    } else {
                        pkg('net');
                        pkg('io');
                        use('hostLookup');
                        body.push('connection, valid := hostLookup(arg0).(net.Conn)', {
                            head: 'if !valid',
                            body: invalid(),
                        });
                        if (op === 'recv') {
                            body.push(
                                'buffer := make([]byte, 8192)',
                                'n, err := connection.Read(buffer)',
                                {
                                    head: 'if n == 0 && err != nil && err != io.EOF',
                                    body: io('strconv.FormatInt(arg0, 10)', 'err.Error()'),
                                },
                            );
                            finish('string(buffer[:n])');
                        } else {
                            body.push('remaining := []byte(arg1)', {
                                head: 'for len(remaining) > 0',
                                body: [
                                    'n, err := connection.Write(remaining)',
                                    error('strconv.FormatInt(arg0, 10)'),
                                    {
                                        head: 'if n == 0',
                                        body: io(
                                            'strconv.FormatInt(arg0, 10)',
                                            'io.ErrNoProgress.Error()',
                                        ),
                                    },
                                    'remaining = remaining[n:]',
                                ],
                            });
                            finish();
                        }
                    }
                }
                helpers.push({ signature, body });
                return;
            }
            if (abi.error && op === 'panic') {
                body.push(...failure('Panic', 'arg0'));
                helpers.push({ signature, body });
                return;
            }
            if (abi.error) {
                const check = (condition: string, label: string, payload?: Expr) =>
                    body.push({ head: goText`if ${condition}`, body: failure(label, payload) });
                if (op === 'array') {
                    check('arg0 < 0', 'InvalidArrayLength', 'arg0');
                    hostImports.add('unsafe');
                    pkg('unsafe');
                    body.push('elementBytes := uint64(unsafe.Sizeof(arg1))', {
                        head: 'if elementBytes == 0',
                        body: ['elementBytes = 1'],
                    });
                    check(
                        goText`arg0 > ${maxCollectionLength} || uint64(arg0) > ${maxCollectionBytes} / elementBytes`,
                        'ResourceLimit',
                        JSON.stringify(arrayResourceMessage),
                    );
                }
                if (op === '[]' || op === 'swapElements' || op === 'slice') {
                    const parameter = op === '[]' ? 1 : 2;
                    const v = endpoint(abi.arguments[parameter]!, 'read');
                    const source = read(
                        storage.get(incoming(goText`arg${parameter}`, abi.arguments[parameter]!)),
                        v,
                    );
                    const length = go`int64(len(${source}))`;
                    if (op === 'slice')
                        check(
                            goText`arg0 < 0 || arg1 < arg0 || arg1 > ${length}`,
                            'InvalidSlice',
                            recordPayload('InvalidSlice', ['arg1', length, 'arg0']),
                        );
                    else
                        for (const index of op === '[]' ? ['arg0'] : ['arg0', 'arg1'])
                            check(
                                goText`${index} < 0 || ${index} >= ${length}`,
                                'IndexOutOfBounds',
                                recordPayload('IndexOutOfBounds', [index, length]),
                            );
                }
                if (['/', '%'].includes(op) && isIntegerStorage(layout(abi.arguments[0]!).kind))
                    check('arg1 == 0', 'DivisionByZero');
                if (['bitShiftLeft', 'bitShiftRight'].includes(op))
                    check('arg1 < 0', 'NegativeShift', 'arg1');
                if (op === 'charFromCode')
                    check(
                        'arg0 < 0 || arg0 > 0x10FFFF || (arg0 >= 0xD800 && arg0 <= 0xDFFF)',
                        'InvalidCharCode',
                        'arg0',
                    );
                if (['round', 'floor', 'ceil', 'trunc'].includes(op))
                    check(
                        '!(arg0 >= -9223372036854775808.0 && arg0 < 9223372036854775808.0)',
                        'IntConversion',
                        'arg0',
                    );
                if (op === 'random')
                    check('arg0 < 1 || arg0 >= 4294967296', 'InvalidRandomBound', 'arg0');
                if (op === 'assert') {
                    check('!arg0', 'AssertionFailed', '"The condition is false"');
                    body.push(go`return ${returning(abi, zero(abi.result))}`);
                    helpers.push({ signature, body });
                    return;
                }
                if (op === 'assertEqual') {
                    check(
                        goText`!${equalValues('arg0', 'arg1', abi.arguments[0]!)}`,
                        'AssertionFailed',
                        '"assertEqual failed"',
                    );
                    body.push(go`return ${returning(abi, zero(abi.result))}`);
                    helpers.push({ signature, body });
                    return;
                }
            }
            const simple = simpleNative(
                op,
                abi.arguments.map((_, i) => go`arg${i}`),
                abi.result,
                abi.arguments,
            );
            if (simple !== undefined) result = simple;
            else if (op === '[]') {
                const vector = endpoint(abi.arguments[1]!, 'read');
                const source = read(storage.get(incoming('arg1', abi.arguments[1]!)), vector);
                body.push(go`at := &(${source})[arg0]`);
                result = go`${type(abi.result)}{read: at${layout(abi.result).fields.some((f) => f.name === 'replacement') ? ', replacement: at' : ''}}`;
            } else if (op === 'slice') {
                const vector = endpoint(abi.arguments[2]!, 'read');
                const source = read(storage.get(incoming('arg2', abi.arguments[2]!)), vector);
                body.push(go`header := ${vectorSlice(vector)}(${source}, arg0, arg1)`);
                result = go`${type(abi.result)}{read: &header${layout(abi.result).fields.some((f) => f.name === 'replacement') ? ', replacement: &header' : ''}}`;
            } else if (op === 'swapElements') {
                const vector = endpoint(abi.arguments[2]!, 'read');
                body.push(
                    go`${swapElements(vector)}(${read(storage.get(incoming('arg2', abi.arguments[2]!)), vector)}, arg0, arg1)`,
                );
                result = zero(abi.result);
            } else if (op === 'writeBytes') {
                const vector = endpoint(abi.arguments[1]!, 'read');
                body.push(
                    go`${writeBytes(vector)}(arg0, ${read(storage.get(incoming('arg1', abi.arguments[1]!)), vector)})`,
                );
                result = zero(abi.result);
            } else if (op === 'size') {
                const vector = endpoint(abi.arguments[0]!, 'read');
                result = go`int64(len(${read(storage.get(incoming('arg0', abi.arguments[0]!)), vector)}))`;
            } else if (op === 'dup')
                result = copyValue(
                    read(storage.get(incoming('arg0', abi.arguments[0]!)), abi.result),
                    abi.result,
                );
            else if (op === 'fst') {
                const input = layout(abi.arguments[0]!),
                    output = layout(abi.result);
                const pointer = input.fields.find((f) => f.name === 'read');
                if (pointer?.kind === 'pointer' && pointer.layout) {
                    const replacement = input.fields.find((f) => f.name === 'replacement');
                    if (replacement?.kind === 'pointer' && replacement.layout) {
                        layout(replacement.layout)
                            .fields.slice(1)
                            .forEach((f) =>
                                body.push(
                                    go`arg0.replacement.${field(f.name)} = arg0.read.${field(f.name)}`,
                                ),
                            );
                    }
                    result = go`${type(abi.result)}{read: &arg0.read.item0${output.fields.some((f) => f.name === 'replacement') ? go`, replacement: &arg0.${replacement ? 'replacement' : 'read'}.item0` : ''}}`;
                } else result = 'arg0.item0';
            } else return unsupported(goText`Native import ${w.definition}`);
            body.push(go`return ${returning(abi, result)}`);
            helpers.push({ signature, body });
        });
    }

    const resultAdapters = new Map(
        program.wrappers
            .filter((w) => w.kind === 'adapt-lens-result')
            .map((w, n) => [w.id, go`result_adapter${n}`]),
    );

    for (const w of program.wrappers) {
        if (w.kind !== 'adapt-lens-result') {
            continue;
        }
        const abi = program.abis.find((a) => a.id === w.abi)!;
        const source = program.wrappers.find((s) => s.id === w.source)!;
        if (source.kind !== 'invoke' && source.kind !== 'native') {
            return unsupported('Result adapter requires a concrete body or native import');
        }
        const sourceCode =
            source.kind === 'invoke' ? codes.get(source.code)! : nativeCodes.get(source.id)!;
        refs.within(String(resultAdapters.get(w.id)), () => {
            use(sourceCode);
            const args = joinCode(
                abi.arguments.map((id, n) => go`, arg${n} ${type(id)}`),
                '',
            );
            const signature = goText`func ${resultAdapters.get(w.id)}(environment any${args}) ${returns(abi)}`;

            {
                const raw = program.abis.find((a) => a.id === source.abi)!;
                const input = endpoint(abi.result, 'read'),
                    replacement = endpoint(abi.result, 'replacement');
                const separate = layout(abi.result).fields.some((f) => f.name === 'replacement');
                const fallback: Statement[] = [];
                flush(
                    'result',
                    raw.result,
                    { expression: 'replacement', layout: replacement },
                    fallback,
                );
                helpers.push({
                    signature,
                    body: [
                        go`${abi.error ? 'result, thrown, failed' : 'result'} := ${
                            source.kind === 'invoke'
                                ? callCode(
                                      source.code,
                                      () => 'environment',
                                      abi.arguments.map((_, n) => go`arg${n}`),
                                  )
                                : go`${sourceCode}(environment${joinCode(
                                      abi.arguments.map((_, n) => go`, arg${n}`),
                                      '',
                                  )})`
                        }`,
                        ...(abi.error
                            ? [
                                  {
                                      head: 'if failed',
                                      body: [go`return ${zero(abi.result)}, thrown, true`],
                                  },
                              ]
                            : []),
                        go`focus := ${read(storage.get(incoming('result', raw.result)), input)}`,
                        ...(separate ? [go`var write ${type(replacement)}`] : []),
                        go`return ${returning(abi, go`${type(abi.result)}{read: &focus${separate ? ', replacement: &write' : ''}, restore: func(_ any, replacement ${type(replacement)}) ${type(unit.id)} {\n${joinCode(printGoStatements([{ head: 'if result.restore != nil', body: ['result.restore(result.context, replacement)'] }, { head: 'else', body: fallback }, go`return ${zero(unit.id)}`], 1), '\n')}\n}}`)}`,
                    ],
                });
            }
        });
    }

    // Test-only structured result adapter. Declared here because an uncaught throw is
    // printed while the code below is lowered.
    const printers = new Set<string>();
    const printerNames = new Map<string, string>();
    let printLoops = 0;
    const descriptors = reportingDescriptors(program.semantic.generic.nominalTypes);
    const print = (expr: Expr, id: string, body: Statement[]) => {
        const l = layout(id);
        pkg('fmt');
        const descriptor = layoutReportingDescriptor(l.key, descriptors);
        if (descriptor) {
            body.push(`fmt.Print(${JSON.stringify(JSON.stringify(descriptor.opaque))})`);
            return;
        }
        if (isWordStorage(l.kind)) {
            body.push(go`fmt.Print(${expr})`);
        } else if (l.kind === 'i64') {
            body.push(go`${use('printInt')}(${expr})`);
        } else if (l.kind === 'char') {
            body.push(go`${use('printString')}(string(${expr}))`);
        } else if (l.kind === 'f64') {
            body.push(go`${use('printNumber')}(${expr})`);
        } else if (l.kind === 'bool') {
            body.push(go`if ${expr} { fmt.Print("true") } else { fmt.Print("false") }`);
        } else if (l.kind === 'unit') {
            body.push('fmt.Print("null")');
        } else if (l.kind === 'string') {
            body.push(go`${use('printString')}(${expr})`);
        } else if (l.kind === 'vector') {
            // Nested vectors nest loops; each needs its own index.
            const i = `i${printLoops++}`;
            const each: Statement[] = [{ head: go`if ${i} > 0`, body: ['fmt.Print(",")'] }];
            print(go`(${expr})[${i}]`, element(id), each);
            body.push(
                'fmt.Print("[")',
                { head: go`for ${i} := range ${expr}`, body: each },
                'fmt.Print("]")',
            );
        } else if (l.fields.every((f) => f.kind === 'value' && f.name.startsWith('item'))) {
            body.push('fmt.Print("[")');
            l.fields.forEach((f, i) => {
                if (i) body.push('fmt.Print(",")');
                print(dot(expr, f.name), (f as { layout: string }).layout, body);
            });
            body.push('fmt.Print("]")');
        } else if (l.kind === 'union') {
            if (!printerNames.has(id))
                printerNames.set(id, packageNames.unique(`print_${type(id)}`));
            const name = printerNames.get(id)!;
            if (!printers.has(id)) {
                printers.add(id);
                addHelper(name, () => {
                    pkg('fmt');
                    const body: Statement[] = [];
                    const names = l.fields.map((f) => f.name);
                    if (names.length === 2 && names[0] === 'nil' && names[1] === 'cons') {
                        // The reference protocol prints cons cells as one JSON array.
                        const cell = variant(id, 1);
                        const head = (layout(cell.layout).fields[0] as { layout: string }).layout;
                        const loop: Statement[] = [
                            { head: 'if !first', body: ['fmt.Print(",")'] },
                            'first = false',
                        ];
                        print(go`(*value.v1).item0`, head, loop);
                        loop.push('value = (*value.v1).item1');
                        body.push(
                            'first := true',
                            'fmt.Print("[")',
                            { head: go`for value.tag == ${tagValue(id, 1)}`, body: loop },
                            'fmt.Print("]")',
                        );
                    } else
                        l.fields.forEach((f, n) => {
                            const v = variant(id, n);
                            const arm: Statement[] = [
                                go`fmt.Print("{\\"kind\\":\\"variant\\",\\"name\\":\\"${tagText(f.name)}\\",\\"items\\":[")`,
                            ];
                            const arity = constructorArity(
                                program.semantic.generic.imports,
                                l.key,
                                f.name,
                            );
                            if (arity === undefined)
                                return unsupported(goText`Unknown constructor ${f.name}`);
                            const contents = payload('value', id, n);
                            if (arity === 1) print(contents, v.layout, arm);
                            else
                                for (let k = 0; k < arity; k++) {
                                    if (k) arm.push('fmt.Print(",")');
                                    print(
                                        dot(contents, `item${k}`),
                                        (layout(v.layout).fields[k] as { layout: string }).layout,
                                        arm,
                                    );
                                }
                            arm.push('fmt.Print("]}")');
                            body.push({
                                head: go`${n ? 'else if' : 'if'} value.tag == ${tagValue(id, n)}`,
                                body: arm,
                            });
                        });
                    return { signature: goText`func ${name}(value ${type(id)})`, body };
                });
            }
            body.push(go`${use(name)}(${expr})`);
        } else {
            unsupported('Entry result requires a supported test layout');
        }
    };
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
            /**
             * Lend a focus arm its view. Ending the arm's loan on it puts the owner back and ends
             * the owner's lens.
             */
            const enterFocus = (
                value: string,
                arm: {
                    pattern: IRPattern;
                    place: string;
                    loan: string;
                    form: 'in-place' | 'rebuild';
                },
                subject: Data,
                body: Statement[],
            ): void => {
                const owner = lenses.get(value)!,
                    lensLayout = outputLayouts.get(value)!;
                const from = endpoint(lensLayout, 'read'),
                    to = endpoint(lensLayout, 'replacement');
                const held = storage.get(owner.view),
                    inPlace = arm.form === 'in-place';
                // The match already has the owner's header; a rebuild opens all of that copy.
                const matched =
                    !Array.isArray(held) && !held.scattered && !Array.isArray(subject)
                        ? subject
                        : undefined;
                const opened = open(
                    arm.pattern,
                    !inPlace && matched ? matched : held,
                    from,
                    body,
                    inPlace,
                    matched,
                );
                const view = storage.own(opened.view);
                // A write into an in-place view reaches the owner's storage where it happens.
                if (inPlace && !Array.isArray(view)) inPlaceCells.add(view.cell);
                places.set(arm.place, view);
                loans.set(arm.loan, {
                    view,
                    finish: (output) => {
                        storage.put(owner.view, opened.close(storage.get(view), to, output));
                        // The view is gone with the focus, so no join has to carry it.
                        storage.put(view, nothing());
                        owner.finish(output);
                    },
                });
            };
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

            // Reserve the original sequencing point before a value is demanded. A
            // delayed load still precedes the calls/restoration that followed it in IR.
            const defer = (
                id: string,
                compute: (into: Statement[]) => Expr,
                body: Statement[],
                name = fresh(),
                pure = false,
                inline = false,
                load = false,
            ): Exclude<Data, Data[]> => {
                locals.reference(name);
                const at: Statement[] = [];
                body.push(at);
                let materialized = false;
                return {
                    layout: id,
                    key: name,
                    expression: () => {
                        if (!materialized) {
                            materialized = true;
                            const expr = compute(at);
                            at.push(
                                locals.declaration(name, type(id), expr, {
                                    pure,
                                    inline,
                                    load,
                                    zeroInitial: same(expr, zero(id)),
                                }),
                            );
                        }
                        return name;
                    },
                };
            };
            const phi = (
                id: string,
                inputs:
                    | { data: Data; body: Statement[] }[]
                    | (() => { data: Data; body: Statement[] }[]),
                body: Statement[],
                group?: JoinGroup,
            ): Data => {
                const items = () => (typeof inputs === 'function' ? inputs() : inputs);
                const l = layout(id);
                if (
                    l.kind === 'record' &&
                    l.fields.length &&
                    l.fields.every((f) => f.kind === 'value' && f.name.startsWith('item'))
                )
                    return l.fields.map((f, n) =>
                        phi(
                            (f as { layout: string }).layout,
                            () =>
                                items().map((input) => ({
                                    data: storage.parts(input.data)[n]!,
                                    body: input.body,
                                })),
                            body,
                            group,
                        ),
                    );
                const name = fresh();
                const pending = { group, inputs: items, materialized: false };
                const result = defer(
                    id,
                    () => {
                        pending.materialized = true;
                        items().forEach((input) =>
                            input.body.push(locals.assign(name, read(input.data, id))),
                        );
                        return zero(id);
                    },
                    body,
                    name,
                );
                if (group) pendingJoins.set(result, pending as PendingJoin);
                return result;
            };

            const snapshot = (data: Data, id: string, body: Statement[], name = fresh()): Data => {
                if (layout(id).kind === 'unit') return { expression: zero(id), layout: id };
                if (Array.isArray(data)) {
                    const wrapped = onlyCase(id);
                    return data.map((d, n) =>
                        snapshot(
                            d,
                            wrapped
                                ? n
                                    ? boxLayout(id)
                                    : wrapped.layout
                                : (layout(id).fields[n] as { layout: string }).layout,
                            body,
                        ),
                    );
                }
                const result = defer(
                    id,
                    () => read(data, id),
                    body,
                    name,
                    false,
                    false,
                    !!data.address,
                );
                if (data.constructed) {
                    const variantLayout = variant(id, tagOf(id, data.constructed.name)).layout;
                    return {
                        ...result,
                        constructed: {
                            name: data.constructed.name,
                            payload: snapshot(data.constructed.payload, variantLayout, body),
                        },
                    };
                }
                return result;
            };

            /** Language copy at this sequencing point, shared by canonical reads and
             * opaque native dup. Heap leaves must copy before a later write can run. */
            const copyRead = (
                data: Data,
                id: string,
                body: Statement[],
                name: string,
                shared: boolean,
            ): Data => {
                const source = snapshot(data, id, body, name);
                const copy = (data: Data, layoutId: string): Data =>
                    Array.isArray(data)
                        ? data.map((d, n) =>
                              copy(d, (layout(layoutId).fields[n] as { layout: string }).layout),
                          )
                        : reachesHeap(layoutId)
                          ? defer(
                                layoutId,
                                () => copyValue(read(data, layoutId), layoutId),
                                body,
                                fresh(),
                                true,
                            )
                          : data;
                return !shared && reachesHeap(id) ? copy(source, id) : source;
            };

            /** A copy of what `data` holds now, which later writes to its storage leave alone. */
            const copied = (data: Data, body: Statement[]): Data =>
                Array.isArray(data)
                    ? data.map((d) => copied(d, body))
                    : data.address
                      ? snapshot(data, data.layout, body)
                      : data;
            /** What a focus arm borrows at one position, and what ending the focus leaves there. */
            type Opened = {
                view: Data;
                /** The position's new value, in the layout `to`, from the view's final contents. */
                close: (view: Data, to: string, body: Statement[]) => Data;
            };
            const nothing = (): Data => ({ ...unitLeaf, layout: unit.id });
            const fieldLayout = (id: string, n: number): string =>
                (layout(id).fields[n] as { layout: string }).layout;
            /**
             * Leave `after` where `before` was opened in place. What has an address is written
             * through it, and the answer is `before` itself unless some part has none.
             */
            const settle = (before: Data, after: Data, body: Statement[]): Data => {
                if (before === after) return before;
                if (Array.isArray(before)) {
                    const parts = storage.parts(after);
                    const settled = before.map((d, n) => settle(d, parts[n]!, body));
                    return settled.every((d, n) => d === before[n]) ? before : settled;
                }
                if (!before.address) return after;
                writeBack(before, after, before.layout, body);
                return before;
            };
            /**
             * Open the value `data`, of layout `from`, along a focus pattern. In place, the view
             * is `data`'s own storage, and closing answers `data` itself unless some changed part
             * has no address, so an untouched owner is never written. Otherwise the view is a
             * copy, and closing builds the new value. `matched` is a copy of `data` the match
             * already made, good for finding its box.
             */
            const open = (
                p: IRPattern,
                data: Data,
                from: string,
                body: Statement[],
                inPlace: boolean,
                matched?: Leaf,
            ): Opened => {
                const held = (): Data => (inPlace ? data : copied(data, body));
                if (p.kind === 'drop') {
                    return {
                        view: held(),
                        close: (view, _, output) => (inPlace ? settle(data, view, output) : view),
                    };
                }
                // What matched a literal is not part of the view, and goes back as it was.
                if (p.kind === 'literal' || (p.kind === 'tuple' && !p.items.length)) {
                    const kept = held();
                    return { view: nothing(), close: () => kept };
                }
                if (p.kind === 'tuple') {
                    const parts = storage.parts(data);
                    const items = p.items.map((q, n) =>
                        open(q, parts[n]!, fieldLayout(from, n), body, inPlace),
                    );
                    return {
                        view: items.map((o) => o.view),
                        close: (view, to, output) => {
                            const views = storage.parts(view);
                            const closed = items.map((o, n) =>
                                o.close(views[n]!, fieldLayout(to, n), output),
                            );
                            return inPlace && closed.every((c, n) => c === parts[n])
                                ? data
                                : closed;
                        },
                    };
                }
                if (p.kind !== 'constructor') return unsupported('Unknown focus pattern');
                const n = tagOf(from, p.name),
                    v = variant(from, n);
                if (!Array.isArray(data) && data.scattered)
                    return openScattered(p, data, from, n, body);
                const whole: Leaf =
                    matched ??
                    (!Array.isArray(data) && data.layout === from
                        ? data
                        : (snapshot(data, from, body) as Leaf));
                let contents: Data;
                if (whole.constructed) {
                    contents =
                        whole.constructed.name === p.name
                            ? whole.constructed.payload
                            : { expression: zero(v.layout), layout: v.layout };
                } else if (v.boxed && inPlace && p.items.length) {
                    // The fields stay in the box and are read and written through it.
                    const box = fresh();
                    body.push(
                        locals.declaration(
                            box,
                            goText`*${type(v.layout)}`,
                            dot(read(whole, from), `v${n}`),
                            { pure: true },
                        ),
                    );
                    contents = {
                        expression: go`(*${box})`,
                        layout: v.layout,
                        address: box,
                        heap: true,
                    };
                } else if (!v.boxed && inPlace && !Array.isArray(data) && data.address) {
                    const place = dot(star(data.address), `v${n}`);
                    contents = {
                        expression: place,
                        layout: v.layout,
                        address: go`&${place}`,
                        ...(data.heap ? { heap: true } : {}),
                    };
                } else {
                    const value = () => payload(read(whole, from), from, n);
                    contents = !p.items.length
                        ? { expression: zero(v.layout), layout: v.layout }
                        : inPlace
                          ? { expression: value(), layout: v.layout }
                          : defer(v.layout, value, body);
                }
                const parts: Data[] =
                    p.items.length === 1
                        ? [contents]
                        : p.items.length
                          ? storage.parts(contents)
                          : [];
                const items = p.items.map((q, k) =>
                    open(
                        q,
                        parts[k]!,
                        p.items.length === 1 ? v.layout : fieldLayout(v.layout, k),
                        body,
                        inPlace,
                    ),
                );
                return {
                    view:
                        items.length === 1
                            ? items[0]!.view
                            : items.length
                              ? items.map((o) => o.view)
                              : nothing(),
                    close: (view, to, output) => {
                        const m = tagOf(to, p.name),
                            w = variant(to, m);
                        const views = items.length > 1 ? storage.parts(view) : [view];
                        const closed = items.map((o, k) =>
                            o.close(
                                views[k]!,
                                items.length === 1 ? w.layout : fieldLayout(w.layout, k),
                                output,
                            ),
                        );
                        if (inPlace && closed.every((c, k) => c === parts[k])) return data;
                        const made = snapshot(
                            !closed.length
                                ? { expression: zero(w.layout), layout: w.layout }
                                : closed.length === 1
                                  ? closed[0]!
                                  : closed,
                            w.layout,
                            output,
                        );
                        return defer(
                            to,
                            (at) => {
                                let contents = read(made, w.layout);
                                if (w.boxed) {
                                    const box = fresh();
                                    at.push(
                                        locals.declaration(
                                            box,
                                            goText`*${type(w.layout)}`,
                                            go`new(${type(w.layout)})`,
                                        ),
                                        go`*${box} = ${contents}`,
                                    );
                                    contents = box;
                                }
                                return go`${type(to)}{tag: ${tagValue(to, m)}, v${m}: ${contents}}`;
                            },
                            output,
                        );
                    },
                };
            };
            /**
             * A scattered lens already is a pointer to each field, so its view is those pointers,
             * and the lens itself is what the owner goes on holding.
             */
            const openScattered = (
                p: IRPattern & { kind: 'constructor' },
                data: Leaf,
                from: string,
                n: number,
                body: Statement[],
            ): Opened => {
                const { lens, layout: lensLayout } = data.scattered!;
                const pointers = sumParts(lensLayout)!
                    .pointers.filter((q) => q.variant === n)
                    .sort((a, b) => a.index - b.index);
                const leaf = (q: (typeof pointers)[number]): Leaf => ({
                    expression: star(dot(lens, q.name)),
                    layout: q.layout,
                    address: dot(lens, q.name),
                    heap: true,
                });
                const contents: Data = !pointers.length
                    ? { expression: zero(variant(from, n).layout), layout: variant(from, n).layout }
                    : pointers[0]!.name.includes('_')
                      ? pointers.map(leaf)
                      : leaf(pointers[0]!);
                const parts: Data[] =
                    p.items.length === 1
                        ? [contents]
                        : p.items.length
                          ? storage.parts(contents)
                          : [];
                const held = variant(from, n).layout;
                const layoutOf = (k: number) =>
                    p.items.length === 1 ? held : fieldLayout(held, k);
                // Each field is storage the lens points at, whatever the pattern does inside it.
                const items = p.items.map((q, k) => open(q, parts[k]!, layoutOf(k), body, true));
                return {
                    view:
                        items.length === 1
                            ? items[0]!.view
                            : items.length
                              ? items.map((o) => o.view)
                              : nothing(),
                    close: (view, _, output) => {
                        const views = items.length > 1 ? storage.parts(view) : [view];
                        items.forEach((o, k) => {
                            const closed = o.close(views[k]!, layoutOf(k), output);
                            // A part with no address of its own is made of parts that have one.
                            if (closed !== parts[k]) settle(parts[k]!, closed, output);
                        });
                        return data;
                    },
                };
            };

            const parameters: { expression: Expr; layout: string; view: View }[] = [];
            const physicalLenses: { expression: Expr; layout: string; data: Data }[] = [];
            const setup: Statement[] = [];
            /** Storage cells that are a focus view over its owner's own storage. */
            const inPlaceCells = new Set<import('./storage.ts').Cell>();
            /** The live leaf an in-place field had before a move emptied it, by cell and path. */
            const homes = new Map<import('./storage.ts').Cell, Map<string, Data>>();
            const rememberHome = (view: View) => {
                if (Array.isArray(view) || !inPlaceCells.has(view.cell)) return;
                const leaf = storage.get(view);
                if (Array.isArray(leaf) || !leaf.address) return;
                const at = homes.get(view.cell) ?? new Map<string, Data>();
                at.set(JSON.stringify(view.path), leaf);
                homes.set(view.cell, at);
            };
            const home = (view: View): Data | undefined =>
                Array.isArray(view)
                    ? undefined
                    : homes.get(view.cell)?.get(JSON.stringify(view.path));
            /** An lvalue for the storage behind an address. */
            const through = (address: Expr): Expr => {
                const text = String(address);
                return text.startsWith('&') ? text.slice(1) : go`*${address}`;
            };
            /** Store each payload field that no longer reads its own live storage. */
            const writeBack = (before: Data, after: Data, id: string, body: Statement[]) => {
                if (Array.isArray(before) || !before.address) return;
                if (!Array.isArray(after) && same(after.address, before.address)) return;
                const items = layout(id).fields.filter((f) => f.name.startsWith('item'));
                if (layout(id).kind !== 'record' || !items.length) {
                    body.push(go`${through(before.address)} = ${read(after, id)}`);
                    return;
                }
                const from = storage.parts(before),
                    to = storage.parts(after);
                items.forEach((f, n) =>
                    writeBack(from[n]!, to[n]!, (f as { layout: string }).layout, body),
                );
            };
            const bind = (p: IRPattern, data: Data, body: Statement[] = setup) => {
                if (p.kind === 'bind') {
                    places.set(p.slot.place, storage.own(data));
                } else if (p.kind === 'tuple') {
                    p.items.forEach((item, i) => bind(item, storage.parts(data)[i]!, body));
                } else if (p.kind === 'constructor') {
                    // A wrapper moved while split is already apart: its payload, then any box.
                    if (Array.isArray(data) && p.items.length === 1) {
                        bind(p.items[0]!, data[0]!, body);
                        return;
                    }
                    if (Array.isArray(data)) return unsupported('Constructor pattern over a tuple');
                    const n = tagOf(data.layout, p.name),
                        v = variant(data.layout, n);
                    const contents: Data = data.constructed
                        ? data.constructed.name === p.name
                            ? data.constructed.payload
                            : { expression: zero(v.layout), layout: v.layout }
                        : defer(
                              v.layout,
                              () => payload(code(data.expression), data.layout, n),
                              body,
                          );
                    if (p.items.length === 1) bind(p.items[0]!, contents, body);
                    else
                        p.items.forEach((item, k) => bind(item, storage.parts(contents)[k]!, body));
                } else if (p.kind === 'drop') {
                    // Drop in Go is automatic via GC for plain data
                }
            };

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

            const matches = (p: IRPattern, data: Data, id: string): Expr => {
                if (p.kind === 'literal')
                    return go`${read(data, id)} == ${layout(id).kind === 'string' && typeof p.value === 'string' ? goBytes(p.value) : literal(p.value, unit.id)}`;
                const fields = layout(id).fields as { layout: string }[];
                if (p.kind === 'tuple')
                    return (
                        joinCode(
                            p.items.map((p, i) =>
                                matches(p, storage.parts(data)[i]!, fields[i]!.layout),
                            ),
                            ' && ',
                        ) || 'true'
                    );
                if (p.kind !== 'constructor') return 'true';
                const n = tagOf(id, p.name),
                    v = variant(id, n);
                if (!Array.isArray(data) && data.constructed) {
                    if (data.constructed.name !== p.name) return 'false';
                    const contents = data.constructed.payload;
                    const checks =
                        p.items.length === 1
                            ? [matches(p.items[0]!, contents, v.layout)]
                            : p.items.map((item, k) =>
                                  matches(
                                      item,
                                      storage.parts(contents)[k]!,
                                      (layout(v.layout).fields[k] as { layout: string }).layout,
                                  ),
                              );
                    return (
                        joinCode(
                            checks.filter((c) => !same(c, 'true')),
                            ' && ',
                        ) || 'true'
                    );
                }
                const contents = payload(read(data, id), id, n);
                const items =
                    p.items.length === 1
                        ? [
                              matches(
                                  p.items[0]!,
                                  { expression: contents, layout: v.layout },
                                  v.layout,
                              ),
                          ]
                        : p.items.map((item, k) =>
                              matches(
                                  item,
                                  {
                                      expression: dot(contents, `item${k}`),
                                      layout: (layout(v.layout).fields[k] as { layout: string })
                                          .layout,
                                  },
                                  (layout(v.layout).fields[k] as { layout: string }).layout,
                              ),
                          );
                return joinCode(
                    [
                        go`${dot(read(data, id), 'tag')} == ${tagValue(id, n)}`,
                        ...items.filter((m) => !same(m, 'true')),
                    ],
                    ' && ',
                );
            };

            const irrefutable = (p: IRPattern): boolean =>
                p.kind === 'bind' ||
                p.kind === 'drop' ||
                (p.kind === 'tuple' && p.items.every(irrefutable));
            const emitMatch = (
                patterns: IRPattern[],
                data: Data,
                id: string,
                arms: { nested: Statement[] }[],
                body: Statement[],
            ) => {
                // A catch-all ends ordered matching. Later arms cannot run.
                const wildcard = patterns.findIndex(irrefutable);
                const count = wildcard < 0 ? patterns.length : wildcard + 1;
                patterns = patterns.slice(0, count);
                const tests = patterns.slice(0, wildcard < 0 ? count : count - 1);
                if (
                    layout(id).kind === 'bool' &&
                    tests.length === 2 &&
                    tests.every((p) => p.kind === 'literal' && typeof p.value === 'boolean') &&
                    (tests[0] as { value: boolean }).value !==
                        (tests[1] as { value: boolean }).value
                ) {
                    const condition = read(data, id);
                    body.push({
                        kind: 'if',
                        arms: [
                            {
                                condition: (tests[0] as { value: boolean }).value
                                    ? condition
                                    : go`!(${condition})`,
                                body: arms[0]!.nested,
                            },
                            { body: arms[1]!.nested },
                        ],
                    });
                    return;
                }
                const strings =
                    layout(id).kind === 'string' &&
                    tests.every((p) => p.kind === 'literal' && typeof p.value === 'string');
                const tags =
                    layout(id).kind === 'union' &&
                    (Array.isArray(data) || !data.constructed) &&
                    tests.every((p) => p.kind === 'constructor' && p.items.every(irrefutable));
                const labels = tests.map((p) =>
                    strings && p.kind === 'literal'
                        ? goBytes(p.value as string)
                        : tags && p.kind === 'constructor'
                          ? tagValue(id, tagOf(id, p.name))
                          : '',
                );
                // Duplicate labels need ordered matching, which Go switches reject.
                if (tests.length && (strings || tags) && new Set(labels).size === labels.length) {
                    // A scattered lens carries the same tag, so match on it without rebuilding the union.
                    const selector =
                        tags && !Array.isArray(data) && data.scattered
                            ? code(data.scattered.lens)
                            : read(data, id);
                    const cases: { label?: Expr; body: Statement[] }[] = labels.map((label, n) => ({
                        label,
                        body: arms[n]!.nested,
                    }));
                    if (wildcard >= 0) cases.push({ body: arms[count - 1]!.nested });
                    else if (!tags || labels.length !== layout(id).fields.length)
                        cases.push({ body: ['panic("unmatched case")'] });
                    body.push({
                        kind: 'switch',
                        subject: tags ? dot(selector, 'tag') : selector,
                        cases,
                    });
                    return;
                }
                // A leading catch-all needs no test at all.
                if (irrefutable(patterns[0]!)) {
                    body.push(arms[0]!.nested);
                    return;
                }
                const chain: { condition?: Expr; body: Statement[] }[] = patterns.map((p, n) => {
                    if (irrefutable(p)) return { body: arms[n]!.nested };
                    if (
                        layout(id).kind === 'bool' &&
                        p.kind === 'literal' &&
                        typeof p.value === 'boolean'
                    ) {
                        const condition = read(data, id);
                        return {
                            condition: p.value ? condition : go`!(${condition})`,
                            body: arms[n]!.nested,
                        };
                    }
                    return { condition: matches(p, data, id), body: arms[n]!.nested };
                });
                if (wildcard < 0) chain.push({ body: ['panic("unmatched case")'] });
                body.push({ kind: 'if', arms: chain });
            };

            const ref = (s: SlotRef) =>
                storage.project(
                    places.get(s.place) ?? unsupported('Unavailable Go place'),
                    positions(s.path),
                );

            // Adapt input/output backing at calls.
            const homogeneous = (id: string): boolean => {
                const l = layout(id);
                // restore/context are ABI capacity; finish establishes whether
                // this logical lens actually has an active restoration frontend.
                if (l.fields.some((f) => f.name === 'replacement')) return false;
                if (l.fields.some((f) => f.name === 'read')) return true;
                return l.fields
                    .filter((f) => f.name.startsWith('item'))
                    .every(
                        (f) =>
                            f.kind === 'value' &&
                            f.name.startsWith('item') &&
                            homogeneous(f.layout),
                    );
            };
            const sameStorage = (a: Data, b: Data): boolean => {
                if (
                    !Array.isArray(a) &&
                    !Array.isArray(b) &&
                    a.layout === b.layout &&
                    a.address &&
                    same(a.address, b.address)
                )
                    return true;
                if (!Array.isArray(a) && !Array.isArray(b)) return false;
                const left = storage.parts(a),
                    right = storage.parts(b);
                return (
                    left.length === right.length && left.every((d, n) => sameStorage(d, right[n]!))
                );
            };
            const adapt = (
                lens: Lens,
                id: string,
                escapes: boolean,
                body: Statement[],
            ): { expression: Expr; finish: (body: Statement[]) => void } => {
                const reusable = !escapes && lens.finish === noFinish && homogeneous(id);
                if (reusable) {
                    const data = storage.get(lens.view);
                    const existing = physicalLenses.find(
                        (p) => p.layout === id && sameStorage(data, p.data),
                    );
                    if (existing) return { expression: existing.expression, finish: noFinish };
                }
                const index = helperCounter++;
                const name = locals.reference(goText`back${index}`);
                locals.mutable(name);
                const fields: string[] = [];
                const fieldTypes: string[] = [];
                const init: Statement[] = [];
                const live = new Map<string, Data>();

                const build = (id: string, path: string): Expr => {
                    const l = layout(id);
                    const input = l.fields.find((f) => f.name === 'read');
                    if (input?.kind === 'pointer' && input.layout) {
                        const output = l.fields.find((f) => f.name === 'replacement');
                        const d = storage.get(
                            storage.project(lens.view, path ? path.split('.').map(Number) : []),
                        );
                        if (
                            lens.finish === noFinish &&
                            !output &&
                            !Array.isArray(d) &&
                            d.layout === input.layout &&
                            d.address &&
                            // An escaping call may keep the pointer, so only a heap box's storage qualifies.
                            (!escapes || d.heap)
                        ) {
                            live.set(path, d);
                            return go`${type(id)}{read: ${d.address}}`;
                        }
                        const n = fields.length;
                        const r = `read${n}`;
                        const w = output ? `write${n}` : r;
                        live.set(path, {
                            expression: go`${name}.${field(w)}`,
                            address: go`&${name}.${field(w)}`,
                            layout:
                                output?.kind === 'pointer' && output.layout
                                    ? output.layout
                                    : input.layout,
                        });
                        fieldTypes.push(type(input.layout));
                        fields.push(goText`${field(r)} ${type(input.layout)}`);
                        const initial = read(d, input.layout);
                        if (!same(initial, zero(input.layout)))
                            init.push(go`${name}.${field(r)} = ${initial}`);
                        if (output?.kind === 'pointer' && output.layout) {
                            fieldTypes.push(type(output.layout));
                            fields.push(goText`${field(w)} ${type(output.layout)}`);
                            // Every adapter creates (or resets) its backing before
                            // filling the read fields. Replacement fields start zero.
                        }
                        return go`${type(id)}{read: &${name}.${field(r)}${output ? go`, replacement: &${name}.${field(w)}` : ''}}`;
                    }
                    return go`${type(id)}{${joinCode(
                        l.fields
                            .filter((f) => f.name.startsWith('item'))
                            .map(
                                (f, i) =>
                                    go`${field(f.name)}: ${build((f as { layout: string }).layout, path ? path + '.' + i : String(i))}`,
                            ),
                        ', ',
                    )}}`;
                };

                const expression = build(id, '');
                if (!fields.length) return { expression, finish: lens.finish };
                const backingKey = fields.join(';');
                let backingType = backingTypes.get(backingKey);
                if (!backingType) {
                    const label = fields
                        .map((f) => f.split(' ').at(-1))
                        .join('_')
                        .replace(/[^A-Za-z_0-9]/g, '_')
                        .slice(0, 50);
                    backingType = packageNames.unique(
                        `Backing_${label}_${fingerprint(backingKey)}`,
                    );
                    backingTypes.set(backingKey, backingType);
                    declarePackage(
                        backingType,
                        goText`type ${backingType} struct {\n${joinCode(
                            fields.map((f) => go`\t${f}`),
                            '\n',
                        )}\n}`,
                        fieldTypes,
                    );
                }
                body.push(
                    locals.declaration(
                        name,
                        (escapes ? '*' : '') + backingType,
                        escapes ? go`new(${use(backingType)})` : go`${use(backingType)}{}`,
                        { zeroInitial: !escapes },
                    ),
                );
                body.push(...init);

                if (reusable) {
                    const output = (id: string, path = ''): Data => {
                        const data = live.get(path);
                        if (data) return data;
                        return layout(id)
                            .fields.filter((f) => f.name.startsWith('item'))
                            .map((f, n) =>
                                output(
                                    (f as { layout: string }).layout,
                                    path ? path + '.' + n : String(n),
                                ),
                            );
                    };
                    const data = output(id);
                    return {
                        expression,
                        finish: () => storage.put(lens.view, data),
                    };
                }

                const arg = declare(id, expression, body);
                const outputs = (expr: Expr, id: string): Data => {
                    const l = layout(id);
                    const f =
                        l.fields.find((f) => f.name === 'replacement') ??
                        l.fields.find((f) => f.name === 'read');
                    if (f?.kind === 'pointer' && f.layout)
                        return { expression: star(dot(expr, f.name)), layout: f.layout };
                    return l.fields
                        .filter((f) => f.name.startsWith('item'))
                        .map((f) => outputs(dot(expr, f.name), (f as { layout: string }).layout));
                };

                return {
                    expression: arg,
                    finish: (body) => {
                        const result = defer(
                            endpoint(id, 'replacement'),
                            () => read(outputs(arg, id), endpoint(id, 'replacement')),
                            body,
                        );
                        storage.put(lens.view, result);
                        lens.finish(body);
                    },
                };
            };

            /** The union a scattered lens denotes, built by statements into `into`; returns its name. */
            const sumUnion = (expression: Expr, id: string, into: Statement[]): string => {
                const parts = sumParts(id)!;
                const name = fresh();
                into.push(locals.declaration(name, type(parts.union)));
                const cases = layout(parts.union).fields.map((_, k) => {
                    const v = variant(parts.union, k);
                    const pointers = parts.pointers
                        .filter((p) => p.variant === k)
                        .sort((a, b) => a.index - b.index);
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
            ): Lens => {
                const view = incoming(name, id);
                return {
                    view,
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

            const literal = (v: unknown, id: string): Expr => {
                if (v === null) return zero(id);
                if (typeof v === 'boolean') return v ? 'true' : 'false';
                if (isEncodedInt(v)) return goSyntax.scalar(BigInt(v.int));
                if (isEncodedWord(v)) return `${goScalars[scalarTypes[v.type].storage]}(${v.word})`;
                if (isEncodedChar(v)) return goChar(v.char);
                if (typeof v === 'number') {
                    const s = String(v);
                    return s.includes('.') || s.includes('e') || s.includes('E') ? s : go`${s}.0`;
                }
                if (v && typeof v === 'object' && 'number' in v) {
                    pkg('math');
                    return {
                        NaN: 'math.NaN()',
                        Infinity: 'math.Inf(1)',
                        '-Infinity': 'math.Inf(-1)',
                        '-0': 'math.Copysign(0, -1)',
                    }[String((v as { number: string }).number)]!;
                }
                return unsupported('Literal');
            };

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

            /** Where an error goes: the nearest `try` being lowered, or out of the function. */
            type Handler = {
                label: string;
                error: string;
                failed: string;
                layout: string;
                forwarding: readonly import('@/src/optimized-ir/errors.ts').ErrorRoute[];
                /** Each way into the handler, with the storage it arrives with. */
                edges: {
                    nested: Statement[];
                    state: Map<import('./storage.ts').Cell, Data>;
                    lenses: Map<string, Lens>[];
                }[];
            };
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
                        const name = declare(
                            input.layout,
                            read(storage.get(view), input.layout),
                            body,
                        );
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
            /**
             * How a lens-valued case can return its arm's lens as a runtime lens, so the function
             * returns whichever arm ran with no selector and no copied contents: `struct` when the
             * arm already is one (a call result, or a pointer into storage that outlives the frame)
             * and nothing else has to run, or `closure` when the arm's own restoration, the
             * enclosing cleanup and the incoming lenses' write-back become its callback. `after` is
             * the storage state once the arm's restoration has run.
             */
            type ForwardPlan = {
                kind: 'struct' | 'closure';
                expression?: Expr;
                after: Map<import('./storage.ts').Cell, Data>;
            };
            const forwardable = (
                lens: Lens,
                arm: { restored?: unknown[] },
                id: string,
            ): ForwardPlan | undefined => {
                if (arm.restored?.length) return undefined;
                // An incoming lens that changes type has no live form to restore it to.
                if (
                    parameters.some((p) =>
                        layout(p.layout).fields.some((f) => f.name === 'replacement'),
                    )
                )
                    return undefined;
                const saved = storage.snapshot();
                const l = layout(id),
                    input = l.fields.find((f) => f.name === 'read');
                let quiet: boolean,
                    afterEnclosing: Map<import('./storage.ts').Cell, Data>,
                    afterFlush: Map<import('./storage.ts').Cell, Data>;
                try {
                    const trial: Statement[] = [];
                    (lens.forwarded ? lens.forwarded.rest : lens.finish)(trial);
                    const enclosing: Statement[] = [];
                    for (let k = enclosingFinishes.length - 1; k >= 0; k--)
                        enclosingFinishes[k]!(enclosing);
                    afterEnclosing = storage.snapshot();
                    const flushed: Statement[] = [];
                    parameters.forEach((p) =>
                        flush(p.expression, p.layout, storage.get(p.view), flushed),
                    );
                    quiet = count(trial) === 0 && count(enclosing) === 0 && count(flushed) === 0;
                    // The write-back is part of the arm's own restoration when it runs from a
                    // callback; the model then sees the incoming lenses as live again.
                    parameters.forEach((p) =>
                        storage.put(p.view, storage.get(incoming(p.expression, p.layout))),
                    );
                    afterFlush = storage.snapshot();
                } catch (error) {
                    // Storage this early in the function may not be restorable yet.
                    if (error instanceof BackendDiagnostic) return undefined;
                    throw error;
                } finally {
                    storage.reset(saved);
                }
                const d = lens.forwarded ? undefined : storage.get(lens.view);
                if (quiet) {
                    if (lens.forwarded)
                        return {
                            kind: 'struct',
                            expression: lens.forwarded.expression,
                            after: afterEnclosing,
                        };
                    if (
                        !l.fields.some((f) => f.name === 'replacement') &&
                        input?.kind === 'pointer' &&
                        input.layout &&
                        d &&
                        !Array.isArray(d) &&
                        d.address &&
                        d.heap &&
                        d.layout === input.layout
                    )
                        return {
                            kind: 'struct',
                            expression: go`${type(id)}{read: ${d.address}}`,
                            after: afterEnclosing,
                        };
                }
                return { kind: 'closure', after: afterFlush };
            };

            /**
             * Leave for the handler with `error`, of the union `from`, after what `before` and the
             * unwind list do. This is a path of its own: nothing it does to storage or to the
             * pending lenses is seen by the code that follows.
             */
            const leave = (
                error: Expr,
                from: string,
                steps: readonly UnwindStep[],
                output: Statement[],
                before?: (body: Statement[]) => void,
                uncaught = false,
            ): void => {
                const saved = storage.snapshot(),
                    pendingLenses = [loans, held].map((map) => [map, [...map]] as const);
                const way: Statement[] = [],
                    exit: Statement[] = [];
                output.push(way, exit);
                before?.(way);
                for (const step of steps) {
                    if (step.kind === 'release') {
                        loans.get(step.loan)?.finish(way);
                        loans.delete(step.loan);
                    } else if (step.kind === 'end') {
                        (held.get(step.slot.place) ?? unsupported('Missing owned lens')).finish(
                            way,
                        );
                        held.delete(step.slot.place);
                    } else if (step.kind === 'drop-place') {
                        if (places.has(step.slot.place))
                            storage.put(ref(step.slot), {
                                ...unitLeaf,
                                layout: unit.id,
                            });
                    } else if (step.kind === 'discard') lenses.get(step.value)?.finish(way);
                }
                if (uncaught) {
                    // Nothing in the program can catch this: report the value after the
                    // unwind above and stop the process. `os.Exit` works from a dispatch
                    // wrapper too, where a plain `return` would only end the wrapper.
                    hostImports.add('os');
                    pkg('os');
                    pkg('fmt');
                    exit.push('fmt.Print("laminar uncaught error: ")');
                    print(error, from, exit);
                    exit.push('fmt.Println()', 'os.Exit(1)');
                    storage.reset(saved);
                    for (const [map, entries] of pendingLenses) {
                        map.clear();
                        entries.forEach(([key, lens]) => map.set(key, lens));
                    }
                    return;
                }
                const handler = handlers[handlers.length - 1];
                const forwarded =
                    handler &&
                    forwardedErrorCleanup(
                        handler.forwarding,
                        layout(from).fields.map((f) => f.name),
                    );
                if (handler && forwarded) {
                    // Compose source -> caught -> residual -> outer before allocating a
                    // caught value. The original payload and ownership move directly.
                    handlers.pop();
                    leave(error, from, forwarded, way);
                    handlers.push(handler);
                    storage.reset(saved);
                    for (const [map, entries] of pendingLenses) {
                        map.clear();
                        entries.forEach(([key, lens]) => map.set(key, lens));
                    }
                    return;
                }
                if (handler) {
                    way.push(locals.assign(handler.error, converted(error, from, handler.layout)));
                    way.push(locals.assign(handler.failed, 'true'));
                    handler.edges.push({
                        nested: way,
                        state: storage.snapshot(),
                        lenses: [loans, held].map((map) => new Map(map)),
                    });
                    exit.push(goText`break ${handler.label}`);
                } else {
                    flushParameters(way);
                    const thrown =
                        own.error ??
                        unsupported('A function that cannot throw has an error to pass on');
                    exit.push(
                        go`return ${zero(own.result)}, ${converted(error, from, thrown)}, true`,
                    );
                }
                storage.reset(saved);
                for (const [map, entries] of pendingLenses) {
                    map.clear();
                    entries.forEach(([key, lens]) => map.set(key, lens));
                }
            };

            /**
             * One storage state for the cells in `before` after any of several paths, each of which
             * gets the assignments that make it agree. `declarations` is where new variables go.
             * Within a `try` (`scoped`), what the paths agree on may still be local to its body, so
             * only what was there before is kept as it is.
             */
            const joinStorage = (
                paths: { nested: Statement[]; state: Map<import('./storage.ts').Cell, Data> }[],
                before: Map<import('./storage.ts').Cell, Data>,
                declarations: Statement[],
                group?: JoinGroup,
                scoped = false,
            ): void => {
                const merge = (data: Data[], previous?: Data): Data => {
                    if (
                        data.every((d) => JSON.stringify(d) === JSON.stringify(data[0])) &&
                        ((paths.length > 1 && !scoped) ||
                            JSON.stringify(data[0]) === JSON.stringify(previous))
                    )
                        return data[0]!;
                    const first = data[0]!;
                    if (
                        !Array.isArray(first) &&
                        data.every((d) => !Array.isArray(d) && d.layout === first.layout)
                    ) {
                        return phi(
                            first.layout,
                            paths.map((path, n) => ({ data: data[n]!, body: path.nested })),
                            declarations,
                            group,
                        );
                    }
                    const parts = data.map((d) => storage.parts(d));
                    if (!parts[0]?.length || parts.some((p) => p.length !== parts[0]!.length))
                        return unsupported('Storage version join requires an adapter');
                    return parts[0].map((_, n) =>
                        merge(
                            parts.map((p) => p[n]!),
                            previous && storage.parts(previous)[n],
                        ),
                    );
                };
                before.forEach(
                    (previous, cell) =>
                        (cell.data = merge(
                            paths.map((path) => path.state.get(cell)!),
                            previous,
                        )),
                );
            };

            /**
             * A lens that some way through a `try` moved or ended has nothing left to join, and
             * no path may be left reading its storage.
             */
            const forgetGone = (
                paths: {
                    state: Map<import('./storage.ts').Cell, Data>;
                    lenses: Map<string, Lens>[];
                }[],
                entering: Map<string, Lens>[],
            ): void => {
                entering.forEach((lensesThen, k) => {
                    for (const [key, lens] of lensesThen) {
                        if (paths.every((path) => path.lenses[k]!.has(key))) continue;
                        for (const path of paths) {
                            path.lenses[k]!.delete(key);
                            storage.reset(path.state);
                            storage.put(lens.view, { ...unitLeaf, layout: unit.id });
                            path.state = storage.snapshot();
                        }
                    }
                });
            };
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
                    let expr!: Expression;
                    let constructed: { name: string; payload: Data } | undefined;

                    switch (i.op) {
                        case 'constant':
                            expr = literal(i.value, id);
                            constants.add(String(expr));
                            // The shared passes fold Ints, Floats and Bools; others are text.
                            if (
                                i.value !== null &&
                                !isEncodedChar(i.value) &&
                                !isEncodedWord(i.value)
                            )
                                expr = locals.scalar(
                                    String(expr),
                                    typeof i.value === 'boolean'
                                        ? i.value
                                        : (decodeLiteral(i.value) as number | bigint),
                                );
                            break;
                        case 'string':
                            // Parts were evaluated in source order; concatenation consumes them.
                            expr = () =>
                                joinCode(
                                    [
                                        goBytes(i.head),
                                        ...i.parts.flatMap((part) => [
                                            display(
                                                outputLayouts.get(part.value)!,
                                                value(part.value),
                                            ),
                                            goBytes(part.tail),
                                        ]),
                                    ].filter((piece) => !same(piece, '""')),
                                    ' + ',
                                ) || '""';
                            break;
                        case 'construct': {
                            const variantLayout = variant(id, tagOf(id, i.name)).layout;
                            constructed = {
                                name: i.name,
                                payload:
                                    i.items.length === 0
                                        ? { expression: zero(variantLayout), layout: variantLayout }
                                        : i.items.length === 1
                                          ? datum(i.items[0]!)
                                          : i.items.map(datum),
                            };
                            const construction: Statement[] = [];
                            body.push(construction);
                            expr = () => {
                                const n = tagOf(id, i.name),
                                    v = variant(id, n),
                                    l = layout(v.layout);
                                let contents =
                                    i.items.length === 0
                                        ? zero(v.layout)
                                        : i.items.length === 1
                                          ? value(i.items[0]!)
                                          : go`${type(v.layout)}{${joinCode(
                                                i.items.map(
                                                    (it, k) =>
                                                        go`${field(l.fields[k]!.name)}: ${value(it)}`,
                                                ),
                                                ', ',
                                            )}}`;
                                if (v.boxed) {
                                    const box = fresh();
                                    construction.push(
                                        locals.declaration(
                                            box,
                                            goText`*${type(v.layout)}`,
                                            go`new(${type(v.layout)})`,
                                        ),
                                    );
                                    construction.push(go`*${box} = ${contents}`);
                                    contents = box;
                                }
                                return go`${type(id)}{tag: ${tagValue(id, n)}, v${n}: ${contents}}`;
                            };
                            break;
                        }
                        case 'tuple': {
                            dataValues.set(i.out.id, i.items.map(datum));
                            expr = () => {
                                const l = layout(id);
                                if (!l.fields.length) {
                                    return go`${type(id)}{}`;
                                } else {
                                    const items = i.items.map(value);
                                    const fieldInits = items.map(
                                        (item, idx) => go`${field(l.fields[idx]!.name)}: ${item}`,
                                    );
                                    return locals.aggregate(
                                        go`${type(id)}{${joinCode(fieldInits, ', ')}}`,
                                        items,
                                    );
                                }
                            };
                            break;
                        }
                        case 'copy-read':
                        case 'scalar-read': {
                            const copied = copyRead(
                                storage.get(ref(i.slot)),
                                id,
                                body,
                                name,
                                i.out.type.tag === 'plain' && i.out.type.mode === 'shared',
                            );
                            dataValues.set(i.out.id, copied);
                            values.set(i.out.id, () => read(copied, id));
                            continue;
                        }
                        case 'move': {
                            const contents = storage.get(ref(i.slot));
                            rememberHome(ref(i.slot));
                            // A scattered lens is read through its pointers when matched, so there is
                            // no union to copy out now.
                            const moved =
                                !Array.isArray(contents) && contents.scattered
                                    ? contents
                                    : snapshot(contents, id, body, name);
                            storage.put(ref(i.slot), {
                                ...unitLeaf,
                                layout: unit.id,
                            });
                            dataValues.set(i.out.id, moved);
                            values.set(i.out.id, () => read(moved, id));
                            continue;
                        }
                        case 'acquire':
                            lensSlots.set(i.out.id, i.slot);
                            lenses.set(i.out.id, { view: ref(i.slot), finish: noFinish });
                            continue;
                        case 'lens-tuple':
                            if (i.items.every((v) => lenses.get(v)!.finish === noFinish)) {
                                lenses.set(i.out.id, {
                                    view: i.items.map((v) => lenses.get(v)!.view),
                                    finish: noFinish,
                                });
                                continue;
                            }
                            lenses.set(i.out.id, {
                                view: i.items.map((v) => lenses.get(v)!.view),
                                finish: (body) =>
                                    i.items.forEach((v) => lenses.get(v)!.finish(body)),
                            });
                            continue;
                        case 'lens-construct': {
                            // The temporary holds the value built from the field lenses' current
                            // contents (a read: ownership stays explicit in the IR); restoration
                            // checks the tag and writes each payload field back.
                            const union = endpoint(id, 'read');
                            const n = tagOf(union, i.name),
                                v = variant(union, n);
                            if (v.boxed)
                                return unsupported('Constructor lens over a boxed variant');
                            const fields = i.items.map((item) => lenses.get(item)!);
                            const l = layout(v.layout);
                            const items = fields.map((f) => storage.get(f.view));
                            const contents: Expr =
                                items.length === 0
                                    ? zero(v.layout)
                                    : items.length === 1
                                      ? read(items[0]!, v.layout)
                                      : go`${type(v.layout)}{${joinCode(
                                            items.map(
                                                (d, k) =>
                                                    go`${field(l.fields[k]!.name)}: ${read(d, (l.fields[k] as { layout: string }).layout)}`,
                                            ),
                                            ', ',
                                        )}}`;
                            const view = storage.own({
                                expression: go`${type(union)}{tag: ${tagValue(union, n)}, v${n}: ${contents}}`,
                                layout: union,
                            });
                            // Over a scattered layout, field lenses that are addresses into storage that
                            // outlives the frame need no temporary: the lens is the tag and those
                            // addresses, and whoever restores it writes through them.
                            const scattered = sumParts(id);
                            let direct: string | undefined;
                            if (scattered) {
                                const pointers = scattered.pointers
                                    .filter((p) => p.variant === n)
                                    .sort((a, b) => a.index - b.index);
                                let leaves: Data[] = fields.map((f) => storage.get(f.view));
                                if (pointers.length > 1 && leaves.length === 1)
                                    leaves = storage.parts(leaves[0]!);
                                const live = leaves.map((d) =>
                                    !Array.isArray(d) && d.address && d.heap
                                        ? d.address
                                        : undefined,
                                );
                                if (
                                    leaves.length === pointers.length &&
                                    live.every((a) => a !== undefined)
                                ) {
                                    // Unused when the arm needs a callback instead, so prunable.
                                    direct = fresh();
                                    body.push(
                                        locals.declaration(
                                            direct,
                                            type(id),
                                            go`${type(id)}{tag: ${tagValue(union, n)}${joinCode(
                                                pointers.map(
                                                    (p, k) => go`, ${field(p.name)}: ${live[k]!}`,
                                                ),
                                                '',
                                            )}}`,
                                            { pure: true },
                                        ),
                                    );
                                }
                            }
                            lenses.set(i.out.id, {
                                ...(direct
                                    ? { forwarded: { expression: direct, rest: noFinish } }
                                    : {}),
                                view,
                                finish: (output) => {
                                    const replacement = storage.get(view);
                                    if (Array.isArray(replacement))
                                        return unsupported('Constructor lens replacement shape');
                                    const target = code(replacement.expression);
                                    output.push({
                                        kind: 'if',
                                        arms: [
                                            {
                                                condition: go`${dot(target, 'tag')} != ${tagValue(union, n)}`,
                                                body: ['panic("constructor lens tag mismatch")'],
                                            },
                                        ],
                                    });
                                    const inner: Data = {
                                        expression: payload(target, union, n),
                                        layout: v.layout,
                                    };
                                    const parts =
                                        fields.length === 1 ? [inner] : storage.parts(inner);
                                    fields.forEach((f, k) => storage.put(f.view, parts[k]!));
                                    fields.forEach((f) => f.finish(output));
                                },
                            });
                            continue;
                        }
                        case 'swap': {
                            const lens = lenses.get(i.lens)!;
                            const contents = storage.get(lens.view);
                            const old = snapshot(contents, id, body, name);
                            const live =
                                Array.isArray(lens.view) || !inPlaceCells.has(lens.view.cell)
                                    ? undefined
                                    : !Array.isArray(contents) && contents.address
                                      ? contents
                                      : home(lens.view);
                            if (
                                live &&
                                !Array.isArray(live) &&
                                live.address &&
                                live.layout === outputLayouts.get(i.value)
                            ) {
                                // The box is the storage and nothing else can observe it, so the
                                // store happens here (after the old value's reserved read) and the
                                // field goes back to reading the box.
                                body.push(go`${through(live.address)} = ${value(i.value)}`);
                                storage.put(lens.view, live);
                            } else storage.put(lens.view, datum(i.value));
                            lens.finish(body);
                            dataValues.set(i.out.id, old);
                            values.set(i.out.id, () => read(old, id));
                            continue;
                        }
                        case 'scope': {
                            const result = block(i.body, body);
                            if (lenses.has(i.body.result)) {
                                lenses.set(i.out.id, lenses.get(i.body.result)!);
                                continue;
                            }
                            values.set(i.out.id, result);
                            const data = dataValues.get(i.body.result);
                            if (data) dataValues.set(i.out.id, data);
                            continue;
                        }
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
                                    return [
                                        [
                                            capture.value,
                                            closureLens(lens, slot.layout, body, false),
                                        ],
                                    ];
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
                                    ((w.kind === 'native' || w.kind === 'host') &&
                                        nativeCodes.has(w.id))
                                );
                            });
                            if (!i.captures.length && !hasEntries) {
                                values.set(i.out.id, () => zero(id));
                                continue;
                            }
                            if (!i.captures.length) {
                                expr = () => go`${type(id)}{environment: nil${entriesOf()}}`;
                                break;
                            }
                            expr = () =>
                                go`${type(id)}{environment: &${type(callable.environment)}{${joinCode(
                                    i.captures.map(
                                        (c, n) =>
                                            go`capture${n}: ${packed.get(c.value) ?? value(c.value)}`,
                                    ),
                                    ', ',
                                )} }${entriesOf()}}`;
                            break;
                        }
                        case 'native':
                        case 'invoke': {
                            const calleeId = () =>
                                i.op === 'invoke'
                                    ? i.callee
                                    : unsupported('Native has no callable value');
                            const w = program.wrappers.find((w) => w.id === i.wrapper)!;
                            const native = nativeCallOperation(i, w);
                            const abi = program.abis.find((a) => a.id === i.abi)!;
                            const isLens = layout(id).fields.some((f) => f.name === 'restore');
                            const adapters: { finish: (body: Statement[]) => void }[] = [];
                            // Lenses end like nested scopes, the last argument first.
                            const finishAdapters = (body: Statement[]) =>
                                borrowedCompletionOrder(adapters).forEach((a) => a.finish(body));
                            if (i.detached) {
                                if (layout(id).kind !== 'unit')
                                    return unsupported('A spawned task must return ()');
                                // The task value is read here, on the spawning task; only the call
                                // happens on the new one. A direct call of code with no captures
                                // reads nothing, and Go allows no unused local.
                                const task = fresh(),
                                    callee = operands.get(calleeId())!,
                                    at: Statement[] = [];
                                body.push(at);
                                let materialized = false;
                                operands.set(calleeId(), () => {
                                    if (!materialized) {
                                        materialized = true;
                                        declare(
                                            outputLayouts.get(calleeId())!,
                                            code(callee),
                                            at,
                                            task,
                                        );
                                    }
                                    return task;
                                });
                            }
                            // These registered natives have no observable effect in Go.
                            // User functions and indirect calls remain effectful, including
                            // traps, even when their returned value has no consumer.
                            if (
                                w?.kind === 'native' &&
                                [
                                    ...infixImports,
                                    '%',
                                    '~-',
                                    'toFloat',
                                    'charCode',
                                    'not',
                                    'heapsize',
                                    'charList',
                                    '[::]',
                                    '[:push:]',
                                ].includes(
                                    requireImport(
                                        runtimeDefinition(program.semantic.program, w.definition),
                                        'go',
                                    ).name,
                                ) &&
                                // Dividing an Int can panic.
                                !(
                                    ['/', '%'].includes(
                                        requireImport(
                                            runtimeDefinition(
                                                program.semantic.program,
                                                w.definition,
                                            ),
                                            'go',
                                        ).name,
                                    ) && isIntegerStorage(layout(nativeParameters(w)[0]!).kind)
                                )
                            ) {
                                values.set(
                                    i.out.id,
                                    defer(
                                        id,
                                        (at) => {
                                            const args = i.args.map((v) => {
                                                const expr = value(v);
                                                return constants.has(String(expr))
                                                    ? declare(outputLayouts.get(v)!, expr, at)
                                                    : expr;
                                            });
                                            return (
                                                simpleNative(
                                                    requireImport(
                                                        runtimeDefinition(
                                                            program.semantic.program,
                                                            w.definition,
                                                        ),
                                                        'go',
                                                    ).name,
                                                    args,
                                                    id,
                                                    nativeParameters(w),
                                                ) ??
                                                unsupported(goText`Native import ${w.definition}`)
                                            );
                                        },
                                        body,
                                        name,
                                        true,
                                        !hinted,
                                    ).expression,
                                );
                                continue;
                            }
                            let args: Expr[] = [];
                            let duplicate: Data | undefined;
                            if (native?.name === 'dup') {
                                const lens = lenses.get(i.args[0]!)!;
                                duplicate = copyRead(
                                    storage.get(lens.view),
                                    id,
                                    body,
                                    name,
                                    !!i.share,
                                );
                                expr = () => read(duplicate!, id);
                                adapters.push({ finish: lens.finish });
                            } else if (native?.name === 'size') {
                                const lens = lenses.get(i.args[0]!)!,
                                    vector = endpoint(outputLayouts.get(i.args[0]!)!, 'read');
                                // The local exists only if something reads it: Go rejects unused
                                // locals, and an unused length has no effect to preserve.
                                // The read happens here, where the view has its current contents.
                                const length = go`int64(len(${read(storage.get(lens.view), vector)}))`;
                                const at: Statement[] = [];
                                body.push(at);
                                let materialized = false;
                                values.set(i.out.id, () => {
                                    if (!materialized) {
                                        materialized = true;
                                        at.push(
                                            locals.declaration(name, type(id), length, {
                                                pure: true,
                                            }),
                                        );
                                    }
                                    return name;
                                });
                                lens.finish(body);
                                continue;
                            } else if (native?.name === 'swapElements' && !abi.error) {
                                const lens = lenses.get(i.args[2]!)!,
                                    vector = endpoint(outputLayouts.get(i.args[2]!)!, 'read');
                                body.push(
                                    go`${swapElements(vector)}(${read(storage.get(lens.view), vector)}, ${value(i.args[0]!)}, ${value(i.args[1]!)})`,
                                );
                                values.set(i.out.id, () => zero(id));
                                lens.finish(body);
                                continue;
                            } else if (native?.name === 'writeBytes' && !abi.error) {
                                const lens = lenses.get(i.args[1]!)!,
                                    vector = endpoint(outputLayouts.get(i.args[1]!)!, 'read');
                                body.push(
                                    go`${writeBytes(vector)}(${value(i.args[0]!)}, ${read(storage.get(lens.view), vector)})`,
                                );
                                values.set(i.out.id, () => zero(id));
                                lens.finish(body);
                                continue;
                            } else if (native?.name === 'slice' && !abi.error) {
                                // The view is a slice of its own over the parent's array, so
                                // writes through it need no write-back.
                                const parent = lenses.get(i.args[2]!)!,
                                    vector = endpoint(outputLayouts.get(i.args[2]!)!, 'read');
                                const original = fresh(),
                                    header = fresh(),
                                    at = fresh();
                                body.push(
                                    locals.declaration(
                                        original,
                                        type(vector),
                                        go`${vectorSlice(vector)}(${read(storage.get(parent.view), vector)}, ${value(i.args[0]!)}, ${value(i.args[1]!)})`,
                                    ),
                                    locals.declaration(header, type(vector), original),
                                    locals.declaration(
                                        at,
                                        goText`*${type(vector)}`,
                                        locals.address(header),
                                    ),
                                );
                                const view = storage.own({
                                    expression: go`*${at}`,
                                    layout: vector,
                                    address: at,
                                });
                                lenses.set(i.out.id, {
                                    view,
                                    finish: (body) => {
                                        const d = storage.get(view);
                                        if (Array.isArray(d) || !same(d.address, at))
                                            body.push(go`*${at} = ${read(d, vector)}`);
                                        body.push(
                                            go`${vectorUnsliced(vector)}(*${at}, ${original})`,
                                        );
                                        parent.finish(body);
                                    },
                                });
                                continue;
                            } else if (native?.name === '[]' && !abi.error) {
                                // The element lives in the slice's backing array, so writing
                                // through its address updates the vector in place.
                                const parent = lenses.get(i.args[1]!)!,
                                    vector = endpoint(outputLayouts.get(i.args[1]!)!, 'read'),
                                    item = element(vector);
                                const at = fresh();
                                body.push(
                                    locals.declaration(
                                        at,
                                        goText`*${type(item)}`,
                                        go`${vectorAt(vector)}(${read(storage.get(parent.view), vector)}, ${value(i.args[0]!)})`,
                                    ),
                                );
                                const view = storage.own({
                                    expression: go`*${at}`,
                                    layout: item,
                                    address: at,
                                });
                                lenses.set(i.out.id, {
                                    view,
                                    finish: (body) => {
                                        const d = storage.get(view);
                                        // Restoring the element's own live contents changes nothing.
                                        if (Array.isArray(d) || !same(d.address, at))
                                            body.push(go`*${at} = ${read(d, item)}`);
                                        parent.finish(body);
                                    },
                                });
                                continue;
                            } else if (native?.name === 'fst') {
                                const parent = lenses.get(i.args[0]!)!;
                                lenses.set(i.out.id, {
                                    view: storage.project(parent.view, [0]),
                                    finish: parent.finish,
                                });
                                continue;
                            } else {
                                args = i.args.map((v, n) => {
                                    if (!lenses.has(v)) return value(v);
                                    if (
                                        i.op === 'native'
                                            ? i.instance.type.tag === 'fn' &&
                                              i.instance.type.args[n]?.tag === 'flow' &&
                                              !!i.instance.type.args[n]?.owned
                                            : movesArgument(calleeId(), n)
                                    )
                                        // The callee ends it: hand over its whole restoration and
                                        // run nothing here after the call.
                                        return closureLens(
                                            lenses.get(v)!,
                                            abi.arguments[n]!,
                                            body,
                                            false,
                                        );
                                    const a = adapt(
                                        lenses.get(v)!,
                                        abi.arguments[n]!,
                                        isLens,
                                        body,
                                    );
                                    adapters.push(a);
                                    return a.expression;
                                });
                                if (
                                    i.field !== undefined ||
                                    w?.kind === 'invoke' ||
                                    w?.kind === 'adapt-lens-result'
                                ) {
                                    // A direct call invokes its known member's wrapper itself.
                                    const direct =
                                        i.field !== undefined
                                            ? undefined
                                            : w.kind === 'invoke'
                                              ? codes.get(w.code)
                                              : (use(String(resultAdapters.get(w.id))) ??
                                                unsupported(goText`Direct ${w.kind} call`));
                                    expr =
                                        direct && w.kind === 'invoke'
                                            ? callCode(
                                                  w.code,
                                                  () => dot(value(calleeId()), 'environment'),
                                                  args,
                                              )
                                            : direct
                                              ? go`${direct}(${wrapperUsesEnvironment(w.id) ? dot(value(calleeId()), 'environment') : 'nil'}${joinCode(
                                                    args.map((a) => go`, ${a}`),
                                                    '',
                                                )})`
                                              : go`${dot(value(calleeId()), i.field!)}(${dot(value(calleeId()), 'environment')}${joinCode(
                                                    args.map((a) => go`, ${a}`),
                                                    '',
                                                )})`;
                                } else if (w?.kind === 'host') {
                                    expr = go`${use(nativeCodes.get(w.id)!)}(nil${joinCode(
                                        args.map((a) => go`, ${a}`),
                                        '',
                                    )})`;
                                } else if (w?.kind === 'native') {
                                    expr = abi.error
                                        ? go`${use(nativeCodes.get(w.id)!)}(nil${joinCode(
                                              args.map((a) => go`, ${a}`),
                                              '',
                                          )})`
                                        : (simpleNative(
                                              requireImport(
                                                  runtimeDefinition(
                                                      program.semantic.program,
                                                      w.definition,
                                                  ),
                                                  'go',
                                              ).name,
                                              args,
                                              id,
                                              nativeParameters(w),
                                          ) ?? unsupported(goText`Native import ${w.definition}`));
                                } else {
                                    return unsupported(goText`Wrapper kind ${w?.kind}`);
                                }
                            }
                            if (abi.error && !i.detached) {
                                // Names of their own: the local passes see only the call's operands.
                                const raised = goText`raised${raisedCounter++}`;
                                const call = code(expr);
                                // Select the result binding when its IR consumer requests it.
                                // The call itself always runs here, before cleanup and routing.
                                const invocation: Statement[] = [];
                                const resultName = locals.reference(goText`${raised}_value`);
                                let selected = isLens;
                                const bindResult = (needed: boolean) => {
                                    selected = needed;
                                    invocation[0] = locals.format(
                                        (call) =>
                                            `${selected ? resultName : '_'}, ${raised}_error, ${raised}_failed := ${call}`,
                                        call,
                                    );
                                };
                                checkedResults.push({ name: resultName, bind: bindResult });
                                bindResult(isLens);
                                body.push(invocation);
                                const failure: Statement[] = [];
                                body.push({ head: goText`if ${raised}_failed`, body: failure });
                                // The callee left its lenses as a return would, so what follows a
                                // return follows here too.
                                leave(
                                    goText`${raised}_error`,
                                    abi.error,
                                    i.unwind ?? [],
                                    failure,
                                    finishAdapters,
                                    !!i.uncaught,
                                );
                                if (isLens) {
                                    declare(id, goText`${raised}_value`, body, name);
                                    values.set(i.out.id, name);
                                } else if (layout(id).kind !== 'unit') {
                                    // A local only if something reads it: Go allows none unused.
                                    const at: Statement[] = [];
                                    body.push(at);
                                    let materialized = false;
                                    values.set(i.out.id, () => {
                                        if (!materialized) {
                                            bindResult(true);
                                            at.push(
                                                locals.declaration(
                                                    name,
                                                    type(id),
                                                    goText`${raised}_value`,
                                                    { pure: true },
                                                ),
                                            );
                                            materialized = true;
                                        }
                                        return name;
                                    });
                                } else values.set(i.out.id, () => zero(id));
                            } else if (duplicate) {
                                dataValues.set(i.out.id, duplicate);
                                values.set(i.out.id, () => read(duplicate!, id));
                            } else if (isLens) {
                                declare(id, code(expr), body, name);
                                values.set(i.out.id, name);
                            } else {
                                // Calls execute even when their result is discarded. Only
                                // introduce a result local if a later IR consumer asks for it.
                                const call = code(expr);
                                if (i.detached) {
                                    body.push(go`go func() { ${call} }()`);
                                    values.set(i.out.id, () => zero(id));
                                    finishAdapters(body);
                                    continue;
                                }
                                const at: Statement[] = [call];
                                body.push(at);
                                let materialized = false;
                                values.set(
                                    i.out.id,
                                    layout(id).kind === 'unit'
                                        ? zero(id)
                                        : () => {
                                              if (!materialized) {
                                                  at[0] = locals.declaration(name, type(id), call);
                                                  materialized = true;
                                              }
                                              return name;
                                          },
                                );
                            }
                            if (isLens) {
                                const rest = (body: Statement[]) => finishAdapters(body);
                                lenses.set(i.out.id, {
                                    ...runtimeLens(name, id, rest),
                                    forwarded: { expression: name, rest },
                                });
                            } else {
                                finishAdapters(body);
                            }
                            continue;
                        }
                        case 'throw': {
                            // Taken before anything on the way out can write where it came from.
                            const from = outputLayouts.get(i.value)!,
                                thrown = fresh();
                            if (layout(from).kind === 'unit') {
                                // There are no values of an empty union, so this never runs.
                                body.push('panic("unreachable")');
                            } else {
                                body.push(locals.declaration(thrown, type(from), value(i.value)));
                                locals.mutable(thrown);
                                leave(thrown, from, i.unwind, body, undefined, !!i.uncaught);
                            }
                            values.set(i.out.id, () => zero(id));
                            continue;
                        }
                        case 'try': {
                            const caught = i.caught.layout;
                            const handler: Handler = {
                                label: goText`caught${raisedCounter++}`,
                                error: fresh(),
                                failed: fresh(),
                                layout: caught,
                                forwarding: i.forwarding,
                                edges: [],
                            };
                            /** Declared here, so both sides of the join can assign them. */
                            const declarations: Statement[] = [
                                locals.declaration(handler.error, type(caught), zero(caught)),
                                locals.declaration(handler.failed, 'bool', 'false'),
                                // Nothing may read the error, as under `catch { _ -> ... }`.
                                go`_ = ${handler.error}`,
                            ];
                            locals.mutable(handler.error);
                            locals.mutable(handler.failed);
                            body.push(declarations);
                            const before = storage.snapshot(),
                                entering = [loans, held].map((map) => new Map(map));
                            const restoreLenses = (to: Map<string, Lens>[]) =>
                                [loans, held].forEach((map, n) => {
                                    map.clear();
                                    to[n]!.forEach((lens, key) => map.set(key, lens));
                                });
                            /** A side of the `try`: what it does, then how it leaves. */
                            const side = (lowered: ConcreteBlock) => {
                                const nested: Statement[] = [];
                                const result = block(lowered, nested);
                                const data = lowered.diverges
                                    ? undefined
                                    : (dataValues.get(lowered.result) ?? {
                                          expression: result,
                                          layout: id,
                                          key: fresh(),
                                      });
                                return {
                                    nested,
                                    data,
                                    state: storage.snapshot(),
                                    lenses: [loans, held].map((map) => new Map(map)),
                                    reaches: !lowered.diverges,
                                };
                            };
                            handlers.push(handler);
                            const succeeded = side(i.body);
                            handlers.pop();
                            if (!handler.edges.length) {
                                // No checked edge reaches this handler. Keep the successful
                                // body's storage state and skip the unreachable handler before
                                // it can request declarations or callable/conversion helpers.
                                declarations.length = 0;
                                body.push(succeeded.nested);
                                if (succeeded.data) {
                                    dataValues.set(i.out.id, succeeded.data);
                                    values.set(i.out.id, () => read(succeeded.data!, id));
                                } else values.set(i.out.id, () => zero(id));
                                continue;
                            }
                            // The handler starts from whatever its ways in leave.
                            storage.reset(before);
                            const arrivals = handler.edges;
                            if (arrivals.length) {
                                forgetGone(arrivals, entering);
                                storage.reset(before);
                                joinStorage(arrivals, before, declarations, undefined, true);
                            }
                            restoreLenses(arrivals[0]?.lenses ?? entering);
                            for (const map of [loans, held])
                                for (const key of [...map.keys()])
                                    if (!entering.some((was) => was.has(key))) map.delete(key);
                            values.set(i.caught.id, handler.error);
                            const handled = side(i.handler);
                            const reaching = [succeeded, handled].filter((v) => v.reaches);
                            forgetGone(reaching, entering);
                            const result = reaching.length
                                ? phi(
                                      id,
                                      reaching.map((v) => ({ data: v.data!, body: v.nested })),
                                      declarations,
                                  )
                                : undefined;
                            storage.reset(before);
                            if (reaching.length) {
                                joinStorage(reaching, before, declarations, undefined, true);
                                restoreLenses(reaching[0]!.lenses);
                            }
                            // A label nothing breaks to is an error in Go.
                            body.push(
                                {
                                    head: arrivals.length ? goText`${handler.label}: for` : 'for',
                                    body: [
                                        succeeded.nested,
                                        ...(succeeded.reaches
                                            ? [
                                                  arrivals.length
                                                      ? goText`break ${handler.label}`
                                                      : 'break',
                                              ]
                                            : []),
                                    ],
                                },
                                {
                                    kind: 'if',
                                    arms: [{ condition: handler.failed, body: handled.nested }],
                                },
                            );
                            if (result) {
                                dataValues.set(i.out.id, result);
                                values.set(i.out.id, () => read(result, id));
                            } else values.set(i.out.id, () => zero(id));
                            continue;
                        }
                        case 'aslens': {
                            const view = storage.own(datum(i.initial));
                            places.set(i.backing, view);
                            lenses.set(i.out.id, {
                                view,
                                finish: (output) => {
                                    block(i.cleanup, output);
                                },
                            });
                            continue;
                        }
                        case 'case':
                        case 'case-focus': {
                            /** What the arms are chosen by, and its layout. */
                            let subject: () => Data, subjectLayout: string;
                            if (i.op === 'case') {
                                subject = () => datum(i.value);
                                subjectLayout = outputLayouts.get(i.value)!;
                            } else {
                                const owner = storage.get(lenses.get(i.value)!.view);
                                subjectLayout = endpoint(outputLayouts.get(i.value)!, 'read');
                                const held =
                                    !Array.isArray(owner) && owner.scattered
                                        ? owner
                                        : snapshot(owner, subjectLayout, body);
                                subject = () => held;
                            }
                            /** Bind what the arm's pattern names, as the arm starts. */
                            const select = (arm: (typeof i.cases)[number], nested: Statement[]) => {
                                if ('place' in arm)
                                    return enterFocus(i.value, arm, subject(), nested);
                                bind(arm.pattern, datum(i.value), nested);
                            };
                            if (i.lensJoin) {
                                const before = storage.snapshot();
                                const selected = fresh();
                                const input = endpoint(id, 'read');
                                const focusInputs: { data: Data; body: Statement[] }[] = [];
                                const joined = storage.own(phi(input, focusInputs, body));
                                const normalize = (
                                    actions: (typeof i.cases)[number]['setup'],
                                    output: Statement[],
                                ) =>
                                    actions?.forEach((a) => {
                                        if (a.kind !== 'drop-place')
                                            return unsupported('Invalid branch normalization');

                                        storage.put(ref(a.slot), {
                                            ...unitLeaf,
                                            layout: unit.id,
                                        });
                                    });
                                const merge = (
                                    arms: {
                                        nested: Statement[];
                                        state: Map<import('./storage.ts').Cell, Data>;
                                    }[],
                                    into: Statement[],
                                ) => {
                                    // Even one selected arm is a C scope: changed versions must
                                    // be materialized outside it before later restoration uses them.
                                    const join = (data: Data[], previous?: Data): Data => {
                                        if (
                                            data.every(
                                                (d) =>
                                                    JSON.stringify(d) === JSON.stringify(data[0]),
                                            ) &&
                                            (arms.length > 1 ||
                                                JSON.stringify(data[0]) ===
                                                    JSON.stringify(previous) ||
                                                // Live storage that outlives the frame needs no copy out of the arm.
                                                (!Array.isArray(data[0]) && data[0]!.heap))
                                        )
                                            return data[0]!;
                                        const first = data[0]!;
                                        if (
                                            !Array.isArray(first) &&
                                            data.every(
                                                (d) =>
                                                    !Array.isArray(d) && d.layout === first.layout,
                                            )
                                        ) {
                                            return phi(
                                                first.layout,
                                                arms.map((arm, n) => ({
                                                    data: data[n]!,
                                                    body: arm.nested,
                                                })),
                                                into,
                                            );
                                        }
                                        const parts = data.map((d) => storage.parts(d));
                                        if (
                                            !parts[0]?.length ||
                                            parts.some((p) => p.length !== parts[0]!.length)
                                        )
                                            return unsupported(
                                                'Branch owner storage requires an adapter',
                                            );
                                        return parts[0].map((_, n) =>
                                            join(
                                                parts.map((p) => p[n]!),
                                                previous && storage.parts(previous)[n],
                                            ),
                                        );
                                    };
                                    before.forEach(
                                        (previous, cell) =>
                                            (cell.data = join(
                                                arms.map((a) => a.state.get(cell)!),
                                                previous,
                                            )),
                                    );
                                };
                                const arms = i.cases.map((arm, n) => {
                                    storage.reset(before);
                                    const nested: Statement[] = [];
                                    select(arm, nested);
                                    block(arm.body, nested);
                                    normalize(arm.setup, nested);
                                    const lens = lenses.get(arm.body.result)!;
                                    const forward = returned.has(i.out.id)
                                        ? forwardable(
                                              lens,
                                              arm,
                                              outputLayouts.get(arm.body.result)!,
                                          )
                                        : undefined;
                                    return {
                                        nested,
                                        state: storage.snapshot(),
                                        lens,
                                        arm,
                                        index: n,
                                        forward,
                                    };
                                });
                                let forwardedJoin: string | undefined;
                                if (arms.every((a) => a.forward !== undefined)) {
                                    // Every arm is a runtime lens that restores itself: the result is
                                    // whichever one ran, with no selector and no copied contents.
                                    forwardedJoin = fresh();
                                    body.push(
                                        locals.declaration(forwardedJoin, type(id), zero(id)),
                                    );
                                    locals.mutable(forwardedJoin);
                                    const enclosing = [...enclosingFinishes];
                                    arms.forEach((a) => {
                                        const plan = a.forward!;
                                        let struct: Expr;
                                        if (plan.kind === 'struct') struct = plan.expression!;
                                        else {
                                            storage.reset(a.state);
                                            const whole: Lens = {
                                                view: a.lens.view,
                                                finish: (output) => {
                                                    a.lens.finish(output);
                                                    for (let k = enclosing.length - 1; k >= 0; k--)
                                                        enclosing[k]!(output);
                                                },
                                            };
                                            struct = closureLens(whole, id, a.nested, true);
                                        }
                                        a.state = plan.after;
                                        a.nested.push(locals.assign(forwardedJoin!, struct));
                                    });
                                    enclosing.forEach((f) => consumed.add(f));
                                } else {
                                    body.push(locals.declaration(selected, 'int', '0'));
                                    arms.forEach((a) => {
                                        a.nested.push(locals.assign(selected, String(a.index)));
                                        storage.reset(a.state);
                                        focusInputs.push({
                                            data: storage.get(a.lens.view),
                                            body: a.nested,
                                        });
                                    });
                                }
                                storage.reset(before);
                                merge(arms, body);
                                emitMatch(
                                    i.cases.map((arm) => arm.pattern),
                                    subject(),
                                    subjectLayout,
                                    arms,
                                    body,
                                );
                                if (forwardedJoin) {
                                    lenses.set(i.out.id, {
                                        ...runtimeLens(forwardedJoin, id, noFinish),
                                        forwarded: { expression: forwardedJoin, rest: noFinish },
                                    });
                                    continue;
                                }
                                lenses.set(i.out.id, {
                                    view: joined,
                                    finish: (output) => {
                                        const current = storage.snapshot();
                                        const replacement = storage.get(joined);
                                        const restored = arms.map((arm) => {
                                            storage.reset(arm.state);
                                            before.forEach(
                                                (_, cell) => (cell.data = current.get(cell)!),
                                            );
                                            storage.put(arm.lens.view, replacement);
                                            const nested: Statement[] = [];
                                            arm.lens.finish(nested);
                                            normalize(arm.arm.restored, nested);
                                            return { nested, state: storage.snapshot() };
                                        });
                                        storage.reset(current);
                                        merge(restored, output);
                                        output.push({
                                            kind: 'if',
                                            arms: [
                                                ...restored.map((arm, n) => ({
                                                    condition: go`(${selected} == ${n})`,
                                                    body: arm.nested,
                                                })),
                                                { body: ['panic("unmatched case")'] },
                                            ],
                                        });
                                    },
                                });
                                continue;
                            }
                            const resultInputs: { data: Data; body: Statement[] }[] = [];
                            const group: JoinGroup = { boundary: [] };
                            const joinedData = phi(id, resultInputs, body);
                            const before = storage.snapshot();
                            // Each arm starts with the same lenses, and ends or moves on its own.
                            const pending = [loans, held].map((map) => ({
                                map,
                                entries: [...map],
                                gone: new Set<string>(),
                            }));
                            const arms = i.cases.map((arm, armIndex) => {
                                storage.reset(before);
                                for (const p of pending) {
                                    p.map.clear();
                                    p.entries.forEach(([key, lens]) => p.map.set(key, lens));
                                }
                                const nested: Statement[] = [];
                                select(arm, nested);
                                const result = block(arm.body, nested);
                                // An arm that always throws says nothing about what follows.
                                if (!arm.body.diverges) {
                                    resultInputs.push({
                                        data: dataValues.get(arm.body.result) ?? {
                                            expression: result,
                                            layout: id,
                                            key: fresh(),
                                        },
                                        body: nested,
                                    });
                                    for (const p of pending)
                                        for (const [key] of p.entries)
                                            if (!p.map.has(key)) p.gone.add(key);
                                }
                                return {
                                    nested,
                                    state: storage.snapshot(),
                                    diverges: !!arm.body.diverges,
                                };
                            });
                            const joining = arms.filter((arm) => !arm.diverges);
                            // A lens that ended or moved leaves nothing to join. Its new holder may
                            // be writing its storage, so no arm may be left reading it.
                            for (const p of pending)
                                for (const [key, lens] of p.entries) {
                                    if (!p.gone.has(key)) continue;
                                    p.map.delete(key);
                                    for (const arm of joining) {
                                        storage.reset(arm.state);
                                        storage.put(lens.view, {
                                            ...unitLeaf,
                                            layout: unit.id,
                                        });
                                        arm.state = storage.snapshot();
                                    }
                                }
                            storage.reset(before);
                            if (joining.length) joinStorage(joining, before, body, group);
                            body.push(group.boundary);
                            emitMatch(
                                i.cases.map((arm) => arm.pattern),
                                subject(),
                                subjectLayout,
                                arms,
                                group.boundary,
                            );
                            if (joining.length) {
                                dataValues.set(i.out.id, joinedData);
                                values.set(i.out.id, () => read(joinedData, id));
                            } else values.set(i.out.id, () => zero(id));
                            continue;
                        }
                        default:
                            return unsupported(
                                goText`Unknown operation ${(i as { op: string }).op}`,
                            );
                    }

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
