// Hosted operation implementations for the wasm-direct-node adapter.
//
// The generated loader imports this object's exports and calls them synchronously. Each result
// is a tagged outcome: { status: 'ok', value } or { status: 'declared-error', error: { tag } }.
// A declared error uses the canonical Laminar case name (`OutputFailed`), not a numeric code.

/** `Console.line :: (String) ={OutputError, !Stdout}> ()` */
export function consoleLine(text) {
    // A deterministic failure for the shared transcript: return before writing anything.
    if (process.argv.includes('--fail-output'))
        return { status: 'declared-error', error: { tag: 'OutputFailed' } };
    process.stdout.write(`${text}\n`);
    return { status: 'ok', value: null };
}
