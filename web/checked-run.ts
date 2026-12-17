// A checked document in the form a runner can adopt. The checker worker checks a document once;
// the page passes this to the run worker instead of making it check the same source again.
//
// `postMessage` clones what it carries (see docs/plans/playground-perf.md, Phase 6). Everything
// `checkPlaygroundSource` returns clones except that the `SourceRegistry` loses its methods, so it
// travels as its units and is rebuilt on arrival.
import { SourceRegistry, type SourceUnit } from '../src/sources.ts';
import type { checkPlaygroundSource, PlaygroundDocumentSummary } from './platform.ts';

type Checked = ReturnType<typeof checkPlaygroundSource>;

/** What a runner needs of a checked document, with live objects (a rebuilt registry). */
export type RunnableCheck = {
    program: Checked['program'];
    platform: boolean;
    hosted: Checked['hosted'];
    sources: string | SourceRegistry;
    /** A main-less document's expressions, when the check ran them as cells. */
    cells?: Checked['cells'];
    checkSource?: string;
};

/**
 * The structured-cloneable part of a successful strict check. The prompt-visible `summary` is
 * included so the runner reports the same scope without recomputing it. There are no deferred
 * type errors to carry: a strict check that has any is rejected, never run.
 */
export type CheckedRun = {
    program: Checked['program'];
    platform: boolean;
    hosted: Checked['hosted'];
    sources: string | SourceUnit[];
    summary: PlaygroundDocumentSummary;
};

/** Reduce a clean check to the part that survives `postMessage`. */
export function checkedRunOf(checked: Checked, summary: PlaygroundDocumentSummary): CheckedRun {
    return {
        program: checked.program,
        platform: checked.platform,
        hosted: checked.hosted,
        sources: typeof checked.sources === 'string' ? checked.sources : checked.sources.list(),
        summary,
    };
}

/** Rebuild the live objects a cloned `CheckedRun` lost. */
export function restoreChecked(run: CheckedRun): RunnableCheck {
    return {
        program: run.program,
        platform: run.platform,
        hosted: run.hosted,
        sources: typeof run.sources === 'string' ? run.sources : new SourceRegistry(run.sources),
    };
}
