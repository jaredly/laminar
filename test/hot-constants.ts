import { constantName } from '../src/constants.ts';
import { constantEvaluationHooks } from '../src/eval-constants.ts';
import { registerPlaygroundFiles } from '../web/bundled-platforms.ts';

export function mountNumbers(value: number) {
    registerPlaygroundFiles({
        '/playground/HotNumbers.lm': `// laminar: dual
type HotNumbers := []
impl HotNumbers { fn value() { ${value} } }`,
    });
}

export const hotConstants = (other: number) => `// laminar: dual
app { pf: platform "./platforms/demo-io" }
import HotNumbers
const pair = (HotNumbers.value(), 6)
const sibling = 3
fn other() { ${other} }
fn main() { () }
`;

export function observeInitializers(run: (take: () => string[]) => void) {
    const previous = constantEvaluationHooks.settled;
    const settled: string[] = [];
    constantEvaluationHooks.settled = (definition) => settled.push(constantName(definition));
    try {
        run(() => settled.splice(0));
    } finally {
        if (previous) constantEvaluationHooks.settled = previous;
        else delete constantEvaluationHooks.settled;
    }
}
