import { importNode } from '../reachable.ts';
import type { GoFunction } from '../syntax.ts';

/** The functions that print the results of a test program. */
export const printNumber: GoFunction = {
    signature: 'func printNumber(x float64)',
    uses: [importNode('fmt'), importNode('math'), importNode('strconv')],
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
            body: ["fmt.Print(strconv.FormatFloat(x, 'g', -1, 64))"],
        },
    ],
};

export const printInt: GoFunction = {
    signature: 'func printInt(x int64)',
    uses: [importNode('fmt')],
    body: ['fmt.Print(x)'],
};
