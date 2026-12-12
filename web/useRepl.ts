import React from 'react';
import { ReplSession, type ReplWorkerLike } from './repl-session.ts';

/** A fresh module worker per start: Stop and timeouts terminate it, so each cell may need one. */
const createWorker = () =>
    new Worker(new URL('./repl.worker.ts', import.meta.url), {
        type: 'module',
    }) as unknown as ReplWorkerLike;

/** The web REPL: a session on a dedicated worker, plus the prompt draft and recall. */
export function useRepl() {
    const [session] = React.useState(() => new ReplSession({ createWorker }));
    const state = React.useSyncExternalStore(session.subscribe, session.getState);
    const [draft, setDraft] = React.useState('');
    /** Index into the transcript while recalling with the keyboard; undefined when not. */
    const recalling = React.useRef<number | undefined>(undefined);
    React.useEffect(() => () => session.dispose(), [session]);

    const edit = (text: string) => {
        recalling.current = undefined;
        setDraft(text);
    };
    const submit = async () => {
        const text = draft;
        if ((await session.submit(text)) === 'accepted')
            // Keep the prompt if the user has already started the next cell.
            setDraft((current) => (current === text ? '' : current));
        recalling.current = undefined;
    };
    const reset = () => {
        session.reset();
        edit('');
    };
    /** Step through submitted cells: -1 older, +1 newer (past the newest, an empty prompt). */
    const recall = (direction: -1 | 1) => {
        const { entries } = session.getState();
        if (!entries.length) return;
        const from = recalling.current ?? entries.length;
        const to = Math.min(entries.length, Math.max(0, from + direction));
        recalling.current = to === entries.length ? undefined : to;
        setDraft(entries[to]?.text ?? '');
    };
    const recallText = (text: string) => edit(text);

    return {
        state,
        draft,
        setDraft: edit,
        submit,
        stop: () => session.stop(),
        reset,
        recall,
        recallText,
    };
}

export type Repl = ReturnType<typeof useRepl>;
