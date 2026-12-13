// The benchmark's counter protocol (bench/layout-matching.ts): when `globalThis.__laminarLayoutCounters`
// is an object, a layout-reading component increments the numeric fields it knows. Production code
// does one global lookup per session (or per call, for the formatter) and nothing else.
export type LayoutCounters = Record<string, number>;

export const layoutCounters = (): LayoutCounters | undefined => {
    const found = (globalThis as { __laminarLayoutCounters?: unknown }).__laminarLayoutCounters;
    return found && typeof found === 'object' ? (found as LayoutCounters) : undefined;
};

/**
 * Report, explicitly, that nothing was grouped and no projection frame was made. The benchmark's
 * allocation gate treats an unreported count as a failure, so every component that reads layouts,
 * or reads source for tooling like the formatter, states its zeros instead of staying silent.
 */
export const reportNoGrouping = (counters: LayoutCounters | undefined = layoutCounters()) => {
    if (!counters) return;
    counters.groupingNodes ??= 0;
    counters.projectionFrames ??= 0;
};
