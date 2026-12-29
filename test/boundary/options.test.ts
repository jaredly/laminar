// Platform unions 07, stage 1: `Option(t)` is an ordinary declared nominal sum at the boundary.
// It needs no flag, no special case in the transfer policy and no profile-specific shape: it is
// validated and planned by the nominal-sum path (see nominal-sums.test.ts for that path).
import { describe, expect, it } from 'bun:test';
import type { BoundaryProfile } from '@/src/boundary/types.ts';
import type { ValidatedBoundary } from '@/src/boundary/index.ts';
import { buildFixture, validateFixture } from './helpers.ts';

const PROFILES: readonly BoundaryProfile[] = [
    'c-native',
    'go-native',
    'ts-node',
    'ts-browser',
    'wasm-direct-node',
    'wasm-direct-browser',
];

/** A checked module `Host` whose declarations are `body`, with one hosted operation `at`. */
function sourceFixture(body: string, profile: BoundaryProfile = 'c-native') {
    const fixture = buildFixture({
        modules: {
            '/app/Host.lm': `type Host = {}\nimpl Host {\n${body}\n}`,
            '/app/main.lm': `import Host
fn main() { () }
()`,
        },
        operations: [{ module: '/app/Host.lm', name: 'Host.at', ownerId: 'cli' }],
    });
    fixture.spec.profile = profile;
    return fixture;
}

const result = (body: string, profile: BoundaryProfile = 'c-native') =>
    validateFixture(sourceFixture(body, profile));

const messages = (body: string, profile: BoundaryProfile = 'c-native') => {
    const outcome = result(body, profile);
    return outcome.ok ? [] : outcome.diagnostics.map((d) => [d.code, d.message]);
};

const validated = (body: string): ValidatedBoundary => {
    const outcome = result(body);
    if (!outcome.ok) throw Error(JSON.stringify(outcome.diagnostics.map((d) => d.message)));
    return outcome.value;
};

/** Option is accepted: no diagnostic names it or is an unsupported-nominal refusal of it. */
const acceptsOption = (body: string, profile: BoundaryProfile) =>
    messages(body, profile).every(
        ([code, message]) =>
            code !== 'boundary/unsupported-nominal' && !message!.includes('Option'),
    );

const shapes = [
    {
        name: 'a parameter and a result',
        body: `    at :: (Option(String)) => Option(String)
    fn at(o) { o }`,
    },
    {
        name: 'a record field',
        body: `    type Rec = {name: Option(String), n: Int}
    at :: (Rec) => Rec
    fn at(r) { r }`,
    },
    {
        name: 'a list element',
        body: `    at :: (List(Option(Int))) => List(Option(Int))
    fn at(xs) { xs }`,
    },
    {
        name: 'a vector element',
        body: `    at :: (Vector(Option(Int))) => Vector(Option(Int))
    fn at(xs) { xs }`,
    },
    {
        name: 'a union payload',
        body: `    at :: (String) => [Found(Option(String)), Missing]
    fn at(s) { Missing }`,
    },
    {
        name: 'Option(Option(String))',
        body: `    at :: (Option(Option(String))) => Option(Option(String))
    fn at(o) { o }`,
    },
    {
        name: 'Option of a recursive type',
        body: `    type Tree = [Leaf(Int), Branch(List(Tree))]
    at :: (Option(Tree)) => Option(Tree)
    fn at(t) { t }`,
    },
    {
        name: 'an Option field inside a recursive record',
        body: `    type Node = {value: Option(Int), next: Option(Node)}
    at :: (Node) => Node
    fn at(n) { n }`,
    },
];

describe('Option at the boundary: acceptance', () => {
    for (const { name, body } of shapes)
        for (const profile of PROFILES)
            it(`accepts Option as ${name} on ${profile}`, () => {
                expect(acceptsOption(body, profile)).toBe(true);
            });
});

describe('Option at the boundary: payload diagnostics', () => {
    it('reports a bad payload at its case and payload position', () => {
        const diagnostics = messages(`    at :: (Option(Char)) => Int
    fn at(o) { 0 }`);
        expect(diagnostics.map(([code]) => code)).toEqual(['boundary/unsupported-type']);
        expect(diagnostics[0]![1]).toContain('case "Some".payload 0');
    });

    it('reports a tuple payload inside an option at the payload path', () => {
        const diagnostics = messages(`    at :: (Option((Int, Int))) => Int
    fn at(o) { 0 }`);
        expect(diagnostics.map(([code]) => code)).toEqual(['boundary/unsupported-tuple']);
        expect(diagnostics[0]![1]).toContain('case "Some".payload 0');
    });

    it('reports a function payload inside an option', () => {
        const diagnostics = messages(`    at :: (Option((Int) => Int)) => Int
    fn at(o) { 0 }`);
        expect(diagnostics.map(([code]) => code)).toContain('boundary/function-field');
    });
});

describe('Option: identity', () => {
    const fingerprint = (body: string) => validated(body).abiFingerprint;

    it('distinguishes Option(Int) from Option(String)', () => {
        const int = fingerprint(`    at :: (Option(Int)) => Int
    fn at(o) { 0 }`);
        const string = fingerprint(`    at :: (Option(String)) => Int
    fn at(o) { 0 }`);
        expect(int).not.toBe(string);
    });

    it('is not the structural union [Some(t), None]', () => {
        const option = fingerprint(`    at :: (Option(Int)) => Int
    fn at(o) { 0 }`);
        const structural = fingerprint(`    at :: ([Some(Int), None]) => Int
    fn at(o) { 0 }`);
        expect(option).not.toBe(structural);
    });

    it('is stable across calls', () => {
        const body = `    at :: (Option(Int)) => Int
    fn at(o) { 0 }`;
        expect(fingerprint(body)).toBe(fingerprint(body));
    });
});
