// The one rule that turns a Laminar name into the name an adapter's host uses for it.
import { isCProfile, type BoundaryProfile } from '../abi-profiles.ts';

// A run of capitals is one word (`HTTP` in `readHTTPBody`), and digits stay with the word before.
const WORDS = /[A-Z]+(?![a-z])[0-9]*|[A-Z]?[a-z0-9]+/g;

const capitalized = (word: string): string => word[0]!.toUpperCase() + word.slice(1);

/**
 * The foreign name of a hosted operation (`Console.print`) or an entry (`platformRun`):
 * `console_print` in C, `ConsolePrint` in Go, `consolePrint` in TypeScript and direct Wasm hosts.
 * Undefined when a part has a character other than a letter, digit or underscore, or no letter
 * or digit at all: leaving those out would hide that the two names differ.
 */
export function foreignName(laminarName: string, profile: BoundaryProfile): string | undefined {
    const words: string[] = [];
    for (const part of laminarName.split('.')) {
        const found = /^\w+$/.test(part) ? part.match(WORDS) : null;
        if (!found) return undefined;
        words.push(...found);
    }
    if (isCProfile(profile)) return words.map((word) => word.toLowerCase()).join('_');
    const pascal = words.map(capitalized);
    if (profile !== 'go-native') pascal[0] = words[0]!.toLowerCase();
    return pascal.join('');
}
