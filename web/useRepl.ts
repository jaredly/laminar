import React from 'react';
import type { MemoryFiles } from './demo-io-host.ts';
import type { ReplCellEngine } from './repl-protocol.ts';
import { ReplSession, type ReplWorkerLike } from './repl-session.ts';

/** A fresh module worker per operation: Stop and timeouts terminate it. */
const createWorker = () =>
    new Worker(new URL('./repl.worker.ts', import.meta.url), {
        type: 'module',
    }) as unknown as ReplWorkerLike;

/**
 * The web REPL session: one execution slot for document runs and prompt cells, a prompt draft,
 * and history recall. The session owns the draft and is independent of React; this hook only
 * subscribes to it and adapts the recall history to the component.
 *
 * `externalBusy` lets auto-reload wait for the compiled document adapter, which has its own
 * runner; `notifyExternalIdle` then releases the newest held revision.
 */
export function useRepl(files: MemoryFiles, options: { externalBusy?: () => boolean } = {}) {
    const [session] = React.useState(() => new ReplSession({ createWorker, files, ...options }));
    const state = React.useSyncExternalStore(session.subscribe, session.getState);
    /** Index into the transcript while recalling with the keyboard; undefined when not. */
    const recalling = React.useRef<number | undefined>(undefined);
    React.useEffect(() => () => session.dispose(), [session]);

    const edit = (text: string) => {
        recalling.current = undefined;
        session.setDraft(text);
    };
    const submit = async (engine?: ReplCellEngine) => {
        const text = session.getState().draft;
        if (
            (await session.submit(text, engine)) === 'accepted' &&
            session.getState().draft === text
        )
            // Keep the prompt if the user has already started the next cell.
            session.setDraft('');
        recalling.current = undefined;
    };
    const reset = () => {
        session.reset();
        recalling.current = undefined;
    };
    /** Step through submitted cells: -1 older, +1 newer (past the newest, an empty prompt). */
    const recall = (direction: -1 | 1) => {
        const cells = session.getState().entries.filter((entry) => entry.kind === 'cell');
        if (!cells.length) return;
        const from = recalling.current ?? cells.length;
        const to = Math.min(cells.length, Math.max(0, from + direction));
        recalling.current = to === cells.length ? undefined : to;
        session.setDraft(cells[to]?.text ?? '');
    };
    const recallText = (text: string) => edit(text);

    return {
        state,
        draft: state.draft,
        setDraft: edit,
        submit,
        stop: session.stop,
        reset,
        recall,
        recallText,
        runDocument: (source: string, options?: { execute?: boolean; engine?: ReplCellEngine }) =>
            session.runDocument(source, options),
        continueProposal: () => session.continueProposal(),
        cancelProposal: () => session.cancelProposal(),
        /** Feed every editor change; the session debounces and only prepares the newest. */
        setEditorSource: (source: string, engine?: ReplCellEngine) =>
            session.setEditorSource(source, engine),
        noteEditorChange: () => session.noteEditorChange(),
        /** The compiled adapter finished, so a held editor revision may be prepared. */
        notifyExternalIdle: () => session.notifyExternalIdle(),
        sendLine: session.sendLine,
        sendKey: session.sendKey,
    };
}

export type Repl = ReturnType<typeof useRepl>;
