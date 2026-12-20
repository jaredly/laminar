import { Locals } from '@/src/backend/imperative/locals.ts';
import { goSyntaxMentioning } from './syntax.ts';

/** The shared expression/declaration passes, spelling synthesized code as Go. `mention` is told
 * of each package a spelled constant needs. */
export class GoLocals extends Locals {
    constructor(mention: (path: string) => void = () => {}) {
        super(goSyntaxMentioning(mention));
    }
}
