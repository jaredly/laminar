// Deterministic assembly key for stage 4. It deliberately over-invalidates: emitted content,
// every host file in the declared source/include/module trees (including vendor contents),
// assets, recipes, target/toolchain/SDK identities, effective options and the sanitized build
// environment all participate. Stage 3 does not implement cache storage or reuse.
import { stableHash } from '@/src/stable-hash.ts';
import { canonicalJson } from '../fingerprint.ts';
import { compareCodePoints } from '../../core/text.ts';

export type AssemblyFingerprintFile = {
    readonly path: string;
    readonly role: string;
    readonly sha256: string;
};

export type AssemblyFingerprintInput = {
    readonly buildFlags?: readonly string[];
    readonly cacheSalt?: string;
    readonly runtime?: readonly string[];
    readonly ownerId?: string;
    readonly adapterId?: string;
    readonly exports?: readonly string[];
    readonly profile: string;
    readonly targetKey: string;
    readonly abiVersion: number;
    readonly generatorVersion: number;
    readonly abiFingerprint: string;
    readonly emitted: readonly AssemblyFingerprintFile[];
    readonly hostInputs: readonly { readonly path: string; readonly sha256: string }[];
    readonly assets: readonly {
        readonly source: string;
        readonly destination: string;
        readonly sha256: string;
    }[];
    readonly toolchain: { readonly id: string; readonly fingerprint: string | null };
    readonly sdk: { readonly id: string; readonly fingerprint: string | null } | null;
    readonly mode: 'emit' | 'build';
    readonly optimization: number | string;
    readonly sanitizers: readonly string[];
    readonly environmentFingerprint: string;
    /** The direct Wasm private bridge version; absent for profiles that have no bridge. */
    readonly bridgeVersion?: number;
};

/**
 * SHA-256 over canonical JSON. File order is normalized by path; arrays that already have a
 * semantic order (none in this input) are preserved. No absolute paths or raw environment
 * values enter the fingerprint payload.
 */
export function computeAssemblyFingerprint(input: AssemblyFingerprintInput): string {
    const payload = {
        schemaVersion: 1,
        cacheSalt: input.cacheSalt ?? '',
        runtime: input.runtime ?? [],
        ownerId: input.ownerId ?? '',
        adapterId: input.adapterId ?? '',
        exports: input.exports ?? [],
        profile: input.profile,
        targetKey: input.targetKey,
        abiVersion: input.abiVersion,
        generatorVersion: input.generatorVersion,
        abiFingerprint: input.abiFingerprint,
        emitted: [...input.emitted]
            .map((file) => ({ path: file.path, role: file.role, sha256: file.sha256 }))
            .sort((a, b) => compareCodePoints(a.path, b.path)),
        hostInputs: [...input.hostInputs]
            .map((file) => ({ path: file.path, sha256: file.sha256 }))
            .sort((a, b) => compareCodePoints(a.path, b.path)),
        assets: [...input.assets]
            .map((asset) => ({
                source: asset.source,
                destination: asset.destination,
                sha256: asset.sha256,
            }))
            .sort((a, b) => compareCodePoints(a.destination, b.destination)),
        toolchain: {
            id: input.toolchain.id,
            fingerprint: input.toolchain.fingerprint,
        },
        sdk: input.sdk ? { id: input.sdk.id, fingerprint: input.sdk.fingerprint } : null,
        mode: input.mode,
        compilerOptions: {
            buildFlags: input.buildFlags ?? [],
            optimization: input.optimization,
            sanitizers: [...input.sanitizers].sort(compareCodePoints),
            bridgeVersion: input.bridgeVersion,
        },
        environmentFingerprint: input.environmentFingerprint,
    };
    return `sha256:${stableHash(canonicalJson(payload))}`;
}
