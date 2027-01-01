import { importNode } from '../reachable.ts';
import type { GoFunction } from '../syntax.ts';

/**
 * The function that prints a result of a test program. A finite Float is printed by `display`, the
 * program's recorded function (see `ConcreteProgram.floatDisplay`); NaN, the infinities and -0 keep
 * their object spellings.
 */
export const printNumber = (display: string): GoFunction => ({
    signature: 'func printNumber(x float64)',
    uses: [importNode('fmt'), importNode('math'), display],
    body: [
        {
            head: 'if math.IsNaN(x)',
            body: ['fmt.Print("{\\"number\\":\\"NaN\\"}")'],
        },
        {
            head: 'else if math.IsInf(x, 1)',
            body: ['fmt.Print("{\\"number\\":\\"Infinity\\"}")'],
        },
        {
            head: 'else if math.IsInf(x, -1)',
            body: ['fmt.Print("{\\"number\\":\\"-Infinity\\"}")'],
        },
        {
            head: 'else if x == 0 && math.Signbit(x)',
            body: ['fmt.Print("{\\"number\\":\\"-0\\"}")'],
        },
        {
            head: 'else',
            body: [`fmt.Print(${display}(x))`],
        },
    ],
});

export const printInt: GoFunction = {
    signature: 'func printInt(x int64)',
    uses: [importNode('fmt')],
    body: ['fmt.Print(x)'],
};
