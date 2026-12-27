//! Per-address compliance score aggregation (Phase 4), and the V1 → V2 schema
//! migration that Phase C (Attestors) requires.
//!
//! # Legacy outcome counters
//!
//! `Reputation` and `ReputationV2` are legacy issuer-only outcome counters
//! (`fulfilled`, `late`, `breached`). They do not represent PACT-005 paid-history
//! categories: paid receipts, refunds, split resolutions, cancellations, self-dealing
//! exclusion, minimum history, and repeated-counterparty limits are defined by the
//! versioned off-chain policy `pact-005.v1` in `backend/src/reputation/paid-history`
//! and documented in `docs/paid-history-reputation.md`. Do not reinterpret these
//! counters as a paid completion guarantee or a subjective quality rating.
//!
//! # Two schemas, one contract ID
//!
//! * **V1** ([`Reputation`], key [`ReputationKey::Reputation`]) is the Phase B layout:
//!   three outcome counters and nothing else.
//! * **V2** ([`ReputationV2`], key [`ReputationKey::ReputationV2`]) adds the fields a
//!   Phase C scorer needs in order to weight a party-attested history differently
//!   from an Attestor-corroborated one.
//!
//! Adding `ReputationV2` as a *new variant* of the existing `ReputationKey` enum does
//! not disturb the encoding of already-written keys: `#[contracttype]` encodes an enum
//! variant as its name (an `ScVal::Symbol`), not as an ordinal, so existing
//! `Reputation(addr)` entries remain byte-identical and readable after the upgrade.
//!
//! # Why migration is not performed inside the upgrade transaction
//!
//! Rewriting every stored row during the upgrade invocation would make the cost of an
//! upgrade proportional to the number of addresses Pactum has ever scored. On any
//! ledger with real data that exceeds Soroban's per-transaction resource limits, so an
//! "iterate everything atomically" migration is a design that only works while the
//! contract is empty. What *is* made atomic is the schema switch itself: `upgrade`
//! flips the stored schema version and swaps the executable in one invocation, so
//! every read after that transaction is served under V2 semantics regardless of which
//! rows have physically been rewritten.
//!
//! Physical rewrites then happen by two complementary routes:
//!
//! 1. **Lazily**, when a row is next written ([`update_reputation`] migrates the row
//!    it is about to mutate).
//! 2. **In bounded batches**, via [`migrate_reputation_batch`], so a DAO can drain the
//!    backlog proactively instead of waiting for organic writes.
//!
//! Reads never depend on which route got there first: [`get_reputation_v2`] projects
//! an un-migrated V1 row up to V2 on the fly, so a caller cannot observe the
//! difference between a migrated and an un-migrated address.
//!
//! # Archived entries
//!
//! A persistent entry whose TTL has lapsed is archived, and an archived entry is *not*
//! readable as absent: the host aborts the invocation the moment it is touched. On the
//! network the transaction is rejected before the contract runs at all, because every
//! key an invocation reads must be live and in its footprint. This was verified
//! against the SDK's test host rather than assumed — see
//! `test_upgrade::test_archived_row_aborts_the_invocation`.
//!
//! Two consequences shape the code below:
//!
//! * The `None` branch on a storage read means "never written", and only that. It is
//!   not, and cannot be, an archived-entry fallback.
//! * Migration therefore cannot heal an archived row on its own. The operator must
//!   include `RestoreFootprint` for those keys in the same transaction as the
//!   migration call; the runbook in `docs/upgradeability.md` covers how to find them.
//!
//! What the contract *does* guarantee is that it never fabricates history: an address
//! with no live row is left alone rather than being written as an all-zero V2 row,
//! so a later restore-then-migrate still recovers the true counters.

use crate::commitments::{get_commitment_record, CommitmentStatus, DataKey};
use crate::errors::Error;
use crate::events;
use crate::upgrade::{schema_version, MAX_MIGRATION_BATCH, SCHEMA_VERSION_V2};
use soroban_sdk::{contracttype, panic_with_error, Address, BytesN, Env, Vec};

/// Identifier for the legacy issuer-only outcome counters schema (not `pact-005.v1`).
pub const LEGACY_OUTCOME_COUNTERS_MODEL: &str = "legacy-issuer-outcomes-v2";

