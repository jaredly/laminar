import type { ProjectOverlay } from '../src/project-files.ts';
import React from 'react';
import type { ReplCellEngine } from './repl-protocol.ts';
import { ReplSession, type ReplRunOptions, type ReplWorkerLike } from './repl-session.ts';
import type { HotDriverWorker } from './hot-driver.ts';
import { checkerPreparer } from './checker-client.ts';
import { sharedChecker } from './shared-checker.ts';

/** A fresh module worker per operation: Stop and timeouts terminate it. */
const createWorker = () =>
    new Worker(new URL('./repl.worker.ts', import.meta.url), {
        type: 'module',
    }) as unknown as ReplWorkerLike;

/** Checking a document for Run goes to the page's shared checker, not to a worker of its own. */
const createPreparer = () => checkerPreparer(sharedChecker())();

/** A persistent worker for the reference engine's live program: cells and edits attach to it. */
const createHotWorker = () =>
    new Worker(new URL('./hot.worker.ts', import.meta.url), {
        type: 'module',
    }) as unknown as HotDriverWorker;

/**
 * The web REPL session: one execution slot for document runs and prompt cells, a prompt draft,
 * and history recall. The session owns the draft and is independent of React; this hook only
 * subscribes to it and adapts the recall history to the component.
 */
export function useRepl(pure: boolean) {
    const session = React.useMemo(
        () => new ReplSession({ createWorker, createPreparer, createHotWorker, pure }),
        [pure],
    );
    const state = React.useSyncExternalStore(session.subscribe, session.getState);
    /** Index into the transcript while recalling with the keyboard; undefined when not. */
    const recalling = React.useRef<number | undefined>(undefined);
    React.useEffect(() => {
        recalling.current = undefined;
        return () => session.dispose();
    }, [session]);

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
        const cells = session.getState().cells;
        if (!cells.length) return;
        const from = recalling.current ?? cells.length;
        const to = Math.min(cells.length, Math.max(0, from + direction));
        recalling.current = to === cells.length ? undefined : to;
        session.setDraft(cells[to]?.text ?? '');
    };

    return {
        state,
        draft: state.draft,
        setDraft: edit,
        submit,
        stop: session.stop,
        cancelRebuild: session.cancelRebuild,
        reset,
        resetProject: () => {
            session.resetProject();
            recalling.current = undefined;
        },
        recall,
        runDocument: (source: string, options?: ReplRunOptions) =>
            session.runDocument(source, options),
        /** Record the selected backend's engine; `undefined` when it has no in-browser runner. */
        setEngine: session.setEngine,
        continueProposal: () => session.continueProposal(),
        cancelProposal: () => session.cancelProposal(),
        /** Feed every editor change; the session debounces and only prepares the newest. */
        setEditorSource: (source: string, engine?: ReplCellEngine, overlay?: ProjectOverlay) =>
            session.setEditorSource(source, engine, overlay),
        noteEditorChange: () => session.noteEditorChange(),
        /** The authored virtual path of the selected example; omit for custom source. */
        setDocumentPath: (path: string | undefined) => session.setDocumentPath(path),
        getPlatformState: session.getPlatformState,
        dispatchPlatform: session.dispatchPlatform,
        send: session.send,
        sendKey: session.sendKey,
    };
}

export type Repl = ReturnType<typeof useRepl>;
