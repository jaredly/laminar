import type { ProjectOverlay } from '../src/project-files.ts';
import React from 'react';
import type { Backend } from './backends.ts';
import { failedInspection } from './checker-client.ts';
import type { Inspection } from './inspect.ts';
import type { SourceHighlights } from './editor/highlighting.ts';
import { sharedChecker } from './shared-checker.ts';

type State = {
    source: string;
    backend: Backend;
    pure: boolean;
    result?: Inspection;
    pending: boolean;
    overlay?: ProjectOverlay;
    path?: string;
    example?: string;
};
export function useInspection(
    source: string,
    backend: Backend,
    pure: boolean,
    path?: string,
    /** The picker example the document starts as, so its precompiled items can be fetched. */
    example?: string,
    overlay?: ProjectOverlay,
): Pick<State, 'pending' | 'result'> & {
    /** The last highlights any check found, kept while the next one runs or if it fails. */
    highlights?: SourceHighlights;
} {
    const [state, setState] = React.useState<State>({
        source,
        backend,
        pure,
        pending: true,
    });
    const [highlights, setHighlights] = React.useState<SourceHighlights>();
    // Those of another example or syntax say nothing about this one.
    React.useEffect(() => setHighlights(undefined), [example, pure]);
    React.useEffect(() => {
        let active = true;
        const publish = (result?: Inspection) => {
            if (!active) return;
            setState({ source, backend, pure, path, example, overlay, pending: !result, result });
            if (result?.highlights) setHighlights({ source, highlights: result.highlights });
        };
        publish();
        // One long-lived checker serves every edit, so its caches survive. A newer request
        // replaces this one in its queue; only a request that overruns the limit restarts it.
        const timer = setTimeout(() => {
            try {
                void sharedChecker()
                    .inspect({ source, backend, pure, path, example, overlay })
                    .then(
                        (result) => result && publish(result),
                        (error) => publish(failedInspection(String(error))),
                    );
            } catch (error) {
                publish(failedInspection(String(error)));
            }
        }, 300);
        return () => {
            active = false;
            clearTimeout(timer);
        };
    }, [source, backend, pure, path, example, overlay]);
    // Effects run after render; never display old output under a new backend/source label.
    return state.source === source &&
        state.backend === backend &&
        state.pure === pure &&
        state.path === path &&
        state.example === example &&
        state.overlay === overlay
        ? { pending: state.pending, result: state.result, highlights }
        : { pending: true, highlights };
}
