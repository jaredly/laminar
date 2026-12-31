/**
 * Boundary profile and ABI-version predicates. Pure data and functions with no imports, so the
 * platform manifest can validate adapters without depending on the checker or `boundary/`.
 */
/** The compiler-defined profiles this project implements (stage 2 renders their bindings). */
export type BoundaryProfile =
    | 'c-native'
    | 'c-android'
    | 'go-native'
    | 'ts-node'
    | 'ts-browser'
    /**
     * The direct Wasm backend driven by an authored Node host module. Its host side is
     * JavaScript, but its ABI is the private binary bridge, not a reference interface: it
     * supports only boundary ABI 1.
     */
    | 'wasm-direct-node'
    /**
     * The direct Wasm backend as an embedded product a page imports: the same ABI-1 bridge and
     * generated loader as `wasm-direct-node`, with a browser-safe loader (no stdin, no Node
     * features) and no launcher. The page passes the `.wasm` bytes or a compiled module.
     */
    | 'wasm-direct-browser';

/** Browser profiles produce embedded modules a page imports; they are never run directly. */
export const isBrowserProfile = (profile: BoundaryProfile): boolean =>
    profile === 'ts-browser' || profile === 'wasm-direct-browser';

/** The direct Wasm profiles: one backend, one bridge, two host environments. */
export const isDirectWasmProfile = (profile: BoundaryProfile): boolean =>
    profile === 'wasm-direct-node' || profile === 'wasm-direct-browser';

/** The TypeScript profiles: the program and its host are both JavaScript. */
export const isTsProfile = (profile: BoundaryProfile): boolean =>
    profile === 'ts-node' || profile === 'ts-browser';

/** The C profiles: the same emitter and reference bindings, different host products. */
export const isCNativeProfile = (profile: BoundaryProfile): profile is 'c-native' =>
    profile === 'c-native';

export const isCAndroidProfile = (profile: BoundaryProfile): profile is 'c-android' =>
    profile === 'c-android';

/** Profiles whose foreign side is C (native executables or Android packages). */
export const isCProfile = (profile: BoundaryProfile): profile is 'c-native' | 'c-android' =>
    isCNativeProfile(profile) || isCAndroidProfile(profile);
export type CProfile = 'c-native' | 'c-android';

/**
 * ABI 1 is the data-only boundary; ABI 2 adds top-level resource handles and call borrows; ABI 3
 * passes the program's runtime values by reference instead of converting them to and from a
 * structural public form.
 */
export const SUPPORTED_ABI_VERSIONS = [1, 2, 3] as const;
export const REFERENCE_ABI_VERSION = 3;

/** True for the ABI that passes runtime values by reference. */
export const isReferenceAbi = (abiVersion: number): boolean => abiVersion >= REFERENCE_ABI_VERSION;

/**
 * Whether a profile can have the reference interface, which needs a host that works on the
 * program's values where they are. The direct Wasm bridge encodes them instead; validation holds
 * it to ABI 1.
 */
export const abiAvailableOnProfile = (abiVersion: number, profile: BoundaryProfile): boolean =>
    !isReferenceAbi(abiVersion) || !isDirectWasmProfile(profile);
