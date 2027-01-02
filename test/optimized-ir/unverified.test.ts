// What a normal run does, in a child process, since this one has LAMINAR_VERIFY_IR set: nothing is
// frozen, and nothing relies on it being so.
import { expect, test } from 'bun:test';

const probe = `
import { checkSource } from './test/backend/checked-source.ts';
import { executeTypedProgram } from './src/eval-typed.ts';
import { factsOf } from './src/optimized-ir/facts.ts';
import { prepareProgram } from './src/optimized-ir/optimize.ts';
import { verifyOptimizedProgram } from './src/optimized-ir/verify.ts';
import { graphNodes } from './src/optimized-ir/walk.ts';
import { verifyIR } from './src/verification.ts';

const program = checkSource(\`
const table = [1, 2, 3]
fn inc(mut ~x) {x = x + 1}
{let mut x = 2
inc(~x)
let f = fn (y) { y + x }
(f(x), table, table)}\`);
const frozen = (value) => graphNodes(value).filter(Object.isFrozen).length;
const before = JSON.stringify(program);
const first = JSON.stringify(executeTypedProgram(program), (_, v) => typeof v === 'bigint' ? String(v) : v);
const second = JSON.stringify(executeTypedProgram(program), (_, v) => typeof v === 'bigint' ? String(v) : v);
const unchanged = JSON.stringify(program) === before;

const optimized = prepareProgram(program);
verifyOptimizedProgram(optimized);
const body = JSON.stringify(optimized.body);
const names = ['instructions', 'checked', 'storage', 'completions', 'blocks', 'uses'];
const same = factsOf(optimized) === factsOf(optimized) &&
    names.every((name) => factsOf(optimized)[name] === factsOf({ ...optimized })[name]);
const other = structuredClone(optimized.body);
executeTypedProgram(optimized.body);
console.log(JSON.stringify({
    verifyIR,
    constants: program.constants?.length,
    frozenProgram: frozen(program),
    frozenOptimized: frozen(optimized),
    frozenFacts: frozen(names.map((name) => factsOf(optimized)[name])),
    first,
    agree: first === second,
    unchanged,
    sameFacts: same,
    rereadsOthers: factsOf({ body: other }) !== factsOf({ body: other }),
    bodyUnchanged: JSON.stringify(optimized.body) === body,
}));
`;

test('a normal run freezes no program, keeps its facts, and evaluates it without changing it', () => {
    const env = { ...process.env };
    delete env.LAMINAR_VERIFY_IR;
    const child = Bun.spawnSync([process.execPath, '--eval', probe], {
        cwd: `${import.meta.dir}/../..`,
        env,
        stdout: 'pipe',
        stderr: 'pipe',
    });
    expect(child.stderr.toString()).toBe('');
    expect(JSON.parse(child.stdout.toString())).toEqual({
        verifyIR: false,
        constants: 1,
        frozenProgram: 0,
        frozenOptimized: 0,
        frozenFacts: 0,
        first: expect.any(String),
        agree: true,
        unchanged: true,
        sameFacts: true,
        rereadsOthers: true,
        bodyUnchanged: true,
    });
});
