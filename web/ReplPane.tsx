import React from 'react';
import { PlatformPane, type PlatformPaneHandle } from './PlatformPane.tsx';
import { browserPlatformView } from './browser-platform-views.tsx';
import { ReloadPopover, ReplPanel } from './ReplPanel.tsx';
import type { ReplDriverStatus } from './repl-driver.ts';

const statusLabels = {
    key: 'Waiting for keys',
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

export function ReplPane({
    only,
    onShowPlatform,
    ...props
}: Omit<React.ComponentProps<typeof ReplPanel>, 'platformFocus'> & {
    only?: 'repl' | 'platform';
    onShowPlatform?: () => void;
}) {
    const { repl, visible, source, engine } = props;
    const { state } = repl;
    const { suspension, platform } = state;
    const pane = React.useRef<PlatformPaneHandle>(null);
    const view = browserPlatformView(platform);
    const PlatformView = view?.View;
    // A frame repeats for the life of a run: focus the game once per operation, then leave focus
    // wherever the user put it (the editor must stay usable while the game plays).
    const focusOn =
        suspension && !state.runAutomatic
            ? suspension.kind === 'key'
                ? `key:${suspension.operation}`
                : suspension.kind === 'frame'
                  ? `frame:${suspension.operation}`
                  : `request:${suspension.operation}:${suspension.request}`
            : undefined;
    return (
        <>
            {/* Runs and reloads can need attention while another Workspace tab is open. */}
            <div className="visually-hidden" role="status">
                {state.announcement}
            </div>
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
                <PlatformPane
                    ref={pane}
                    label={view?.label ?? 'Platform'}
                    visible={visible}
                    focusOn={focusOn}
                    only={only}
                    onShow={onShowPlatform}
                    platform={
                        PlatformView && (
                            <PlatformView
                                key={platform}
                                state={state.platformState}
                                status={state.status}
                                output={state.output}
                                operation={state.operation}
                                suspension={suspension}
                                send={repl.send}
                                sendKey={repl.sendKey}
                                schemas={state.platformSchemas}
                                start={(args) => {
                                    if (!state.running && engine !== undefined)
                                        void repl.runDocument(source, { engine, args });
                                }}
                                dispatch={(event) => repl.dispatchPlatform(platform, event)}
                            />
                        )
                    }
                >
                    <ReplPanel
                        {...props}
                        platformFocus={
                            view && { label: view.label, focus: () => pane.current?.focus() }
                        }
                    />
                </PlatformPane>
            </div>
        </>
    );
}
