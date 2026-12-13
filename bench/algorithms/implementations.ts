import { successfulValue } from '../../src/entry-boundary.ts';

export const baseline = (id: string) => id.replace(/^laminar-/, '');
export function benchmarkResult(text: string, implementation: string): unknown {
    const value = JSON.parse(text.trim().replace(/^\x1e/, ''));
    return implementation.startsWith('laminar-') ? successfulValue(value) : value;
}
