import { givesReadOnly } from '@/src/backend/lowering-frame.ts';
import type { Expr } from '@/src/backend/imperative/code.ts';
import type { ConcreteProgram, ConcreteWrapper } from '@/src/concrete-ir/concrete-ir.ts';
import {
    isHashCollectionNative,
    isStringBuilderNative,
    requireImport,
} from '@/src/runtime-imports.ts';
import { runtimeDefinition } from '@/src/runtime-services.ts';
import { addHostWrapper, type BoundaryMarshal } from '../boundary-marshal.ts';
import { printGoStatements, type Statement } from '../syntax.ts';
import { goText } from './code.ts';
import { unsupported, type Layouts } from './layouts.ts';
import type { GoLowering } from './module.ts';
import { addNativeWrapper } from './native-wrappers.ts';
import { addHostedOperation } from './reference-operations.ts';
import { flush, readLens, sumWriteBack } from './storage.ts';

/** The function of each `invoke` wrapper that callable records hold: see `Names.callables`. */
export function addCallables(low: GoLowering): void {
    const { callables, returns, taskParameters, type } = low.names;
    const { callCode, go, joinCode } = low.code;
    for (const w of low.layouts.program.wrappers) {
        const name = callables.get(w.id);
        if (w.kind !== 'invoke' || name === undefined) continue;
        const abi = low.layouts.abi(w.abi);
        low.registry.addHelper(name, () => {
            const parameters = [
                '_ any',
                ...taskParameters(abi),
                ...abi.arguments.map((id, n) => go`arg${n} ${type(id)}`),
            ];
            return {
                signature: goText`func ${name}(${joinCode(parameters, ', ')}) ${returns(abi)}`,
                body: [
                    go`return ${callCode(
                        w.code,
                        () => 'nil',
                        () => 'task',
                        abi.arguments.map((_, n) => go`arg${n}`),
                    )}`,
                ],
            };
        });
    }
}

/** Whether a native that cannot throw is a function even where it is called directly. */
export const hasOwnFunction = (name: string): boolean =>
    isHashCollectionNative(name) || isStringBuilderNative(name);

/**
 * The native wrappers that need a function. Native values fill their type's ABI entries; direct
 * intrinsics retain the explicit storage lowering of `lowerCall`.
 */
const nativeEntries = (program: ConcreteProgram): Set<string | undefined> =>
    new Set([
        ...program.wrappers
            .filter(
                (w) =>
                    w.kind === 'native' &&
                    (program.abis.find((a) => a.id === w.abi)?.error ||
                        hasOwnFunction(
                            requireImport(
                                runtimeDefinition(program.semantic.program, w.definition),
                                'go',
                            ).name,
                        )),
            )
            .map((w) => w.id),
        ...program.callables
            .filter((c) => c.descriptor.kind === 'native')
            .flatMap((c) => c.entries.map((e) => e.wrapper)),
        // Result normalization calls its native source directly.
        ...program.wrappers.flatMap((w) => ('source' in w ? [w.source] : [])),
    ]);

/** The functions of the native and host wrappers, numbered together in program order. */
export function addNativeWrappers(low: GoLowering, marshal: BoundaryMarshal | undefined): void {
    const { program } = low.layouts;
    const entries = nativeEntries(program);
    for (const w of program.wrappers)
        if (w.kind === 'native' && entries.has(w.id)) addNativeWrapper(low, w);
        else if (w.kind === 'host' && marshal) addHostWrapper(low, marshal, w);
        else if (w.kind === 'host' && low.reference) addHostedOperation(low, low.reference, w);
}

/**
 * The functions that give a lens the layout its caller expects: the source's result, with a copy
 * of what it reads, and a function that restores the source when the lens ends.
 */
export function addResultAdapters(low: GoLowering): void {
    for (const w of low.layouts.program.wrappers)
        if (w.kind === 'adapt-lens-result') addResultAdapter(low, w);
}

