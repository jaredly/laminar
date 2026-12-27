import { givesReadOnly } from '@/src/backend/lowering-frame.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import type { ConcreteProgram, ConcreteWrapper } from '@/src/concrete-ir/concrete-ir.ts';
import { addHostWrapper, type BoundaryMarshal } from '../boundary-marshal.ts';
import type { Statement } from '../syntax.ts';
import { cText } from './code.ts';
import { unsupported, type Layouts } from './layouts.ts';
import type { CLowering } from './module.ts';
import { addNativeWrapper } from './native-wrappers.ts';
import { drop, shareValue } from './ownership.ts';
import { flush, readLens, sumWriteBack } from './storage.ts';

/** The function of each dispose wrapper, which gives up one hold on a closure's environment. */
export function addDisposers(low: CLowering): void {
    const { program, unit } = low.layouts;
    const { disposers, refs, type, use } = low.names;
    const { cc, zero } = low.code;
    const { declarations, helpers } = low.registry;
    for (const w of program.wrappers) {
        if (w.kind !== 'dispose' || !w.captures.length) continue;
        const name = disposers.get(w.id)!;
        refs.within(name, () => {
            const signature = cText`${type(unit.id)} ${name}(void *environment)`;
            declarations.push(new Declaration(name, signature + ';'));
            const body: Statement[] = [cc`${type(w.environment)} *captured = environment;`];
            // The environment may be shared: only its last holder drops what it captured.
            const drops: Statement[] = [];
            w.captures.forEach((id, i) =>
                drop(low, { expression: cc`captured->capture${i}`, layout: id }, drops),
            );
            if (drops.length)
                body.push({ head: cc`if (${use('unique_context')}(captured))`, body: drops });
            body.push(cc`${use('release_context')}(captured);`, cc`return ${zero(unit.id)};`);
            helpers.push({ name, signature, body });
        });
    }
}

/**
 * The native wrappers that need a function. Native values fill their type's ABI entries; direct
 * intrinsics retain the explicit storage lowering of `lowerCall`.
 */
const nativeEntries = (program: ConcreteProgram): Set<string | undefined> =>
    new Set([
        ...program.wrappers
            .filter((w) => w.kind === 'native' && program.abis.find((a) => a.id === w.abi)?.error)
            .map((w) => w.id),
        ...program.callables
            .filter((c) => c.descriptor.kind === 'native')
            .flatMap((c) => c.entries.map((e) => e.wrapper)),
        // An adapter calls its native source directly.
        ...program.wrappers.flatMap((w) =>
            'source' in w && program.wrappers.some((x) => x.id === w.source && x.kind === 'native')
                ? [w.source]
                : [],
        ),
    ]);

/** The functions of the native and host wrappers, numbered together in program order. */
export function addNativeWrappers(low: CLowering, marshal: BoundaryMarshal | undefined): void {
    const { program } = low.layouts;
    const entries = nativeEntries(program);
    for (const w of program.wrappers)
        if (w.kind === 'native' && entries.has(w.id)) addNativeWrapper(low, w);
        else if (w.kind === 'host' && marshal) addHostWrapper(low, marshal, w);
        else if (w.kind === 'host' && low.published) addMissingHost(low, w);
}

/** Stands in for a hosted operation that takes values unchanged, whose glue is not made yet. */
function addMissingHost(low: CLowering, w: Extract<ConcreteWrapper, { kind: 'host' }>): void {
    const { natives, refs, returns, type } = low.names;
    const abi = low.layouts.abi(w.abi);
    const name = `native${natives.size}`;
    natives.set(w.id, name);
    refs.within(name, () => {
        const signature = cText`${returns(abi)} ${name}(void *environment${abi.arguments.map((id, i) => cText`, ${type(id)} arg${i}`).join('')})`;
        low.registry.declarations.push(new Declaration(name, signature + ';'));
        const body: Statement[] = [
            '(void)environment;',
            ...abi.arguments.map((_, i) => `(void)arg${i};`),
            'lm_boundary_fail("host-fault", "hosted operations are not generated for this ABI yet");',
        ];
        low.registry.helpers.push({ name, signature, body });
    });
}

/**
 * The functions that give a lens the layout its caller expects: the source's result, in a context
 * with a copy of what it reads, and a function that restores the source when the lens ends.
 */
export function addResultAdapters(low: CLowering): void {
    for (const w of low.layouts.program.wrappers)
        if (w.kind === 'adapt-lens-result') addResultAdapter(low, w);
}

