// The playground host for the `local:portable-cli` platform: `Console.line` becomes stdout and
// the exit status is published the same way the default console host does, so the shared console
// view fits unchanged. Worker-safe: this module imports only `src/` and local browser-host
// files, never React or the DOM.
import { foreignError, type ForeignOperation } from '../../../../../src/eval-typed.ts';
import {
    hostedDefinitions,
    type BrowserPlatformContext,
    type BrowserPlatformHost,
    type BrowserPlatformRun,
    type ConsolePlatformEvent,
} from '../../../../../src/browser-platform.ts';

/** The host the playground registers for this package's manifest id. */
export const browserHost: Omit<BrowserPlatformHost, 'id'> = {
    engines: ['reference', 'ts'],
    createHost({ emit, stdout, operations }: BrowserPlatformContext): BrowserPlatformRun {
        // The reference evaluator reaches `Console.line` through its foreign hook; the compiled
        // TypeScript backend calls the ts-node adapter's `line` symbol directly.
        const definitions = hostedDefinitions(operations);
        const foreign = new Map<string, ForeignOperation>();
        const line = definitions.get('Console.line');
        if (line !== undefined) {
            foreign.set(line, function* (args, host) {
                try {
                    host.stdout(`${String(args[0])}\n`);
                    return null;
                } catch {
                    // The contract's checked error: a failed write is `OutputFailed`.
                    return foreignError('OutputFailed', {});
                }
            });
        }
        return {
            finishDocument(value, hasPlatform) {
                emit({
                    kind: 'exit',
                    status: hasPlatform ? Number(value) : 0,
                } satisfies ConsolePlatformEvent);
            },
            foreign,
            hostOperations: {
                line(text: string): null {
                    stdout(`${text}\n`);
                    return null;
                },
            },
        };
    },
};
