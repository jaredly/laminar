// Platformless JSON codec fixtures: the real go-chat Command/Event protocol, records with
// tag/items fields, nested options, exact integers, Floats, parser/printer errors and limits.
// Every fixture runs on the reference evaluator, compiled C (sanitized and optimized), Go,
// generic TypeScript and direct Wasm.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkProgram, MemoryModuleHost } from './module-check.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { compareModuleBackends, moduleBackendsWithWasm } from './backend/module-backends.ts';

setDefaultTimeout(600_000);

const read = (name: string) =>
    readFileSync(new URL(`./schema-json/${name}`, import.meta.url), 'utf8');
const root = (name: string, text: string) => ({
    id: `/app/${name}`,
    path: `/app/${name}`,
    text,
});
const commandsHost = () =>
    new MemoryModuleHost({
        '/app/Command.lm': readFileSync(
            new URL('../examples/platforms/go-chat/apps/Command.lm', import.meta.url),
            'utf8',
        ),
        '/app/Event.lm': readFileSync(
            new URL('../examples/platforms/go-chat/apps/Event.lm', import.meta.url),
            'utf8',
        ),
    });

const expectedCommands = [
    'register:ada:secret',
    'register:ada:secret',
    'rooms',
    'rooms',
    'say:hi 😀',
    'not JSON',
    'type:0|type:1',
    'case-arity:',
    'case-arity:',
    'union-tag:',
    'unknown:extra',
    'duplicate:tag',
    'union-tag:',
    '{"items":["ada"],"tag":"LoggedIn"}',
    '{"items":[["lobby","side"]],"tag":"Rooms"}',
    '{"items":["lobby","ada"],"tag":"Joined"}',
    '{"items":["lobby","bob"],"tag":"Left"}',
    '{"items":[["ada","bob"]],"tag":"Present"}',
    '{"items":[1,"lobby","ada","Zoë says \'hi\'; -- 😀"],"tag":"Message"}',
    '{"tag":"Ok"}',
    '{"items":["not a command"],"tag":"Failed"}',
];

const expectedShapes = [
    'ok:{"tag":"😀 Zoë","items":[1,2],"note":{"tag":"Some","value":{"tag":"Some","value":"x"}}}',
    'ok:{"tag":"tést","items":[3],"note":{"tag":"None"}}',
    'ok:{"tag":"a","items":[],"note":{"tag":"Some","value":{"tag":"None"}}}',
    'ok:{"tag":"a","items":[],"note":{"tag":"None"}}',
    'duplicate:tag',
    'duplicate:items',
    'unknown:aaa|unknown:zzz',
    'missing:items',
    'option-tag:note',
    'ok:{"tag":"Ping"}',
    'ok:{"tag":"Ping"}',
    'case-arity:',
    'ok:{"items":["hi",7],"tag":"Say"}',
    'ok:{"items":["hi",7],"tag":"Say"}',
    'case-arity:',
    'case-arity:',
    'case-arity:',
    'union-tag:',
    'unknown:extra',
    'ok:{"ratio":42,"big":18446744073709551615,"maybe":{"tag":"None"}}',
    'non-finite:ratio',
    'ok:{"ratio":-0,"big":1,"maybe":{"tag":"Some","value":-9223372036854775808}}',
    'ok:{"ratio":1.7976931348623157e+308,"big":0,"maybe":{"tag":"None"}}',
    'non-finite:ratio',
    'ok:{"ratio":5e-324,"big":0,"maybe":{"tag":"None"}}',
    'integer-range:big',
    'type:ratio',
    'ok:{"n":9007199254740993}',
    'ok:{"n":9223372036854775807}',
    'ok:{"n":-9223372036854775808}',
    'integer-range:n',
    'canonical-integer:n',
    'duplicate:note.tag',
    'unknown:note.extra',
    'missing:note',
    'duplicate:note.value',
    'missing:tag|missing:items',
    'option-tag:note',
    'ok:{"label":"hi","count":3}',
    'ok:{"label":"hi","count":5}',
];

