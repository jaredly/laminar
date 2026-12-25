import { expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The scripted todo session in examples/state/main.lm. Each target must print exactly these lines.
const root = fileURLToPath(new URL('../../', import.meta.url));
const example = 'examples/state/main.lm';

const expected = `add milk (node 1), List:
  1 [ ] milk
add bread after milk (node 2), List:
  1 [ ] milk
  2 [ ] bread
rename the list (node 3), Groceries:
  1 [ ] milk
  2 [ ] bread
rename milk (node 4), Groceries:
  1 [ ] whole milk
  2 [ ] bread
rename milk to nothing: refused, nothing changed
move bread first (node 5), Groceries:
  2 [ ] bread
  1 [ ] whole milk
preview: milk to the top (node 5), Groceries:
  1 [ ] whole milk
  2 [ ] bread
cancel (node 5), Groceries:
  2 [ ] bread
  1 [ ] whole milk
tick milk (node 6), Groceries:
  2 [ ] bread
  1 [x] whole milk
undo (node 5), Groceries:
  2 [ ] bread
  1 [ ] whole milk
add eggs on a new branch (node 7), Groceries:
  2 [ ] bread
  1 [ ] whole milk
  3 [ ] eggs
jump back to node 6 (node 6), Groceries:
  2 [ ] bread
  1 [x] whole milk
`;

function printedBy(target: 'reference' | 'ts'): string {
    const child = spawnSync(
        process.execPath,
        ['cli/laminar.ts', 'run', example, '--target', target, '--type-errors', 'strict'],
        { cwd: root, encoding: 'utf8' },
    );
    expect({ target, status: child.status, stderr: child.stderr }).toEqual({
        target,
        status: 0,
        stderr: '',
    });
    return child.stdout;
}

it('reference prints the scripted session', () => {
    expect(printedBy('reference')).toBe(expected);
}, 120_000);

it('TypeScript prints the scripted session', () => {
    expect(printedBy('ts')).toBe(expected);
}, 120_000);
