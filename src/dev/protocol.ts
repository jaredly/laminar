/**
 * The messages of the `laminar dev` socket (docs/plans/browser-dev-server.md), shared by the server
 * and the page's client. It has no imports: the client is served to browsers and must not pull in
 * anything else.
 */

export type BuildId = {
    /** The session that made the build. A server that was restarted has another. */
    readonly server: string;
    readonly generation: number;
    /**
     * A page can swap between builds that have the same key. Without one, only a page of this very
     * generation is up to date.
     */
    readonly swapKey?: string;
};

export type DevMessage =
    /**
     * The build that is served now: `hello` when a page connects, and `update` after a build that
     * the pages of the one before it can swap to. A page that is further behind compares keys.
     */
    | ({ kind: 'hello' | 'update' } & BuildId)
    /** No page of an earlier build can go on. */
    | { kind: 'reload'; reason: string }
    | { kind: 'error'; diagnostics: string }
    /**
     * The result of checking the host's TypeScript and the declarations of an accepted build, once
     * it is known. `null` clears the last errors. The page keeps running: these never reload it.
     */
    | { kind: 'host-types'; generation: number; diagnostics: string | null };
