import { expect, it } from 'bun:test';
import { natives } from '@/src/backends/wasm/lower/natives.ts';
import { runtimeImports } from '@/src/runtime-imports.ts';

// The native table is keyed by runtime import name. These are the known differences, and each one
// is kept on purpose. Changing the table or the imports means changing this list too.
const tableOnly = ['random'];
const importOnly: string[] = [];

it('the Wasm native table has the Wasm runtime imports, except the known differences', () => {
    const imports = runtimeImports.filter((i) => i.backends.includes('wasm')).map((i) => i.name);
    const names = [...natives.keys()];
    expect(names.filter((n) => !imports.includes(n))).toEqual(tableOnly);
    expect(imports.filter((n) => !names.includes(n))).toEqual(importOnly);
});
