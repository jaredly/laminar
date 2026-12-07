/** Versioned bundled package snapshots; mode changes ownership spelling, never identity. */
export const compatibilityDeclarationSources: Readonly<Record<string, string>> = Object.freeze({
    '/laminar/compatibility/v1/Console.lm':
        'type Console := {}\nimpl Console {\n    effect Stdout\n    effect Stdin\n    hosted print :: (String) ={[IoError({message: String, operation: String, resource: String})], !Stdout}> ()\n    hosted write :: (String) ={[IoError({message: String, operation: String, resource: String})], !Stdout}> ()\n    hosted getInput :: (String) ={[IoError({message: String, operation: String, resource: String})], ![Stdin, Stdout]}> String\n    hosted waitKey :: (Int) ={[IoError({message: String, operation: String, resource: String})], ![Stdin, Stdout]}> String\n}\n',
    '/laminar/compatibility/v1/File.lm':
        'type File := {}\nimpl File {\n    effect FileRead\n    effect FileWrite\n    hosted readBytes :: (String) ={[IoError({message: String, operation: String, resource: String})], !FileRead}> Vector(U8)\n    hosted writeFile :: (String, Vector(Int)) ={[InvalidByte({index: Int, value: Int}), IoError({message: String, operation: String, resource: String})], !FileWrite}> ()\n    hosted writeBytes :: (String, ~Vector(U8)) ={[IoError({message: String, operation: String, resource: String})], !FileWrite}> ()\n}\n',
    '/laminar/compatibility/v1/Network.lm':
        'type Network := {}\nimpl Network {\n    effect Network\n    hosted listen :: (Int) ={[InvalidPort(Int), IoError({message: String, operation: String, resource: String})], !Network}> Int\n    hosted accept :: (Int) ={[InvalidHandle({handle: Int, operation: String}), IoError({message: String, operation: String, resource: String})], !Network}> Int\n    hosted recv :: (Int) ={[InvalidHandle({handle: Int, operation: String}), IoError({message: String, operation: String, resource: String})], !Network}> String\n    hosted send :: (Int, String) ={[InvalidHandle({handle: Int, operation: String}), IoError({message: String, operation: String, resource: String})], !Network}> ()\n    hosted closeHandle :: (Int) ={[InvalidHandle({handle: Int, operation: String}), IoError({message: String, operation: String, resource: String})], !Network}> ()\n}\n',
    '/laminar/compatibility/v1/Task.lm':
        'type Task := {}\nimpl Task {\n    effect Spawn\n    hosted spawn :: (() ={!e}> ()) ={![Spawn, ...e]}> ()\n}\n',
    '/laminar/compatibility/v1/Channel.lm':
        'type Channel := {}\nimpl Channel {\n    effect Channel\n    hosted chanNew :: () ={!Channel}> Chan(a)\n    hosted chanSend :: (Chan(a), a) ={!Channel}> ()\n    hosted chanRecv :: (Chan(a)) ={!Channel}> a\n}\n',
    '/laminar/compatibility/v1/Clock.lm':
        'type Clock := {}\nimpl Clock {\n    effect Sleep\n    hosted sleep :: (Int) ={!Sleep}> ()\n}\n',
    '/laminar/compatibility/v1/Random.lm':
        'type Random := {}\nimpl Random {\n    effect Random\n    hosted random :: (Int) ={[InvalidRandomBound(Int)], !Random}> Int\n}\n',
    '/laminar/compatibility/v1/Runtime.lm':
        'type Runtime := {}\nimpl Runtime {\n    effect Heap\n    hosted heapsize :: () ={!Heap}> Int\n}\n',
});
export const compatibilityDualDeclarationSources: Readonly<Record<string, string>> = Object.freeze({
    '/laminar/compatibility/v1/Console.lm':
        'type Console := {}\nimpl Console {\n    effect Stdout\n    effect Stdin\n    hosted print :: (String) ={[IoError({message: String, operation: String, resource: String})], !Stdout}> mut ()\n    hosted write :: (String) ={[IoError({message: String, operation: String, resource: String})], !Stdout}> mut ()\n    hosted getInput :: (String) ={[IoError({message: String, operation: String, resource: String})], ![Stdin, Stdout]}> mut String\n    hosted waitKey :: (Int) ={[IoError({message: String, operation: String, resource: String})], ![Stdin, Stdout]}> mut String\n}\n',
    '/laminar/compatibility/v1/File.lm':
        'type File := {}\nimpl File {\n    effect FileRead\n    effect FileWrite\n    hosted readBytes :: (String) ={[IoError({message: String, operation: String, resource: String})], !FileRead}> mut Vector(U8)\n    hosted writeFile :: (String, mut Vector(Int)) ={[InvalidByte({index: Int, value: Int}), IoError({message: String, operation: String, resource: String})], !FileWrite}> mut ()\n    hosted writeBytes :: (String, ~Vector(U8)) ={[IoError({message: String, operation: String, resource: String})], !FileWrite}> mut ()\n}\n',
    '/laminar/compatibility/v1/Network.lm':
        'type Network := {}\nimpl Network {\n    effect Network\n    hosted listen :: (Int) ={[InvalidPort(Int), IoError({message: String, operation: String, resource: String})], !Network}> mut Int\n    hosted accept :: (Int) ={[InvalidHandle({handle: Int, operation: String}), IoError({message: String, operation: String, resource: String})], !Network}> mut Int\n    hosted recv :: (Int) ={[InvalidHandle({handle: Int, operation: String}), IoError({message: String, operation: String, resource: String})], !Network}> mut String\n    hosted send :: (Int, String) ={[InvalidHandle({handle: Int, operation: String}), IoError({message: String, operation: String, resource: String})], !Network}> mut ()\n    hosted closeHandle :: (Int) ={[InvalidHandle({handle: Int, operation: String}), IoError({message: String, operation: String, resource: String})], !Network}> mut ()\n}\n',
    '/laminar/compatibility/v1/Task.lm':
        'type Task := {}\nimpl Task {\n    effect Spawn\n    hosted spawn :: (mut () ={!e}> mut ()) ={![Spawn, ...e]}> mut ()\n}\n',
    '/laminar/compatibility/v1/Channel.lm':
        'type Channel := {}\nimpl Channel {\n    effect Channel\n    hosted chanNew :: () ={!Channel}> mut Chan(a)\n    hosted chanSend :: (Chan(a), mut a) ={!Channel}> mut ()\n    hosted chanRecv :: (Chan(a)) ={!Channel}> mut a\n}\n',
    '/laminar/compatibility/v1/Clock.lm':
        'type Clock := {}\nimpl Clock {\n    effect Sleep\n    hosted sleep :: (Int) ={!Sleep}> mut ()\n}\n',
    '/laminar/compatibility/v1/Random.lm':
        'type Random := {}\nimpl Random {\n    effect Random\n    hosted random :: (Int) ={[InvalidRandomBound(Int)], !Random}> mut Int\n}\n',
    '/laminar/compatibility/v1/Runtime.lm':
        'type Runtime := {}\nimpl Runtime {\n    effect Heap\n    hosted heapsize :: () ={!Heap}> mut Int\n}\n',
});
