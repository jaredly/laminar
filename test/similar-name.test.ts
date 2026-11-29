import { expect, it } from 'bun:test';
import { similarName } from '../src/frontend/similar-name.ts';

it('finds a name one edit away', () => {
    expect(similarName('Soem', ['None', 'Some'])).toBe('Some');
    expect(similarName('Sqare', ['Square'])).toBe('Square');
    expect(similarName('Squaree', ['Square'])).toBe('Square');
    expect(similarName('Sqiare', ['Squared', 'Sqaare'])).toBe('Sqaare');
});
it('does not guess at more, or from very short names', () => {
    expect(similarName('Triangle', ['Square', 'Circle'])).toBeUndefined();
    expect(similarName('Circle', ['Circle'])).toBeUndefined();
    expect(similarName('Ab', ['Ac'])).toBeUndefined();
});
