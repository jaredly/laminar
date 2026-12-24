/**
 * The messages of the `laminar dev` socket (docs/plans/browser-dev-server.md), shared by the server
 * and the page's client. It has no imports: the client is served to browsers and must not pull in
 * anything else.
 */
export type DevMessage =
    | { kind: 'hello' | 'update'; server: string; generation: number; swapKey: string }
    | { kind: 'reload'; reason: string }
    | { kind: 'error'; diagnostics: string };