function addResultAdapter(
    low: GoLowering,
    w: Extract<ConcreteWrapper, { kind: 'adapt-lens-result' }>,
): void {
    const { abi: abiOf, endpoint, layout, program } = low.layouts;
    const { codes, natives, resultAdapters, returns, taskParameters, type, use } = low.names;
    const { callCode, go, joinCode, returning, zero } = low.code;
    const abi = abiOf(w.abi);
    const source = program.wrappers.find((s) => s.id === w.source)!;
    if (source.kind !== 'invoke' && source.kind !== 'native')
        return unsupported('Result adapter requires a concrete body or native import');
    const raw = abiOf(source.abi);
    const adapter = resultAdapters.get(w.id)!;
    low.registry.addHelper(adapter, () => {
        const sourceCode = use(
            source.kind === 'invoke' ? codes.get(source.code)! : natives.get(source.id)!,
        );
        const task = taskParameters(abi);
        const parameters = [
            'environment any',
            ...task,
            ...abi.arguments.map((id, n) => go`arg${n} ${type(id)}`),
        ];
        const signature = goText`func ${adapter}(${joinCode(parameters, ', ')}) ${returns(abi)}`;
        const input = endpoint(abi.result, 'read'),
            replacement = endpoint(abi.result, 'replacement');
        const separate = layout(abi.result).fields.some((f) => f.name === 'replacement');
        // What a read-only lens is of may be shared, so nothing is written there.
        const restore = restoreSource(
            low,
            raw.result,
            replacement,
            !givesReadOnly(program, source.id),
        );
        const given = abi.arguments.map((_, n) => go`arg${n}`);
        const call =
            source.kind === 'invoke'
                ? callCode(
                      source.code,
                      () => 'environment',
                      () => 'task',
                      given,
                  )
                : go`${sourceCode}(${joinCode(['environment', ...(task.length ? ['task'] : []), ...given], ', ')})`;
        return {
            signature,
            body: [
                go`${abi.error ? 'result, thrown, failed' : 'result'} := ${call}`,
                ...(abi.error
                    ? [{ head: 'if failed', body: [go`return ${zero(abi.result)}, thrown, true`] }]
                    : []),
                go`focus := ${readLens(low, 'result', raw.result, input)}`,
                ...(separate ? [go`var write ${type(replacement)}`] : []),
                go`return ${returning(abi, go`${type(abi.result)}{read: &focus${separate ? ', replacement: &write' : ''}, restore: ${restore}}`)}`,
            ],
        };
    });
}

/** The function that ends the source's lens in `result` with its final value in `replacement`. */
function restoreSource(
    low: GoLowering,
    source: string,
    replacement: string,
    writes: boolean,
): Expr {
    const { sumParts, unit } = low.layouts;
    const { type } = low.names;
    const { go, joinCode, zero } = low.code;
    const fallback: Statement[] = [];
    if (writes && sumParts(source)) sumWriteBack(low, 'result', source, 'replacement', fallback);
    else if (writes)
        flush(low, 'result', source, { expression: 'replacement', layout: replacement }, fallback);
    const body: Statement[] = [
        {
            head: 'if result.restore != nil',
            body: ['result.restore(result.context, replacement)'],
        },
        ...(fallback.length ? [{ head: 'else', body: fallback }] : []),
        go`return ${zero(unit.id)}`,
    ];
    return go`func(_ any, replacement ${type(replacement)}) ${type(unit.id)} {\n${joinCode(printGoStatements(body, 1), '\n')}\n}`;
}

/**
 * What runs when wrapper `id` is called. Go counts no references, so a wrapper that settles who
 * drops an argument has nothing to do, and its source is called instead.
 */
export function calledWrapper(program: ConcreteProgram, id?: string): ConcreteWrapper | undefined {
    const w = program.wrappers.find((w) => w.id === id);
    return w?.kind === 'adapt-borrows' ? calledWrapper(program, w.source) : w;
}

/** Whether a directly called wrapper reads its environment: only captured code does. */
export function takesEnvironment(layouts: Layouts, id: string): boolean {
    const w = layouts.program.wrappers.find((w) => w.id === id)!;
    return w.kind === 'invoke'
        ? layouts.usesEnvironment(w.code)
        : w.kind === 'adapt-lens-result'
          ? takesEnvironment(layouts, w.source)
          : false;
}
