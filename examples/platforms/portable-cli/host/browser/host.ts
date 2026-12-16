// The playground host for the `local:portable-cli` platform: `Console.line` becomes stdout and
// the exit status is published the same way the default console host does, so the shared console
// view fits unchanged. Worker-safe: this module imports only `src/` and local browser-host
// files, never React or the DOM.
import { LaminarThrow } from '../../../../../src/backends/ts/runtime.ts';
import type {
    BrowserPlatformContext,
    BrowserPlatformHost,
    BrowserPlatformRun,
    ConsolePlatformEvent,
} from '../../../../../src/browser-platform.ts';

/** The host the playground registers for this package's manifest id. */
export const browserHost: Omit<BrowserPlatformHost, 'id'> = {
    engines: ['reference', 'ts'],
    createHost({ emit, stdout }: BrowserPlatformContext): BrowserPlatformRun {
        return {
            finishDocument(value, hasPlatform) {
                emit({
                    kind: 'exit',
                    status: hasPlatform ? Number(value) : 0,
                } satisfies ConsolePlatformEvent);
            },
            operations: {
                // `Console.line :: (String) ={OutputError, !Stdout}> ()`, where `OutputError` is
                // `[OutputFailed]`: a failed write is the declared `OutputFailed`.
                'Console.line'(text: string): null {
                    try {
                        stdout(`${text}\n`);
                    } catch {
                        throw new LaminarThrow({ tag: 'OutputFailed', items: [] });
                    }
                    return null;
                },
            },
        };
    },
};