function addResultAdapter(
    low: CLowering,
    w: Extract<ConcreteWrapper, { kind: 'adapt-lens-result' }>,
): void {
    const { abi: abiOf, endpoint, layout, program, sumParts, unit } = low.layouts;
    const { codes, natives, refs, resultAdapters, returns, type, use } = low.names;
    const { cc, returning, zero } = low.code;
    const { auxTypes, declarations, helpers } = low.registry;
    const abi = abiOf(w.abi);
    const source = program.wrappers.find((source) => source.id === w.source)!;
    if (source.kind !== 'invoke' && source.kind !== 'native')
        return unsupported('Result adapter requires a concrete body or native import');
    const raw = abiOf(source.abi);
    const adapter = resultAdapters.get(w.id)!;
    const signature = refs.within(
        adapter,
        () =>
            cText`${returns(abi)} ${adapter}(void *environment${abi.arguments.map((id, n) => cText`, ${type(id)} arg${n}`).join('')})`,
    );
    declarations.push(new Declaration(adapter, signature + ';'));
    const context = `LensResult${adapter}`,
        restore = `restore_${adapter}`;
    const input = endpoint(abi.result, 'read'),
        replacement = endpoint(abi.result, 'replacement');
    const separate = layout(abi.result).fields.some((f) => f.name === 'replacement');
    auxTypes.push(
        new Declaration(
            context,
            refs.within(
                context,
                () =>
                    cText`typedef struct { ${type(raw.result)} source; ${type(input)} read; ${separate ? cc`${type(replacement)} write;` : ''} } ${context};`,
            ),
        ),
    );
    // The restoration function runs when the lens ends; it and its context
    // exist only because the adapter hands them out.
    refs.within(restore, () => {
        use(context);
        const restoreSignature = cText`${type(unit.id)} ${restore}(void *environment, ${type(replacement)} replacement)`;
        declarations.push(new Declaration(restore, restoreSignature + ';'));
        const fallback: Statement[] = [];
        // What a read-only lens is of may be shared, so nothing is written there.
        const writes = !givesReadOnly(program, source.id);
        if (writes && sumParts(raw.result))
            sumWriteBack(low, 'ctx->source', raw.result, 'replacement', fallback);
        else if (writes)
            flush(
                low,
                'ctx->source',
                raw.result,
                { expression: 'replacement', layout: replacement },
                fallback,
            );
        helpers.push({
            name: restore,
            signature: restoreSignature,
            body: [
                cc`${context} *ctx = environment;`,
                {
                    head: 'if (ctx->source.restore)',
                    body: ['ctx->source.restore(ctx->source.context, replacement);'],
                },
                ...(fallback.length ? [{ head: 'else', body: fallback }] : []),
                cc`${use('release_context')}(ctx);`,
                cc`return ${zero(unit.id)};`,
            ],
        });
    });
    refs.within(adapter, () => {
        use(context);
        use(restore);
        const sourceCode = use(
            source.kind === 'invoke' ? codes.get(source.code)! : natives.get(source.id)!,
        );
        helpers.push({
            name: adapter,
            signature,
            body: [
                ...(abi.error
                    ? [
                          cc`${returns(raw)} outcome = ${sourceCode}(environment${abi.arguments.map((_, n) => cc`, arg${n}`).join('')});`,
                          {
                              head: 'if (outcome.failed)',
                              body: [
                                  cc`return (${returns(abi)}){.failed = true, .as.error = outcome.as.error};`,
                              ],
                          },
                          cc`${type(raw.result)} result = outcome.as.ok;`,
                      ]
                    : [
                          cc`${type(raw.result)} result = ${sourceCode}(environment${abi.arguments.map((_, n) => cc`, arg${n}`).join('')});`,
                      ]),
                cc`${context} *ctx = ${use('allocate_context')}(sizeof *ctx);`,
                'ctx->source = result;',
                cc`ctx->read = ${readLens(low, 'ctx->source', raw.result, input)};`,
                cc`return ${returning(abi, cc`(${type(abi.result)}){.read=&ctx->read${separate ? ', .replacement=&ctx->write' : ''}, .restore=${restore}, .context=ctx}`)};`,
            ],
        });
    });
}

/**
 * The functions that stand between a caller and a source which disagree about what is borrowed:
 * each adds a reference to what the caller lends and the source keeps, and drops what the caller
 * gives and the source only borrows, whether it returned or threw.
 */
export function addBorrowAdapters(low: CLowering): void {
    const { borrowAdapters, refs, returns, type } = low.names;
    const { cc } = low.code;
    for (const w of low.layouts.program.wrappers) {
        if (w.kind !== 'adapt-borrows') continue;
        const abi = low.layouts.abi(w.abi);
        const name = borrowAdapters.get(w.id)!;
        refs.within(name, () => {
            const signature = cText`${returns(abi)} ${name}(void *environment${abi.arguments.map((id, n) => cText`, ${type(id)} arg${n}`).join('')})`;
            low.registry.declarations.push(new Declaration(name, signature + ';'));
            const argument = (n: number) => ({
                expression: cText`arg${n}`,
                layout: abi.arguments[n]!,
            });
            const args = abi.arguments.map((id, n) =>
                w.shared.includes(n) ? shareValue(low, `arg${n}`, id) : `arg${n}`,
            );
            const call = cc`${wrapperFunction(low, w.source)}(environment${args.map((a) => cc`, ${a}`).join('')})`;
            const drops: Statement[] = [];
            w.dropped.forEach((n) => drop(low, argument(n), drops));
            low.registry.helpers.push({
                name,
                signature,
                body: drops.length
                    ? [cc`${returns(abi)} outcome = ${call};`, ...drops, 'return outcome;']
                    : [cc`return ${call};`],
            });
        });
    }
}

/** Whether a directly called wrapper reads its environment: only captured code does. */
export function takesEnvironment(layouts: Layouts, id: string): boolean {
    const { program } = layouts;
    const w = program.wrappers.find((w) => w.id === id)!;
    return w.kind === 'invoke'
        ? program.code.find((c) => c.id === w.code)!.captures.length > 0
        : 'source' in w
          ? takesEnvironment(layouts, w.source)
          : false;
}

/** The function that a direct call of a wrapper calls. */
export function wrapperFunction(low: CLowering, id: string): string {
    const { program } = low.layouts;
    const { borrowAdapters, codes, natives, resultAdapters, use } = low.names;
    const w = program.wrappers.find((w) => w.id === id)!;
    return use(
        (w.kind === 'invoke' ? codes.get(w.code) : undefined) ??
            resultAdapters.get(id) ??
            borrowAdapters.get(id) ??
            natives.get(id) ??
            unsupported('Wrapper has no callable function'),
    );
}
