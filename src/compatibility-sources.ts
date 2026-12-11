/** Versioned bundled package snapshots; mode changes ownership spelling, never identity. */
export const compatibilityDeclarationSources: Readonly<Record<string, string>> = Object.freeze({
    '/laminar/compatibility/v1/Console.lm':
        'type Console := {}\nimpl Console {\n    effect Stdout\n    hosted print :: (String) ={[IoError({message: String, operation: String, resource: String})], !Stdout}> ()\n    hosted write :: (String) ={[IoError({message: String, operation: String, resource: String})], !Stdout}> ()\n}\n',
    '/laminar/compatibility/v1/Runtime.lm':
        'type Runtime := {}\nimpl Runtime {\n    effect Heap\n    hosted heapsize :: () ={!Heap}> Int\n}\n',
});
export const compatibilityDualDeclarationSources: Readonly<Record<string, string>> = Object.freeze({
    '/laminar/compatibility/v1/Console.lm':
        'type Console := {}\nimpl Console {\n    effect Stdout\n    hosted print :: (String) ={[IoError({message: String, operation: String, resource: String})], !Stdout}> mut ()\n    hosted write :: (String) ={[IoError({message: String, operation: String, resource: String})], !Stdout}> mut ()\n}\n',
    '/laminar/compatibility/v1/Runtime.lm':
        'type Runtime := {}\nimpl Runtime {\n    effect Heap\n    hosted heapsize :: () ={!Heap}> mut Int\n}\n',
});
