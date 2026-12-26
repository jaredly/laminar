// Golden fingerprints for recursive and cross-module schemas
// (docs/plans/schema-spec-unification.md, phase 3).
//
// Fingerprints key portable artifacts and caches, so these exact values are a stable contract:
// they must not change with internal refactors. A deliberate change needs a recorded reason and
// a bump of `schemaEncodingVersion` (or `schemaTransportVersion` for a wire-format change).
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { fixtures } from './support/schema-conformance/fixtures.ts';
import { shapesOf } from './support/schema-conformance/harness.ts';
import {
    schemaEncodingVersion,
    schemaFingerprint,
    schemaTransportVersion,
} from '../src/schema/spec.ts';

setDefaultTimeout(120_000);

/** Every published shape of each selected fixture, keyed by canonical identity. */
const goldens: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    recordDefaults: {
        '@%2Fapp%2FSettings%2Elm@Inner':
            '9b64c18b54ac769a447da1fb49ccfdfdd13afd960854286cf9e5f1169ee9594c',
        '@%2Fapp%2FSettings%2Elm@Mode':
            'ae57a7042dbef7e717252d4d4ed7b8daf6a134e3a9af2c760d440e927554fbab',
        '@%2Fapp%2FSettings%2Elm@Settings':
            '5159c8970f91b99ec6dbd88193e078c329ae8c683cee79f49f848f5144beb861',
        '@%2Fapp%2FSettings%2Elm@UserId':
            'e7d133e30890ac565c5a49b13c747232fe49a989824e469b20decc6bbb34df4e',
    },
    importedDefault: {
        '@%2Fapp%2FE%2Elm@E': '409506a5ee9b643760544cfe09e20f021dbb2db5e981b53b4ac9f343cbbbd5a6',
        '@%2Fapp%2FX%2Elm@X': 'db3a92bdf0d1888dad23dcc8a83e9b72fe9f3c1dd19ae2c74d5f47f674e9cb84',
    },
    nominalWrappers: {
        '@%2Fapp%2FUserId%2Elm@UserId':
            '747890edfd1af249162d1c604d7e354127a10431faf10e69b86d02cab7eebbf3',
    },
    nominalList: {
        '@%2Fapp%2FNames%2Elm@Names':
            'a77da99de9ab94c1f56ae76b0e969d0032749233283693dc6aabc010acf6d478',
    },
    crossModuleUnions: {
        '@%2Fapp%2FModel%2Elm@Model':
            '2064b6be4ea0df88fd36d4ca17761a116ff41b875a72f65b917e38d30b2ef80d',
        '@%2Fapp%2FShape%2Elm@Shape':
            'ebee343511f065bf4635b0ebee69e15cf012fb84244f1a91efeee280d4d17066',
        '@%2Fapp%2FShape%2Elm@Shape2':
            'cbd730478c8dda25fb92f50c376597c552c537c29f0efe2dd006075341b401f9',
        '@%2Fapp%2FShape%2Elm@Tag':
            '8bbdb8160163a770a14ed4648d157e927fe75995ccd8f3d6d47a00ebe12b93be',
    },
    recursiveTree: {
        '@%2Fapp%2FTree%2Elm@Tree':
            'cad8de967e043395f8723b3e85c25ee370dd3bb5b2b9060135e03a3bad4a214b',
    },
    recursiveChain: {
        '@%2Fapp%2FChain%2Elm@Chain':
            '9d705a8aa09e50e802a5a239b7f5853cb80b9b1cfe011d422d544cb0cfa6d0ed',
    },
    mutualRecursion: {
        '@%2Fapp%2FA%2Elm@A': 'bfd2aa797ec9b4f735eaf786dc80f6465309d51fa17bb257a9756631d6b9cb8f',
        '@%2Fapp%2FA%2Elm@B': '2c2fae5d173ba366e632cbee5ee4ac35defd55472a1096cf75c40a343c8f7754',
    },
    recursiveDoc: {
        '@%2Fapp%2FDoc%2Elm@Doc':
            '657732caab135388952d37197dbbb910ff457fa5be3512c41c7d096263ac6665',
        '@%2Fapp%2FTree%2Elm@Tree':
            'cad8de967e043395f8723b3e85c25ee370dd3bb5b2b9060135e03a3bad4a214b',
    },
    recursiveForest: {
        '@%2Fapp%2FForest%2Elm@Forest':
            'f50e1fe0745e674ad2088230948b4ff0511a89ee9a88a5573507dec37a5a5fa4',
        '@%2Fapp%2FTree%2Elm@Tree':
            'cad8de967e043395f8723b3e85c25ee370dd3bb5b2b9060135e03a3bad4a214b',
    },
    wireConversion: {
        '@%2Fapp%2FPublicWire%2Elm@PublicWire':
            'bd855251329cc61ef51670311717a707cef105a3251321f2ff6620808449bb8d',
        '@%2Fapp%2FToken%2Elm@Token':
            '1c3367c1ce7e11882ca89c307cf7e2a5c4e38b0b2135091c2f39e26d1608e271',
    },
    crossModuleNominal: {
        '@%2Fapp%2FInner%2Elm@Inner':
            'e5eea72c9b886ca7ddc5fd2df1220414f2103b6c108a3adfa145063b93227945',
        '@%2Fapp%2FSettings%2Elm@Local':
            'bdb9a2cd8f2902dd900118c566b76ec0a515e36c51afc2566672cd340ddd4865',
        '@%2Fapp%2FSettings%2Elm@Settings':
            'ccdf9d68d012cb1c60355561fec78aee19cb0768140d64e8a25a4302e75f937c',
    },
};

describe('schema spec golden fingerprints (phase 3)', () => {
    it('pins the encoding and transport versions', () => {
        expect(schemaEncodingVersion).toBe(4);
        expect(schemaTransportVersion).toBe(3);
    });

    it('pins fingerprints for recursive and cross-module fixtures', () => {
        for (const [name, expected] of Object.entries(goldens)) {
            const fixture = fixtures.find((one) => one.name === name);
            if (!fixture) throw Error(`No fixture named ${name}`);
            const shapes = shapesOf(fixture);
            expect([...shapes.keys()].sort()).toEqual(Object.keys(expected).sort());
            for (const [identity, fingerprint] of Object.entries(expected))
                expect(schemaFingerprint(identity, shapes)).toBe(fingerprint);
        }
    });
});