/// Represents the aggregate reputation of an address as an issuer (V1 / Phase B).
///
/// Note: Reputation only reflects an address's role as `issuer` (the party who
/// made the commitment). It does not count counterparty-side stats.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Reputation {
    pub fulfilled_count: u32,
    pub late_count: u32,
    pub breached_count: u32,
}

/// Attestor-enabled aggregate reputation (V2 / Phase C).
///
/// The three outcome counters carry over from V1 unchanged so that existing Trust
/// Scores are preserved exactly. The remaining fields describe *how* that history was
/// established, which is the distinction Phase C introduces.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReputationV2 {
    /// Commitments this address issued and fulfilled on time.
    pub fulfilled_count: u32,
    /// Commitments this address issued and fulfilled after the due date.
    pub late_count: u32,
    /// Commitments this address issued and breached.
    pub breached_count: u32,
    /// Outcomes established by a commitment party or by the arbitrator.
    ///
    /// Every Phase B outcome was established this way — there were no Attestors — so
    /// migrating a V1 row sets this to the sum of its three counters. Widened to `u64`
    /// so the sum of three `u32` counters is always exact.
    pub direct_count: u64,
    /// Outcomes corroborated by a registered Attestor. Always `0` for a row migrated
    /// from V1, because no Attestor existed when that history was recorded.
    pub attested_count: u64,
    /// Ledger timestamp at which this row was last written under the V2 schema.
    pub updated_at: u64,
    /// Schema version this row was last written under.
    pub version: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReputationKey {
    /// V1 (Phase B) row. Retained so pre-upgrade entries stay readable.
    Reputation(Address),
    /// V2 (Phase C) row.
    ReputationV2(Address),
}

/// Maps a V1 row onto the V2 schema.
///
/// This is the whole of the V1 → V2 field mapping, kept in one place so it can be
/// audited and tested in isolation from the storage plumbing.
pub fn project_v1_to_v2(v1: &Reputation, now: u64) -> ReputationV2 {
    ReputationV2 {
        fulfilled_count: v1.fulfilled_count,
        late_count: v1.late_count,
        breached_count: v1.breached_count,
        // Exact: three u32 values cannot overflow a u64 sum.
        direct_count: v1.fulfilled_count as u64 + v1.late_count as u64 + v1.breached_count as u64,
        attested_count: 0,
        updated_at: now,
        version: SCHEMA_VERSION_V2,
    }
}

/// Projects a V2 row back down to the V1 shape returned by `get_reputation`.
///
/// Existing integrators (the indexer, the JS SDK, `get_reputation`) keep receiving the
/// V1 struct across the upgrade; only the new `get_reputation_v2` entrypoint exposes
/// the additional fields.
pub fn project_v2_to_v1(v2: &ReputationV2) -> Reputation {
    Reputation {
        fulfilled_count: v2.fulfilled_count,
        late_count: v2.late_count,
        breached_count: v2.breached_count,
    }
}

fn zero_v1() -> Reputation {
    Reputation {
        fulfilled_count: 0,
        late_count: 0,
        breached_count: 0,
    }
}

fn zero_v2(now: u64) -> ReputationV2 {
    ReputationV2 {
        fulfilled_count: 0,
        late_count: 0,
        breached_count: 0,
        direct_count: 0,
        attested_count: 0,
        updated_at: now,
        version: SCHEMA_VERSION_V2,
    }
}

fn bump_ttl(env: &Env, key: &ReputationKey) {
    env.storage().persistent().extend_ttl(
        key,
        crate::commitments::TTL_THRESHOLD_LEDGERS,
        crate::commitments::TTL_EXTEND_LEDGERS,
    );
}

/// Reads the raw V1 row if one is present, extending its TTL.
fn read_v1(env: &Env, address: &Address) -> Option<Reputation> {
    let key = ReputationKey::Reputation(address.clone());
    let rep: Option<Reputation> = env.storage().persistent().get(&key);
    if rep.is_some() {
        bump_ttl(env, &key);
    }
    rep
}

/// Reads the raw V2 row if one is present, extending its TTL.
fn read_v2(env: &Env, address: &Address) -> Option<ReputationV2> {
    let key = ReputationKey::ReputationV2(address.clone());
    let rep: Option<ReputationV2> = env.storage().persistent().get(&key);
    if rep.is_some() {
        bump_ttl(env, &key);
    }
    rep
}

