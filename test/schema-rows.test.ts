// Platformless named-row decoding fixtures: the real go-chat row helper and row schemas, column
// aliases in any order, SQL NULL for required and optional fields, wrong cell types, missing or
// duplicate aliases, row order, row index + field path, and no partial replay. The fixture also
// runs on compiled C, Go, generic TypeScript and direct Wasm.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkProgram, MemoryModuleHost } from './module-check.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { compareModuleBackends, moduleBackendsWithWasm } from './backend/module-backends.ts';

setDefaultTimeout(600_000);

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const root = (name: string, text: string) => ({
    id: `/app/${name}`,
    path: `/app/${name}`,
    text,
});
const rowsHost = () =>
    new MemoryModuleHost({
        '/app/Rows.lm': read('../examples/platforms/go-chat/apps/Rows.lm'),
        '/app/Event.lm': read('../examples/platforms/go-chat/apps/Event.lm'),
    });
const program = () =>
    checkProgram(root('rows.lm', read('./schema-rows/rows.lm')), { host: rowsHost() });

const expected = [
    'ok:lobby,side',
    'ok:',
    'ok:2/lobby/bob/second;1/lobby/ada/first',
    'err:columns: missing:name',
    'err:columns: duplicate:name',
    'err:columns: unknown:extra',
    'err:columns: missing:note',
    'err:row 0: type:body',
    'err:row 0: type:id',
    'ok:1:None;2:Some(hi)',
    'ok:1:Some(5);2:None',
    'err:row 0: type:name',
    'err:row 0: type:note',
    'err:row 1: type:id',
    'err:row 0: shape:',
    'no-send:row 1: type:body',
    'sent:1/lobby/ada/first;2/lobby/bob/second',
];

describe('named database rows: platformless fixtures', () => {
    it('decodes rows through derived schemas on the reference evaluator', () => {
        expect(executeTypedProgram(program())).toEqual(expected);
    });

    it('agrees on the row fixture across compiled backends and direct Wasm', async () => {
        await compareModuleBackends(moduleBackendsWithWasm, program(), expected);
    });
});
