import React from 'react';
import type { Backend } from './backends.ts';
import { failedInspection } from './checker-client.ts';
import type { Inspection } from './inspect.ts';
import { sharedChecker } from './shared-checker.ts';

type State = {
    source: string;
    backend: Backend;
    pure: boolean;
    result?: Inspection;
    pending: boolean;
};
export function useInspection(
    source: string,
    backend: Backend,
    pure: boolean,
    path?: string,
    /** The picker example the document starts as, so its precompiled items can be fetched. */
    example?: string,
): Pick<State, 'pending' | 'result'> {
    const [state, setState] = React.useState<State>({
        source,
        backend,
        pure,
        pending: true,
    });
    React.useEffect(() => {
        let active = true;
        const publish = (result?: Inspection) => {
            if (active) setState({ source, backend, pure, pending: !result, result });
        };
        publish();
        // One long-lived checker serves every edit, so its caches survive. A newer request
        // replaces this one in its queue; only a request that overruns the limit restarts it.
        const timer = setTimeout(() => {
            try {
                void sharedChecker()
                    .inspect({ source, backend, pure, path, example })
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
    }, [source, backend, pure, path, example]);
    // Effects run after render; never display old output under a new backend/source label.
    return state.source === source && state.backend === backend && state.pure === pure
        ? state
        : { pending: true };
}