/// Returns the reputation for an address in the V1 shape.
///
/// Behaviour is stable across the upgrade: under V1 this reads the V1 row directly,
/// and under V2 it projects the V2 row (or an un-migrated V1 row) back down to the
/// same three counters. An address that has never been scored reads as all-zero.
pub fn get_reputation(env: &Env, address: Address) -> Reputation {
    if schema_version(env) < SCHEMA_VERSION_V2 {
        return read_v1(env, &address).unwrap_or_else(zero_v1);
    }
    project_v2_to_v1(&get_reputation_v2(env, address))
}

/// Returns the reputation for an address in the V2 (Attestor-enabled) shape.
///
/// Serves the correct V2 view whether or not the row has physically been migrated:
/// a V2 row is returned as stored, an un-migrated V1 row is projected up on the fly,
/// and an absent (never-written or archived) row reads as all-zero.
///
/// This function does not write. Migration is performed by [`update_reputation`] and
/// [`migrate_reputation_batch`], so a read-only simulation never mutates state beyond
/// the TTL extensions the contract already performs on every access.
pub fn get_reputation_v2(env: &Env, address: Address) -> ReputationV2 {
    let now = env.ledger().timestamp();

    if let Some(v2) = read_v2(env, &address) {
        return v2;
    }
    match read_v1(env, &address) {
        Some(v1) => project_v1_to_v2(&v1, now),
        None => zero_v2(now),
    }
}

/// Returns true if `address` still has a V1 row that has not been rewritten as V2.
///
/// Always false while the contract is on the V1 schema: nothing is pending until the
/// schema switch has happened.
pub fn migration_pending(env: &Env, address: Address) -> bool {
    if schema_version(env) < SCHEMA_VERSION_V2 {
        return false;
    }
    let has_v2 = env
        .storage()
        .persistent()
        .has(&ReputationKey::ReputationV2(address.clone()));
    if has_v2 {
        return false;
    }
    env.storage()
        .persistent()
        .has(&ReputationKey::Reputation(address))
}

/// Physically rewrites one address's V1 row as a V2 row.
///
/// Returns `true` if a row was migrated, `false` if there was nothing to do — either
/// the address is already on V2, or it was never scored. Idempotent, and safe to call
/// on an address that does not exist.
///
/// An *archived* row is a different case entirely: touching one aborts the invocation
/// before this function can observe it, so a batch containing an archived address
/// fails rather than silently skipping it. Restore those keys in the same transaction.
///
/// The V1 entry is removed once the V2 entry is written, so the row is stored once
/// rather than twice and the contract can never serve a stale V1 value. This makes
/// migration one-way: an executable rolled back to a V1-only build would read a
/// migrated address as all-zero. That is why rollback is handled by re-upgrading
/// forward rather than by reverting the Wasm — see `docs/upgradeability.md`.
///
/// # Panics
/// * [`Error::MigrationNotEnabled`] if the contract is still on the V1 schema.
pub fn migrate_reputation(env: &Env, address: Address) -> bool {
    if schema_version(env) < SCHEMA_VERSION_V2 {
        panic_with_error!(env, Error::MigrationNotEnabled);
    }

    let v2_key = ReputationKey::ReputationV2(address.clone());
    if env.storage().persistent().has(&v2_key) {
        return false;
    }

    let v1_key = ReputationKey::Reputation(address.clone());
    let v1: Reputation = match env.storage().persistent().get(&v1_key) {
        Some(v1) => v1,
        // Never written. (An archived row would have aborted the invocation on the
        // read above, so it cannot reach this branch.) Writing a zeroed V2 row here
        // would fabricate history, so do nothing.
        None => return false,
    };

    let v2 = project_v1_to_v2(&v1, env.ledger().timestamp());
    env.storage().persistent().set(&v2_key, &v2);
    bump_ttl(env, &v2_key);
    env.storage().persistent().remove(&v1_key);

    events::reputation_migrated(env, &address, &v2);
    true
}

