/**
 * Supported collection representations have finite lengths and byte counts. Keep
 * these checks distinct from managed allocation budgets and host-wide exhaustion.
 * The byte limit applies to an individual backing allocation, before allocation.
 */
export const maxCollectionLength = 0x7fffffff;
export const maxCollectionBytes = 0x7fffffff;
/**
 * Host memory exhaustion is not a language error. A compiled program reports
 * `laminar: out of memory during <operation>` on stderr and exits with this
 * status (EX_OSERR), distinct from `abort` and from ordinary exit statuses.
 */
export const outOfMemoryExitStatus = 71;
export const outOfMemoryPrefix = 'laminar: out of memory during ';
/**
 * The messages JavaScript engines give a RangeError for a failed allocation. A
 * RangeError also reports stack overflow and invalid arguments, which are not these.
 */
const hostExhaustion = /^(Out of memory|Invalid string length|Array buffer allocation failed)$/;
export const isHostOutOfMemory = (error: unknown): boolean =>
    error instanceof RangeError && hostExhaustion.test(error.message);

export const arrayResourceMessage = 'array exceeds the supported collection size';

/** What a compiled C program says, and its status, when its stack is exhausted. */
export const stackExhaustionMessage = 'laminar: stack exhaustion: recursion is too deep';
export const stackExhaustionExitStatus = 71;

/** What `laminar run` says when a signal ended the program, which had no chance to say why. */
export const endedBySignalMessage = (signal: string): string =>
    `laminar: the program was ended by ${signal}` +
    (signal === 'SIGSEGV' || signal === 'SIGBUS'
        ? ' (often a stack overflow: recursion that is too deep)'
        : '');
