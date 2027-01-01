export const gameHostPlatform = 'local:game-2d';
export const gameHostPackageName = 'game-2d';
const gameHostRoot = '/playground/platforms/game-2d/platform/host/browser';
export const gameHostPath = `${gameHostRoot}/host.ts`;
export const gameHostStatePath = `${gameHostRoot}/state.ts`;

export type HostDiagnostic = {
    path?: string;
    from?: number;
    to?: number;
    line?: number;
    column?: number;
    message: string;
};

export type HostBuildRequest = { source: string; runner: MessagePort };
export type HostBuildReply = { diagnostics: HostDiagnostic[] };

// Private messages exchanged while the runner is loading. Normal run operations use the REPL
// protocol, on the same client port, only after the runner has acknowledged the host export.
export type HostRunnerReply = { kind: 'ready' } | { kind: 'load-error'; message: string };