/// Migrates a bounded batch of addresses from V1 to V2. Returns how many rows moved.
///
/// # Authorization
/// * Authorized caller: none — this entrypoint is permissionless.
/// * Why: migration is idempotent, cannot change any counter's value, and the caller
///   pays the fees. Leaving it open means any integrator can drain the backlog for
///   addresses it cares about instead of the DAO being a liveness bottleneck. There is
///   no state a caller can reach this way that [`update_reputation`] would not reach
///   anyway on the address's next write.
///
/// # Panics
/// * [`Error::MigrationNotEnabled`] if the contract is still on the V1 schema.
/// * [`Error::BatchTooLarge`] if `addresses` exceeds [`MAX_MIGRATION_BATCH`].
pub fn migrate_reputation_batch(env: &Env, addresses: Vec<Address>) -> u32 {
    if schema_version(env) < SCHEMA_VERSION_V2 {
        panic_with_error!(env, Error::MigrationNotEnabled);
    }
    if addresses.len() > MAX_MIGRATION_BATCH {
        panic_with_error!(env, Error::BatchTooLarge);
    }

    let mut migrated: u32 = 0;
    for address in addresses.iter() {
        if migrate_reputation(env, address) {
            migrated += 1;
        }
    }
    migrated
}

/// Restores an archived reputation entry for `address` and extends its TTL.
///
/// In the Soroban host the contract cannot call `RestoreFootprint` for a
/// persistent entry by itself — the caller must include the key in the
/// transaction's `RestoreFootprint` operation *before* invoking this function.
/// What this function does is:
///
/// 1. Touch both the V2 and V1 reputation keys so the host registers them in
///    the footprint (a required prerequisite for `RestoreFootprint`).
/// 2. Extend their TTL to the full [`TTL_EXTEND_LEDGERS`] so the restored data
///    survives long after the call returns.
/// 3. Also restore the matching [`crate::trust_score::TrustKey::TrustHistory`]
///    entry so `get_trust_score` keeps working without a separate call.
///
/// The function is **permissionless**: anyone — the indexer, a lending protocol,
/// an end user — may pay the fee to unarchive another address's data.
///
/// # Returns
/// * `true`  if at least one live entry was found and its TTL extended.
/// * `false` if no live row exists for this address (never written, or the
///   `RestoreFootprint` operation in the same transaction was omitted and the
///   host silently made the entry inaccessible).
///
/// # Usage pattern (off-chain)
/// ```text
/// // 1. Build a transaction with:
/// //      - Operation: RestoreFootprint (keys: ReputationKey::ReputationV2(address),
/// //                                          ReputationKey::Reputation(address),
/// //                                          TrustKey::TrustHistory(address))
/// //      - Operation: InvokeContractFunction restore_reputation(address)
/// // 2. Sign and submit.
/// // 3. Now get_trust_score / get_reputation work again.
/// ```
pub fn restore_reputation(env: &Env, address: Address) -> bool {
    let v2_key = ReputationKey::ReputationV2(address.clone());
    let v1_key = ReputationKey::Reputation(address.clone());
    let trust_key = crate::trust_score::TrustKey::TrustHistory(address.clone());

    let mut restored = false;

    // Touch and extend the V2 row if it is live (post-RestoreFootprint).
    if env.storage().persistent().has(&v2_key) {
        bump_ttl(env, &v2_key);
        restored = true;
    }

    // Touch and extend the legacy V1 row if it is still present (not yet
    // migrated, or the contract is still on schema V1).
    if env.storage().persistent().has(&v1_key) {
        bump_ttl(env, &v1_key);
        restored = true;
    }

    // Extend the trust-history entry so get_trust_score keeps working.
    if env.storage().persistent().has(&trust_key) {
        env.storage().persistent().extend_ttl(
            &trust_key,
            crate::commitments::TTL_THRESHOLD_LEDGERS,
            crate::commitments::TTL_EXTEND_LEDGERS,
        );
        restored = true;
    }

    let restored_v2 = env.storage().persistent().has(&v2_key);
    events::reputation_restored(env, &address, restored_v2);

    restored
}

/// Applies `outcome` to `issuer`'s reputation.
///
/// `increment` is true when adding an outcome (e.g., in `attest` or `resolve_dispute`),
/// and false when removing an outcome (e.g., when a dispute is raised).
///
/// Under the V2 schema this is also the lazy-migration point: the row is rewritten in
/// the V2 layout before being mutated, so an address that is still on V1 migrates on
/// its next scored outcome without any operator involvement.
pub fn update_reputation(env: &Env, issuer: Address, outcome: CommitmentStatus, increment: bool) {
    if schema_version(env) < SCHEMA_VERSION_V2 {
        update_reputation_v1(env, issuer, outcome, increment);
    } else {
        update_reputation_v2(env, issuer, outcome, increment);
    }
}

