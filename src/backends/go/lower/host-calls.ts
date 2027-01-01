import type { Expr } from '@/src/backend/imperative/code.ts';
import { importNode } from '../reachable.ts';
import { declareState, stateValue } from './hot.ts';
import type { GoLowering } from './module.ts';

/** A native that uses the host and throws no checked error. */
export type HostCall = {
    readonly low: GoLowering;
    readonly args: Expr[];
    readonly result: string;
    readonly parameters: readonly string[];
};

/** What a function ends with that gives nothing, which is the unit value. */
export const returnUnit = ({ low, result }: HostCall): Expr =>
    low.code.go`return ${low.code.zero(result)}`;

/**
 * Handles name host objects (channels, tasks, listeners, connections) in one locked table, so
 * the program only ever holds numbers and the host decides what they mean. Whatever calls one of
 * these functions names it in its own `uses`, as few programs need all three.
 */
export function handleTable(low: GoLowering): void {
    const { defineHostFunction, hostImports } = low.registry;
    const objects = stateValue(low, 'hostObjects');
    const next = stateValue(low, 'hostNext');
    hostImports.add('sync');
    declareState(low, {
        name: 'hostMu',
        type: 'sync.Mutex',
        uses: [importNode('sync')],
    });
    declareState(low, {
        name: 'hostObjects',
        type: 'map[int64]any',
        initial: 'map[int64]any{}',
    });
    declareState(low, { name: 'hostNext', type: 'int64' });
    defineHostFunction('hostRegister', () => ({
        signature: 'func hostRegister(object any) int64',
        uses: ['hostMu', 'hostNext', 'hostObjects'],
        body: [
            'hostMu.Lock()',
            'defer hostMu.Unlock()',
            `${next}++`,
            `${objects}[${next}] = object`,
            `return ${next}`,
        ],
    }));
    defineHostFunction('hostLookup', () => ({
        signature: 'func hostLookup(handle int64) any',
        uses: ['hostMu', 'hostObjects'],
        body: ['hostMu.Lock()', 'defer hostMu.Unlock()', `return ${objects}[handle]`],
    }));
    defineHostFunction('hostRelease', () => ({
        signature: 'func hostRelease(handle int64)',
        uses: ['hostMu', 'hostObjects'],
        body: ['hostMu.Lock()', 'defer hostMu.Unlock()', `delete(${objects}, handle)`],
    }));
}
