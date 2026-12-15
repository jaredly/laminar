import React from 'react';
import type { Backend } from './backends.ts';
import type { Inspection, InspectRequest, InspectResponse } from './inspect.ts';

type State = {
    source: string;
    backend: Backend;
    result?: Inspection;
    pending: boolean;
};
export function useInspection(
    source: string,
    backend: Backend,
    path?: string,
): Pick<State, 'pending' | 'result'> {
    const [state, setState] = React.useState<State>({
        source,
        backend,
        pending: true,
    });
    React.useEffect(() => {
        let active = true;
        const publish = (result?: Inspection) => {
            if (active) setState({ source, backend, pending: !result, result });
        };
        publish();
        // A fresh worker cancels obsolete work, including a long compilation of older source.
        let worker: Worker | undefined;
        const timer = setTimeout(() => {
            try {
                worker = new Worker(new URL('./compiler.worker.ts', import.meta.url), {
                    type: 'module',
                });
                worker.onmessage = (event: MessageEvent<InspectResponse>) => {
                    publish(event.data);
                    worker?.terminate();
                };
                worker.onerror = (event) => {
                    console.log(`Worker error`, event);
                    const location = event.filename
                        ? ` (${event.filename}:${event.lineno}:${event.colno})`
                        : '';
                    const detail =
                        event.message || 'No error details were provided by the browser.';
                    console.error('Compiler worker failed:', event.error ?? detail, location);
                    publish({
                        typed: '',
                        optimized: '',
                        linear: '',
                        concrete: '',
                        code: '',
                        items: [],
                        throwProvenance: { definitions: [] },
                        effectProvenance: { definitions: [] },
                        error: `Compiler worker failed: ${detail}${location}`,
                    });
                    worker?.terminate();
                };
                worker.postMessage({ id: 0, source, backend, path } satisfies InspectRequest);
            } catch (error) {
                publish({
                    typed: '',
                    optimized: '',
                    linear: '',
                    concrete: '',
                    code: '',
                    items: [],
                    throwProvenance: { definitions: [] },
                    effectProvenance: { definitions: [] },
                    error: String(error),
                });
            }
        }, 300);
        return () => {
            active = false;
            clearTimeout(timer);
            worker?.terminate();
        };
    }, [source, backend, path]);
    // Effects run after render; never display old output under a new backend/source label.
    return state.source === source && state.backend === backend ? state : { pending: true };
}