fn update_reputation_v1(env: &Env, issuer: Address, outcome: CommitmentStatus, increment: bool) {
    let mut rep = read_v1(env, &issuer).unwrap_or_else(zero_v1);

    apply_outcome(
        &mut rep.fulfilled_count,
        &mut rep.late_count,
        &mut rep.breached_count,
        outcome,
        increment,
    );

    let key = ReputationKey::Reputation(issuer);
    env.storage().persistent().set(&key, &rep);
    bump_ttl(env, &key);
}

fn update_reputation_v2(env: &Env, issuer: Address, outcome: CommitmentStatus, increment: bool) {
    // Lazy migration: fold any un-migrated V1 row into the V2 layout, then drop it.
    migrate_reputation(env, issuer.clone());

    let now = env.ledger().timestamp();
    let mut rep = read_v2(env, &issuer).unwrap_or_else(|| zero_v2(now));

    let counted = apply_outcome(
        &mut rep.fulfilled_count,
        &mut rep.late_count,
        &mut rep.breached_count,
        outcome,
        increment,
    );

    if counted {
        // Every outcome this executable records is established by a commitment party
        // or the arbitrator; Attestor-sourced outcomes arrive with the Phase C
        // executable and increment `attested_count` instead.
        rep.direct_count = if increment {
            rep.direct_count.saturating_add(1)
        } else {
            rep.direct_count.saturating_sub(1)
        };
    }
    rep.updated_at = now;
    rep.version = SCHEMA_VERSION_V2;

    let key = ReputationKey::ReputationV2(issuer);
    env.storage().persistent().set(&key, &rep);
    bump_ttl(env, &key);
}

/// Applies an outcome to the three shared counters. Returns whether it counted.
fn apply_outcome(
    fulfilled: &mut u32,
    late: &mut u32,
    breached: &mut u32,
    outcome: CommitmentStatus,
    increment: bool,
) -> bool {
    let slot = match outcome {
        CommitmentStatus::Fulfilled => fulfilled,
        CommitmentStatus::Late => late,
        CommitmentStatus::Breached => breached,
        _ => return false,
    };
    *slot = if increment {
        slot.saturating_add(1)
    } else {
        slot.saturating_sub(1)
    };
    true
}

// ---------------------------------------------------------------------------
// Payment-backed reputation & settlement finalization (PACT / #490)
// ---------------------------------------------------------------------------

/// Objective payment-backed outcome categories aligned with `pact-005.v1`.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum PaidOutcomeKind {
    /// Full settlement released to seller on or before due date.
    Paid = 1,
    /// Full settlement released to seller after due date.
    Late = 2,
    /// Disputed escrow split between seller (`paid_amount`) and buyer (`refund_amount`).
    SplitResolved = 3,
    /// Escrow refunded to buyer (`refund_amount > 0`).
    Refunded = 4,
    /// Mutual cancellation before settlement (`paid_amount == 0 && refund_amount == 0`).
    Cancelled = 5,
}

/// Immutable on-chain record of a verified, bound escrow settlement outcome.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaidOutcomeRecord {
    pub commitment_id: u64,
    pub pact_id_hash: BytesN<32>,
    pub settlement_digest: BytesN<32>,
    pub escrow_address: Address,
    pub buyer: Address,
    pub seller: Address,
    pub paid_amount: i128,
    pub refund_amount: i128,
    pub kind: PaidOutcomeKind,
    pub finalized_at: u64,
}

/// Payment-backed reputation counters, strictly separated from manual attestations.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaidReputation {
    pub paid_count: u32,
    pub late_count: u32,
    pub split_resolved_count: u32,
    pub refunded_count: u32,
    pub cancelled_count: u32,
    pub total_paid_volume: i128,
    pub total_refunded_volume: i128,
    pub updated_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PaidReputationKey {
    /// Instance storage: authorized non-custodial `pact_bridge` contract address.
    PactBridge,
    /// Persistent storage: finalized paid outcome record keyed by commitment ID.
    PaidOutcome(u64),
    /// Persistent storage: aggregated paid-history counters keyed by seller address.
    PaidReputation(Address),
}

/// Returns the configured `pact_bridge` contract address, if set.
pub fn get_pact_bridge(env: &Env) -> Option<Address> {
    env.storage().instance().get(&PaidReputationKey::PactBridge)
}

