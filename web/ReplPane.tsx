import React from 'react';
import { ReloadPopover, ReplPanel } from './ReplPanel.tsx';
import type { ReplDriverStatus } from './repl-driver.ts';

const statusLabels = {
    key: 'Waiting for keys · focus the terminal',
    input: 'Waiting for input',
    suspended: 'Waiting for the platform',
    running: 'Running',
    preparing: 'Preparing reload',
    idle: 'Idle',
} satisfies Record<ReplDriverStatus, string>;

export function ReplStatus({ status, busy }: { status: ReplDriverStatus; busy: boolean }) {
    return (
        <span className="console-status">
            <span className={`status-dot ${busy ? 'active' : ''}`} aria-hidden="true" />
            {statusLabels[status]}
        </span>
    );
}

export function ReplPane(props: React.ComponentProps<typeof ReplPanel>) {
    const { repl, visible } = props;
    const { state } = repl;
    return (
        <>
            {/* Runs and reloads can need attention while another Workspace tab is open. */}
            <div className="visually-hidden" role="status">
                {state.announcement}
            </div>
            {state.runError && (
                <pre className="diagnostic session-run-error" role="alert">
                    {state.runError}
                </pre>
            )}
            {state.proposal && (
                <ReloadPopover
                    proposal={state.proposal}
                    onContinue={repl.continueProposal}
                    onCancel={repl.cancelProposal}
                />
            )}
            <div
                className="workspace-tabpanel"
                id="workspace-repl"
                role="tabpanel"
                aria-labelledby="tab-repl"
                hidden={!visible}
            >
                <ReplPanel {...props} />
            </div>
        </>
    );
}
