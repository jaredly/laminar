/**
 * Supported collection representations have finite lengths and byte counts. Keep
 * these checks distinct from managed allocation budgets and host-wide exhaustion.
 * The byte limit applies to an individual backing allocation, before allocation.
 */
export const maxCollectionLength = 0x7fffffff;
export const maxCollectionBytes = 0x7fffffff;
export const arrayResourceMessage = 'array exceeds the supported collection size';
