import { nominalSamples } from '../backend/nominal-samples.ts';
import { unionSamples } from '../backend/union-samples.ts';
import {
    nominalUnionSamples,
    wrapperSamples,
    recordFieldSamples,
    nominalRestSamples,
    linearWrapperSamples,
} from '../backend/nominal-union-samples.ts';
import { borrowedPatternSamples } from '../backend/borrowed-pattern-samples.ts';
import { borrowedNominalSamples } from '../backend/nominal-pattern-samples.ts';
import { lensBranchSamples } from '../backend/lens-branch-samples.ts';
import { callableJoinSamples } from '../backend/callable-join-samples.ts';
import { nativeJoinSamples } from '../backend/native-join-samples.ts';
import { storageJoinSamples } from '../backend/storage-join-samples.ts';
import { lensStorageJoinSamples } from '../backend/lens-storage-join-samples.ts';
import { aggregateJoinSamples } from '../backend/aggregate-join-samples.ts';
export const phase3Families = {
    nominalSamples,
    unionSamples,
    nominalUnionSamples,
    wrapperSamples,
    recordFieldSamples,
    nominalRestSamples,
    linearWrapperSamples,
    borrowedPatternSamples,
    borrowedNominalSamples: borrowedNominalSamples.map(([name, source, expected]) => ({
        name,
        source,
        expected,
    })),
    lensBranchSamples,
    callableJoinSamples,
    nativeJoinSamples,
    storageJoinSamples,
    lensStorageJoinSamples,
    aggregateJoinSamples,
};
