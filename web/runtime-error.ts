/** How a run that stopped is described; a reached type error says what it was. */
export function runtimeError(error: unknown): string {
    const { message, code, source } = error as Error & { code?: string; source?: object };
    return code && source ? `Trap [${code}]: ${message}` : message;
}
