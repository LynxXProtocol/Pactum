pragma circom 2.1.6;

include "holder_threshold_v2_template.circom";

// Public signal order is output first, followed by these inputs.
component main {public [root, snapshotVersion, holderCommitment, minFulfilled, maxBreached, contextId]} = HolderThresholdV2(16);