/// Configures the authorized `pact_bridge` contract address.
pub fn set_pact_bridge(env: &Env, bridge: Address) {
    let old = get_pact_bridge(env);
    env.storage()
        .instance()
        .set(&PaidReputationKey::PactBridge, &bridge);
    env.storage().instance().extend_ttl(
        crate::commitments::TTL_THRESHOLD_LEDGERS,
        crate::commitments::TTL_EXTEND_LEDGERS,
    );
    events::pact_bridge_changed(env, old.as_ref(), &bridge);
}

/// Returns the payment-backed reputation summary for `address` (defaults to zeroed).
pub fn get_paid_reputation(env: &Env, address: Address) -> PaidReputation {
    let key = PaidReputationKey::PaidReputation(address);
    let existing: Option<PaidReputation> = env.storage().persistent().get(&key);
    match existing {
        Some(rep) => {
            env.storage().persistent().extend_ttl(
                &key,
                crate::commitments::TTL_THRESHOLD_LEDGERS,
                crate::commitments::TTL_EXTEND_LEDGERS,
            );
            rep
        }
        None => PaidReputation {
            paid_count: 0,
            late_count: 0,
            split_resolved_count: 0,
            refunded_count: 0,
            cancelled_count: 0,
            total_paid_volume: 0,
            total_refunded_volume: 0,
            updated_at: 0,
        },
    }
}

/// Returns the verified paid outcome record for `commitment_id`, if finalized.
pub fn get_paid_outcome(env: &Env, commitment_id: u64) -> Option<PaidOutcomeRecord> {
    let key = PaidReputationKey::PaidOutcome(commitment_id);
    let record: Option<PaidOutcomeRecord> = env.storage().persistent().get(&key);
    if record.is_some() {
        env.storage().persistent().extend_ttl(
            &key,
            crate::commitments::TTL_THRESHOLD_LEDGERS,
            crate::commitments::TTL_EXTEND_LEDGERS,
        );
    }
    record
}