const expectedParser = [
    'ok:{"a":1,"a":2}',
    'ok:{"a":[true,false,null,-0,1.50e+2]}',
    'ok:[1,2,3]',
    'ok:"😀 Zoë"',
    'ok:"😀 Zoë"',
    'ok:"a\\"b\\\\c/d\b\f\n\r\t"',
    'ok:"\\u0001\\u001fé"',
    'ok:9007199254740993',
    'ok:-0.0e+10',
    'ok:123456789012345678901234567890',
    'parse:syntax:0:expected a value',
    'parse:syntax:0:invalid number',
    'parse:syntax:0:invalid number',
    'parse:syntax:0:invalid number',
    'parse:syntax:0:invalid number',
    'parse:syntax:0:invalid number',
    'parse:syntax:0:unexpected character',
    'parse:syntax:0:unexpected character',
    'parse:syntax:0:invalid number',
    'parse:syntax:0:invalid number',
    'parse:syntax:0:unexpected character',
    'parse:syntax:2:trailing characters after the document',
    'parse:syntax:3:unexpected character',
    'parse:syntax:3:expected , or ] in array',
    'parse:syntax:2:expected , or ] in array',
    'parse:syntax:7:expected a string key in object',
    'parse:syntax:5:expected : after object key',
    'parse:syntax:6:expected , or } in object',
    'parse:syntax:4:unterminated string',
    'parse:syntax:2:invalid escape',
    'parse:syntax:1:unpaired high surrogate',
    'parse:syntax:1:unpaired low surrogate',
    'parse:syntax:1:invalid low surrogate escape',
    'parse:syntax:5:expected a hexadecimal digit',
    'parse:syntax:2:unescaped control character in string',
    'parse:syntax:0:invalid literal',
    'parse:syntax:4:trailing characters after the document',
    'parse:syntax:0:invalid literal',
    'write:number:01',
    'ok:1e+2',
    'ok:{"tag":"Ok","a":1}',
    'ok:{"b":null,"a":true}',
];

const expectedLimits = [
    'ok:[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[[0]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]]',
    'write:deep',
    'ok',
    'deep',
    'ok',
    'deep',
    'large',
    'large',
    'large',
];

describe('Schema JSON codec: platformless fixtures', () => {
    it('resolves a bare `import Json` without a module loader', () => {
        const program = checkProgram(root('main.lm', 'import Json\nJson.maxBytes()'), {});
        expect(executeTypedProgram(program)).toBe(1048576);
    });

    it('decodes and encodes the real Command/Event schemas', () => {
        const program = checkProgram(root('commands.lm', read('commands.lm')), {
            host: commandsHost(),
        });
        expect(executeTypedProgram(program)).toEqual(expectedCommands);
    });

    it('covers records, nested options, payloads, exact integers and Floats', () => {
        const program = checkProgram(root('shapes.lm', read('shapes.lm')), {});
        expect(executeTypedProgram(program)).toEqual(expectedShapes);
    });

    it('parses and prints JSON directly with offsets and errors', () => {
        const program = checkProgram(root('parser.lm', read('parser.lm')), {});
        expect(executeTypedProgram(program)).toEqual(expectedParser);
    });

    it('enforces the documented nesting and document byte limits', () => {
        const program = checkProgram(root('limits.lm', read('limits.lm')), {});
        expect(executeTypedProgram(program)).toEqual(expectedLimits);
    });

    it('agrees on the command/event fixture across compiled backends and direct Wasm', async () => {
        const program = checkProgram(root('commands.lm', read('commands.lm')), {
            host: commandsHost(),
        });
        await compareModuleBackends(moduleBackendsWithWasm, program, expectedCommands);
    });

    it('agrees on the shape fixture across compiled backends and direct Wasm', async () => {
        const program = checkProgram(root('shapes.lm', read('shapes.lm')), {});
        await compareModuleBackends(moduleBackendsWithWasm, program, expectedShapes);
    });

    it('agrees on the parser fixture across compiled backends and direct Wasm', async () => {
        const program = checkProgram(root('parser.lm', read('parser.lm')), {});
        await compareModuleBackends(moduleBackendsWithWasm, program, expectedParser);
    });

    it('agrees on the limit fixture across compiled backends and direct Wasm', async () => {
        const program = checkProgram(root('limits.lm', read('limits.lm')), {});
        await compareModuleBackends(moduleBackendsWithWasm, program, expectedLimits);
    });
});
