pragma circom 2.1.6;

include "poseidon.circom";
include "bitify.circom";
include "comparators.circom";
include "merkle.circom";

// Version 2 uses field-native Poseidon commitments. It is not compatible with
// the SHA-256 prototype in holder-bound-claim.ts.
template HolderThresholdV2(depth) {
    signal input root;
    signal input snapshotVersion;
    signal input holderCommitment;
    signal input minFulfilled;
    signal input maxBreached;
    signal input contextId;

    signal input holderSecret;
    signal input salt;
    signal input fulfilledCount;
    signal input breachedCount;
    signal input pathElements[depth];
    signal input pathIndices[depth];

    signal output claimNullifier;

    // Require nonzero secrets and a positive, bounded version.
    component secretZero = IsZero();
    secretZero.in <== holderSecret;
    secretZero.out === 0;
    component saltZero = IsZero();
    saltZero.in <== salt;
    saltZero.out === 0;
    component versionRange = Num2Bits(32);
    versionRange.in <== snapshotVersion;
    component versionZero = IsZero();
    versionZero.in <== snapshotVersion;
    versionZero.out === 0;

    component fulfilledRange = Num2Bits(32);
    fulfilledRange.in <== fulfilledCount;
    component breachedRange = Num2Bits(32);
    breachedRange.in <== breachedCount;
    component minRange = Num2Bits(32);
    minRange.in <== minFulfilled;
    component maxRange = Num2Bits(32);
    maxRange.in <== maxBreached;

    component fulfilledOk = GreaterEqThan(32);
    fulfilledOk.in[0] <== fulfilledCount;
    fulfilledOk.in[1] <== minFulfilled;
    fulfilledOk.out === 1;
    component breachedOk = LessEqThan(32);
    breachedOk.in[0] <== breachedCount;
    breachedOk.in[1] <== maxBreached;
    breachedOk.out === 1;

    // Distinct fixed domain tags are part of the v2 wire format.
    component commitment = Poseidon(3);
    commitment.inputs[0] <== 14701;
    commitment.inputs[1] <== holderSecret;
    commitment.inputs[2] <== salt;
    commitment.out === holderCommitment;

    component leaf = Poseidon(5);
    leaf.inputs[0] <== 14702;
    leaf.inputs[1] <== holderCommitment;
    leaf.inputs[2] <== fulfilledCount;
    leaf.inputs[3] <== breachedCount;
    leaf.inputs[4] <== snapshotVersion;

    component membership = MerkleInclusionProof(depth);
    membership.leaf <== leaf.out;
    for (var i = 0; i < depth; i++) {
        membership.pathElements[i] <== pathElements[i];
        membership.pathIndices[i] <== pathIndices[i];
    }
    membership.root === root;

    // The verifier supplies a session-specific context and atomically consumes
    // this deterministic nullifier after successful proof verification.
    component nullifier = Poseidon(5);
    nullifier.inputs[0] <== 14703;
    nullifier.inputs[1] <== holderSecret;
    nullifier.inputs[2] <== salt;
    nullifier.inputs[3] <== snapshotVersion;
    nullifier.inputs[4] <== contextId;
    claimNullifier <== nullifier.out;
}
