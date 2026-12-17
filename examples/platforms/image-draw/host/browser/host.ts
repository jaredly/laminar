// The playground host for `local:image-draw`. Pixels live in a host-owned buffer behind a
// bigint handle; `present` emits one complete 32x24 RGBA event, never a per-pixel one. A checked
// `OutOfBounds` is a thrown `LaminarThrow` in plain values; the adapter converts for each engine.
// Worker-safe: this module imports only `src/`, local browser-host files and the pure operations
// module in `host/ts-browser/`, never React or the DOM.
import type {
    BrowserPlatformContext,
    BrowserPlatformHost,
    BrowserPlatformRun,
} from '@/src/browser-platform.ts';
import type { ImageDrawPlatformEvent } from './state.ts';
import { canvases, imageDrawOperations } from '../ts-browser/operations.ts';

/**
 * The Laminar call that starts the application with the view's canonical `Config` bytes. Without
 * arguments (an editor check or an automatic reload) the empty vector still parses and
 * type-checks; the decoder rejects it at run time, so the pane shows the schema errors.
 */
function entryCall(args: unknown): string {
    const bytes = args instanceof Uint8Array ? args : new Uint8Array();
    return `platformRunInput([:${Array.from(bytes, (byte) => `${byte}`).join(', ')}:])`;
}

/** The host the playground registers for this package's manifest id. */
export const browserHost: Omit<BrowserPlatformHost, 'id'> = {
    engines: ['reference', 'ts'],
    entryCall,
    createHost({ emit }: BrowserPlatformContext): BrowserPlatformRun {
        // The reducer folds `pixels`, `report` and the exit status; `emit` carries them across the
        // worker boundary.
        const store = canvases();
        const publish = (event: ImageDrawPlatformEvent) => emit(event);
        return {
            finishDocument(value, hasPlatform) {
                publish({ kind: 'exit', status: hasPlatform ? Number(value) : 0 });
            },
            operations: imageDrawOperations(store, publish),
        };
    },
};