/// Finalizes a payment-backed outcome from verified bound escrow settlement evidence.
///
/// Only the authorized `pact_bridge` contract may invoke this path, preventing
/// seller self-attestation or arbitrary callers from forging paid-completion history.
/// Replaying the exact same settlement evidence is idempotent; conflicting evidence
/// for an already-finalized commitment panics with `Error::PaidOutcomeAlreadyFinalized`.
#[allow(clippy::too_many_arguments)]
pub fn finalize_paid_outcome(
    env: &Env,
    caller: Address,
    commitment_id: u64,
    pact_id_hash: BytesN<32>,
    settlement_digest: BytesN<32>,
    escrow_address: Address,
    buyer: Address,
    seller: Address,
    paid_amount: i128,
    refund_amount: i128,
    kind: PaidOutcomeKind,
    settled_at: u64,
) {
    crate::pausable::require_exit_not_paused(env);
    crate::reentrancy::enter(env);

    caller.require_auth();

    let bridge =
        get_pact_bridge(env).unwrap_or_else(|| panic_with_error!(env, Error::PactBridgeNotSet));
    if caller != bridge {
        panic_with_error!(env, Error::NotPactBridge);
    }

    // Prevent self-dealing / seller self-attestation from creating paid history.
    if buyer == seller || seller == caller || escrow_address == seller {
        panic_with_error!(env, Error::SelfAttestationForbidden);
    }

    if paid_amount < 0 || refund_amount < 0 {
        panic_with_error!(env, Error::InvalidSettlementEvidence);
    }

    let valid_kind_amounts = match kind {
        PaidOutcomeKind::Paid | PaidOutcomeKind::Late => paid_amount > 0 && refund_amount == 0,
        PaidOutcomeKind::SplitResolved => paid_amount > 0 && refund_amount > 0,
        PaidOutcomeKind::Refunded => refund_amount > 0,
        PaidOutcomeKind::Cancelled => paid_amount == 0 && refund_amount == 0,
    };
    if !valid_kind_amounts {
        panic_with_error!(env, Error::InvalidSettlementEvidence);
    }

    let zero_digest = BytesN::from_array(env, &[0u8; 32]);
    if pact_id_hash == zero_digest || settlement_digest == zero_digest {
        panic_with_error!(env, Error::InvalidSettlementEvidence);
    }

    // Idempotency / replay guard.
    let outcome_key = PaidReputationKey::PaidOutcome(commitment_id);
    if let Some(existing) = env
        .storage()
        .persistent()
        .get::<PaidReputationKey, PaidOutcomeRecord>(&outcome_key)
    {
        if existing.pact_id_hash == pact_id_hash
            && existing.settlement_digest == settlement_digest
            && existing.escrow_address == escrow_address
            && existing.buyer == buyer
            && existing.seller == seller
            && existing.paid_amount == paid_amount
            && existing.refund_amount == refund_amount
            && existing.kind == kind
        {
            crate::reentrancy::exit(env);
            return;
        }
        panic_with_error!(env, Error::PaidOutcomeAlreadyFinalized);
    }

    let mut commitment = get_commitment_record(env, commitment_id)
        .unwrap_or_else(|| panic_with_error!(env, Error::CommitmentNotFound));

    // Commitment parties must match the bound settlement participants (either orientation
    // of issuer/counterparty is valid as long as both addresses are the commitment parties
    // and distinct).
    let parties_match = (commitment.issuer == seller && commitment.counterparty == buyer)
        || (commitment.issuer == buyer && commitment.counterparty == seller);
    if !parties_match {
        panic_with_error!(env, Error::InvalidSettlementEvidence);
    }

    let now = env.ledger().timestamp();
    let finalized_at = if settled_at > 0 { settled_at } else { now };

    let record = PaidOutcomeRecord {
        commitment_id,
        pact_id_hash,
        settlement_digest: settlement_digest.clone(),
        escrow_address,
        buyer,
        seller: seller.clone(),
        paid_amount,
        refund_amount,
        kind,
        finalized_at,
    };

    env.storage().persistent().set(&outcome_key, &record);
    env.storage().persistent().extend_ttl(
        &outcome_key,
        crate::commitments::TTL_THRESHOLD_LEDGERS,
        crate::commitments::TTL_EXTEND_LEDGERS,
    );

    // Update payment-backed reputation counters for the seller.
    let rep_key = PaidReputationKey::PaidReputation(seller.clone());
    let mut rep = get_paid_reputation(env, seller.clone());
    match kind {
        PaidOutcomeKind::Paid => rep.paid_count = rep.paid_count.saturating_add(1),
        PaidOutcomeKind::Late => rep.late_count = rep.late_count.saturating_add(1),
        PaidOutcomeKind::SplitResolved => {
            rep.split_resolved_count = rep.split_resolved_count.saturating_add(1)
        }
        PaidOutcomeKind::Refunded => rep.refunded_count = rep.refunded_count.saturating_add(1),
        PaidOutcomeKind::Cancelled => rep.cancelled_count = rep.cancelled_count.saturating_add(1),
    }
    rep.total_paid_volume = rep
        .total_paid_volume
        .checked_add(paid_amount)
        .unwrap_or_else(|| panic_with_error!(env, Error::Overflow));
    rep.total_refunded_volume = rep
        .total_refunded_volume
        .checked_add(refund_amount)
        .unwrap_or_else(|| panic_with_error!(env, Error::Overflow));
    rep.updated_at = now;

    env.storage().persistent().set(&rep_key, &rep);
    env.storage().persistent().extend_ttl(
        &rep_key,
        crate::commitments::TTL_THRESHOLD_LEDGERS,
        crate::commitments::TTL_EXTEND_LEDGERS,
    );

    // Synchronize legacy commitment status only if still Pending or Disputed so
    // downstream callers observing commitment status see a terminal state.
    if commitment.status == CommitmentStatus::Pending
        || commitment.status == CommitmentStatus::Disputed
    {
        commitment.status = match kind {
            PaidOutcomeKind::Paid | PaidOutcomeKind::SplitResolved => CommitmentStatus::Fulfilled,
            PaidOutcomeKind::Late => CommitmentStatus::Late,
            PaidOutcomeKind::Refunded | PaidOutcomeKind::Cancelled => CommitmentStatus::Breached,
        };
        commitment.attested_at = Some(finalized_at);
        let c_key = DataKey::Commitment(commitment_id);
        env.storage().persistent().set(&c_key, &commitment);
        env.storage().persistent().extend_ttl(
            &c_key,
            crate::commitments::TTL_THRESHOLD_LEDGERS,
            crate::commitments::TTL_EXTEND_LEDGERS,
        );
    }

    events::paid_outcome_finalized(
        env,
        commitment_id,
        &seller,
        kind,
        paid_amount,
        refund_amount,
        &settlement_digest,
    );

    crate::reentrancy::exit(env);
}
