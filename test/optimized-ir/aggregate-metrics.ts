import { factsOf } from '@/src/optimized-ir/facts.ts';
import { programMetrics } from './fixtures.ts';
import { prepareProgram } from '@/src/optimized-ir/optimize.ts';
import { walkProgram } from '@/src/optimized-ir/walk.ts';
import type { TypedProgram } from '@/src/typed-ir/typed-ir.ts';

const bytes = (s: string) => Buffer.byteLength(s);
/** Text observations only, never used by optimization. Top-level declarations are
 * delimited by the emitters' column-zero declaration starts. Include separators
 * with the preceding declaration so category byte counts exactly partition code. */
export function decomposedMetrics(code: string, source: string) {
    const users = [...source.matchAll(/\bfn\s+(\w+)/g)].map((m) => m[1]!);
    const starts = [
        ...code.matchAll(
            /^(?:(?:export )?(?:function\*? |type |const |let )|func |typedef |struct |enum |(?:[A-Za-z_]\w*\s+\**)+[A-Za-z_]\w*\([^\n]*\)\s*\{)/gm,
        ),
    ].map((m) => m.index);
    const parts = [0, ...starts.filter((n) => n !== 0), code.length];
    const sections: Record<string, { bytes: number; declarations: number }> = {};
    const functions: { name: string; bytes: number; lines: number }[] = [];
    for (let i = 0; i + 1 < parts.length; i++) {
        const text = code.slice(parts[i], parts[i + 1]);
        const name =
            text.match(/^(?:(?:export )?function\*?\s+|func\s+)(\w+)/)?.[1] ??
            text.match(/^(?:[A-Za-z_]\w*\s+\**)+(\w+)\(/)?.[1];
        const category = /^(?:export )?type |^(?:typedef|struct|enum)\b/.test(text)
            ? 'types'
            : name && /^(?:main|startProgram|disposalCount)$/.test(name)
              ? 'entryAdapters'
              : name && /^print(?:_|[A-Z])/.test(name)
                ? 'resultPrinters'
                : name && /convertError|convert_error/.test(name)
                  ? 'errorConversions'
                  : name && /callable|^native\d/.test(name)
                    ? 'callableAdapters'
                    : name &&
                        (users.some(
                            (n) =>
                                name === n ||
                                name.endsWith('_' + n) ||
                                name.includes('_' + n + '_'),
                        ) ||
                            /^(?:entry|program|closure\d*)$/.test(name))
                      ? 'functions'
                      : 'abiAndRuntimeHelpers';
        const section = (sections[category] ??= { bytes: 0, declarations: 0 });
        section.bytes += bytes(text);
        section.declarations++;
        if (name)
            functions.push({ name, bytes: bytes(text), lines: text.trimEnd().split('\n').length });
    }
    const count = (r: RegExp) => [...code.matchAll(r)].length;
    return {
        ...programMetrics(code),
        bytes: bytes(code),
        sections,
        functions,
        observations: {
            focusCells: count(/const held(?:_\d+)? = rt\.cell[<(]/g),
            rebuilds: count(/rt\.scoped\(/g),
            copiedValues: count(/rt\.copy[<(]/g),
            pendingEntries: count(/pending\.push\(/g),
            catches: count(/\bcatch\s*\(/g),
            rethrows: count(/throw (?:error|caught)\w*\s*;/g),
            errorConversions: count(/\bconvert_?[Ee]rror\w*\(/g),
            callableAdapters: count(/\b\w*callable\w*\(/g),
        },
    };
}
export function aggregateIrMetrics(program: TypedProgram, optimize: boolean) {
    const prepared = prepareProgram(program, { optimize });
    const ops: Record<string, number> = {};
    let focusArms = 0,
        unwindSteps = 0;
    walkProgram(prepared.body, (i) => {
        ops[i.op] = (ops[i.op] ?? 0) + 1;
        if (i.op === 'case-focus') focusArms += i.cases.length;
        if ('unwind' in i) unwindSteps += i.unwind?.length ?? 0;
    });
    return {
        ops,
        focusArms,
        unwindSteps,
        checkedEdges: factsOf(prepared).checked.edges.length,
        checkedCleanupSteps: factsOf(prepared).checked.edges.reduce(
            (n, e) => n + e.cleanup.length,
            0,
        ),
        effectiveReleaseCleanupSteps: factsOf(prepared).checked.edges.reduce(
            (n, e) => n + (optimize ? e.release.length : e.cleanup.length),
            0,
        ),
        forwardingHandlerCases: factsOf(prepared).checked.handlers.reduce(
            (n, h) => n + h.forwarding.length,
            0,
        ),
        openCheckedEdges: factsOf(prepared).checked.edges.filter((e) => e.possible.open).length,
        completionObligations: factsOf(prepared).instructions.reduce(
            (n, f) => n + (Array.isArray(f.completion) ? f.completion.length : 0),
            0,
        ),
        unknownCompletions: factsOf(prepared).instructions.filter((f) => f.completion === 'unknown')
            .length,
    };
}
