// What a command prints when it fails, whichever phase or tool threw.
import { BackendDiagnostic } from './backend/target.ts';
import { CompileError } from './frontend.ts';

/** `error` as text for someone who asked for `file` to be compiled. */
export function describeError(
    error: unknown,
    file: string,
    render = (e: CompileError) => e.render(file, { color: false }),
): string {
    if (error instanceof CompileError)
        return error.stage === 'usage' && !error.sources ? error.message : render(error);
    if (error instanceof BackendDiagnostic && error.source)
        // A reached trap in process reads as it does from a compiled program.
        return `laminar trap [${error.code}]: ${error.message}\n${error.source.file}:${error.source.span.start}-${error.source.span.end}`;
    if (error instanceof BackendDiagnostic)
        return `${file}: error [${error.code}]: ${error.message}`;
    if (error instanceof Error && error.name === 'DistributionError')
        return `${file}: error [${(error as Error & { code: string }).code}]: ${error.message}`;
    return `${file}: ${error instanceof Error ? error.message : String(error)}`;
}
