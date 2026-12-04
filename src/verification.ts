/** Internal compiler assertions are opt-in; Bun tests enable them through their preload. */
export const verifyIR =
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
        ?.LAMINAR_VERIFY_IR === '1';
