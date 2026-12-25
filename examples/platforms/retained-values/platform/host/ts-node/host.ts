// The hosted operations of the keeper platform, as plain TypeScript. `LmHostOperations` is imported
// as a TYPE only: this module never imports the program, so there is no initialization cycle and
// the same module can supply any number of program instances, each with its own implementation.
import type { LmHostOperations } from '../../laminar_generated/bindings.js';

/** What one implementation saw, for the report. */
export type Seen = { texts: string[]; tags: string[][] };

/**
 * `Host.note :: (Reading) ={!Observe}> Int`. The argument is the program's own `Reading` value:
 * a boxed record whose fields the host reads directly (`items[0]`), with `tags` the program's
 * list cells. The acknowledgement is `seq * scale`, so two instances are told apart by their scale.
 */
export function createOperations(scale: number, seen: Seen): LmHostOperations {
    return {
        hostNote(reading) {
            const fields = reading.items[0];
            seen.texts.push(fields.text);
            const tags: string[] = [];
            for (let cell = fields.tags; cell.tag === 'cons'; cell = cell.items[1])
                tags.push(cell.items[0]);
            seen.tags.push(tags);
            return fields.seq * scale;
        },
    };
}
