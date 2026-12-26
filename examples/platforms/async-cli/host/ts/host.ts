// Hosted operation implementations for the async ts-node adapter. Checked errors cross the
// boundary as the generated runtime's LaminarThrow value, never as a foreign status code.
import { LaminarThrow } from '../../laminar_generated/program.js';

declare const process: {
    argv: readonly string[];
    stdout: { write(text: string): void };
};

/** `Console.line :: (String) ={OutputError, !Stdout}> ()` */
export function consoleLine(text: string): null {
    if (process.argv.includes('--fail-output'))
        throw new LaminarThrow({ tag: 'OutputFailed', items: [] });
    process.stdout.write(`${text}\n`);
    return null;
}

/** `Http.fetch :: (String) ={Error, !Fetch, !Async}> String` */
export async function httpFetch(url: string, signal: AbortSignal): Promise<string> {
    try {
        const response = await fetch(url, { signal });
        if (response.ok) return await response.text();
        // Nothing reads the body, so give the connection back.
        await response.body?.cancel();
        throw Error(`${response.status}`);
    } catch (error) {
        // The task was cancelled, and is to unwind.
        if (signal.aborted) throw signal.reason;
        const message = `${url}: ${error instanceof Error ? error.message : String(error)}`;
        throw new LaminarThrow({ tag: 'FetchFailed', items: [message] });
    }
}
