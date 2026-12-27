pragma circom 2.1.6;
include "holder_threshold_v2_template.circom";
// Small deterministic test circuit only. Keys must never be used in production.
component main {public [root, snapshotVersion, holderCommitment, minFulfilled, maxBreached, contextId]} = HolderThresholdV2(2);
