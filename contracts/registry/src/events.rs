//! Registry event emitters.
//!
//! PACT-009 compatibility contract: the short symbolic topics below are the
//! stable on-chain layout consumed by existing indexers and must not be renamed
//! or removed without a new contract version. Off-chain consumers wrap each
//! event in the versioned envelope defined in `packages/domain/src/events.ts`;
//! additive payload fields are compatible, while unknown topics fail closed.
//! See `docs/api-event-compatibility.md` for the full mapping.

use crate::commitments::CommitmentStatus;
use crate::errors::Error;
use crate::reputation::{PaidOutcomeKind, ReputationV2};
use soroban_sdk::{
    contracttype, symbol_short, Address, BytesN, Env, IntoVal, TryFromVal, TryIntoVal, Val, Vec,
};

/// Version tag for settlement lifecycle events. Bump only when the payload
/// shape changes in a backward-incompatible way; decoders must reject any
/// version they do not understand.
pub const SETTLEMENT_EVENT_VERSION: u32 = 1;

/// Lifecycle stages of a settlement event that the backend projects.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SettlementEventKind {
    Submitted = 0,
    Confirmed = 1,
    Failed = 2,
    Refunded = 3,
}

/// Versioned settlement lifecycle event payload.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SettlementEvent {
    pub version: u32,
    pub pact_id: BytesN<32>,
    pub operation_id: BytesN<32>,
    pub kind: SettlementEventKind,
    pub amount: i128,
    pub asset: BytesN<32>,
    pub network: BytesN<32>,
    pub ledger: u32,
    pub timestamp: u64,
}

/// Coarse commitment lifecycle stages reported by the settlement lifecycle emitter.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LifecycleKind {
    Created,
    Attested,
    MilestoneAttested,
    Disputed,
    Resolved,
}

/// Encodes a settlement lifecycle event into its canonical fixed-shape tuple.
pub fn encode_settlement_event(env: &Env, event: &SettlementEvent) -> Val {
    (
        event.version,
        event.pact_id.clone(),
        event.operation_id.clone(),
        event.kind,
        event.amount,
        event.asset.clone(),
        event.network.clone(),
        event.ledger,
        event.timestamp,
    )
        .into_val(env)
}

/// Decodes a canonical settlement lifecycle event payload, failing closed on
/// malformed payloads, unsupported versions, or zeroed identities.
pub fn decode_settlement_event(env: &Env, payload: &Val) -> Result<SettlementEvent, Error> {
    let values: Vec<Val> =
        TryFromVal::try_from_val(env, payload).map_err(|_| Error::InvalidEventPayload)?;
    if values.len() != 9 {
        return Err(Error::InvalidEventPayload);
    }
    let version: u32 = values
        .get(0)
        .ok_or(Error::InvalidEventPayload)?
        .try_into_val(env)
        .map_err(|_| Error::InvalidEventPayload)?;
    let pact_id: BytesN<32> = values
        .get(1)
        .ok_or(Error::InvalidEventPayload)?
        .try_into_val(env)
        .map_err(|_| Error::InvalidEventPayload)?;
    let operation_id: BytesN<32> = values
        .get(2)
        .ok_or(Error::InvalidEventPayload)?
        .try_into_val(env)
        .map_err(|_| Error::InvalidEventPayload)?;
    let kind: SettlementEventKind = values
        .get(3)
        .ok_or(Error::InvalidEventPayload)?
        .try_into_val(env)
        .map_err(|_| Error::InvalidEventPayload)?;
    let amount: i128 = values
        .get(4)
        .ok_or(Error::InvalidEventPayload)?
        .try_into_val(env)
        .map_err(|_| Error::InvalidEventPayload)?;
    let asset: BytesN<32> = values
        .get(5)
        .ok_or(Error::InvalidEventPayload)?
        .try_into_val(env)
        .map_err(|_| Error::InvalidEventPayload)?;
    let network: BytesN<32> = values
        .get(6)
        .ok_or(Error::InvalidEventPayload)?
        .try_into_val(env)
        .map_err(|_| Error::InvalidEventPayload)?;
    let ledger: u32 = values
        .get(7)
        .ok_or(Error::InvalidEventPayload)?
        .try_into_val(env)
        .map_err(|_| Error::InvalidEventPayload)?;
    let timestamp: u64 = values
        .get(8)
        .ok_or(Error::InvalidEventPayload)?
        .try_into_val(env)
        .map_err(|_| Error::InvalidEventPayload)?;

    if version != SETTLEMENT_EVENT_VERSION {
        return Err(Error::UnsupportedEventVersion);
    }

    let zero = BytesN::from_array(env, &[0u8; 32]);
    if pact_id == zero || operation_id == zero || asset == zero || network == zero {
        return Err(Error::InvalidEventPayload);
    }

    Ok(SettlementEvent {
        version,
        pact_id,
        operation_id,
        kind,
        amount,
        asset,
        network,
        ledger,
        timestamp,
    })
}

/// Publishes a versioned settlement lifecycle event.
pub fn emit_settlement_event(env: &Env, event: &SettlementEvent) {
    let topics: Vec<Val> = (
        symbol_short!("settle"),
        SETTLEMENT_EVENT_VERSION,
        event.pact_id.clone(),
        event.operation_id.clone(),
    )
        .into_val(env);
    env.events()
        .publish(topics, encode_settlement_event(env, event));
}

/// Publishes a versioned settlement lifecycle event for a commitment transition.
///
/// The versioned topic (`stlmtv1`) and payload carry only the pact binding,
/// operation identity, lifecycle kind, and amount. No plaintext terms or
/// private evidence are included.
pub fn emit_settlement_lifecycle(
    env: &Env,
    pact_id: u64,
    kind: LifecycleKind,
    operation_id: u64,
    amount: i128,
) {
    env.events().publish(
        (symbol_short!("stlmtv1"), pact_id, operation_id),
        (SETTLEMENT_EVENT_VERSION, kind as u32, amount),
    );
}

/// Publishes an event when a provider's implementation identity is pinned.
pub fn provider_implementation_pinned(env: &Env, implementation_hash: &BytesN<32>) {
    env.events()
        .publish((symbol_short!("provpin"),), implementation_hash.clone());
}

/// Publishes an event when a provider implementation fails verification.
pub fn provider_implementation_rejected(
    env: &Env,
    observed_hash: &BytesN<32>,
    pinned_hash: &BytesN<32>,
) {
    env.events().publish(
        (symbol_short!("provrej"),),
        (observed_hash.clone(), pinned_hash.clone()),
    );
}

/// Publishes an event when a provider upgrade attempt is rejected.
pub fn provider_upgrade_rejected(
    env: &Env,
    attempted_hash: &BytesN<32>,
    current_schema: u32,
    new_schema: u32,
) {
    env.events().publish(
        (symbol_short!("provupg"),),
        (attempted_hash.clone(), current_schema, new_schema),
    );
}

/// Publishes an event when a provider is quarantined.
pub fn provider_quarantined(env: &Env, implementation_hash: &BytesN<32>) {
    env.events()
        .publish((symbol_short!("provquar"),), implementation_hash.clone());
}

/// Publishes an event when the pause guardian changes.
pub fn pause_guardian_changed(env: &Env, old: Option<&Address>, new: Option<&Address>) {
    env.events()
        .publish((symbol_short!("pguard"),), (old.cloned(), new.cloned()));
}

pub fn intake_paused(env: &Env, caller: &Address) {
    env.events()
        .publish((symbol_short!("intpaus"), caller.clone()), true);
}

pub fn intake_unpaused(env: &Env, caller: &Address) {
    env.events()
        .publish((symbol_short!("intpaus"), caller.clone()), false);
}

pub fn exit_paused(env: &Env, admin: &Address) {
    env.events()
        .publish((symbol_short!("exitpaus"), admin.clone()), true);
}

pub fn exit_unpaused(env: &Env, admin: &Address) {
    env.events()
        .publish((symbol_short!("exitpaus"), admin.clone()), false);
}

/// Publishes an event when the authorized pact bridge address changes.
pub fn pact_bridge_changed(env: &Env, old: Option<&Address>, new: &Address) {
    env.events()
        .publish((symbol_short!("pactbrg"),), (old.cloned(), new.clone()));
}

/// Publishes an event when a verified paid outcome is finalized.
pub fn paid_outcome_finalized(
    env: &Env,
    commitment_id: u64,
    seller: &Address,
    kind: PaidOutcomeKind,
    paid_amount: i128,
    refund_amount: i128,
    settlement_digest: &BytesN<32>,
) {
    env.events().publish(
        (symbol_short!("paidout"), commitment_id, seller.clone()),
        (kind, paid_amount, refund_amount, settlement_digest.clone()),
    );
}

/// Publishes an event when a new commitment is created.
pub fn commitment_created(
    env: &Env,
    id: u64,
    issuer: &Address,
    counterparty: &Address,
    oracle: &Option<Address>,
    schema_id: Option<u32>,
) {
    env.events().publish(
        (
            symbol_short!("created"),
            issuer.clone(),
            counterparty.clone(),
            oracle.clone(),
        ),
        (id, schema_id),
    );
}

/// Publishes an event when a commitment status is attested.
pub fn commitment_attested(env: &Env, id: u64, status: CommitmentStatus) {
    env.events()
        .publish((symbol_short!("attested"), id), status);
}

/// Publishes an event when a single milestone of a multi-milestone commitment
/// is attested. The commitment as a whole stays `Pending` until the final
/// milestone lands, at which point `commitment_attested` also fires.
pub fn milestone_attested(env: &Env, id: u64, milestone_index: u32, status: CommitmentStatus) {
    env.events()
        .publish((symbol_short!("milestone"), id), (milestone_index, status));
}

/// Publishes an event when a commitment is disputed by a party.
pub fn commitment_disputed(env: &Env, id: u64) {
    env.events().publish((symbol_short!("disputed"), id), ());
}

/// Publishes an event when a dispute on a commitment is resolved by the arbitrator.
pub fn dispute_resolved(env: &Env, id: u64, final_outcome: CommitmentStatus) {
    env.events()
        .publish((symbol_short!("resolved"), id), final_outcome);
}

/// Publishes an event when an arbitrator casts a vote on a committee-routed
/// dispute that has not yet reached a majority.
///
/// The data payload carries the voted outcome, the running tally for that
/// outcome, and how many votes are needed to finalize.
pub fn arbitrator_vote_cast(
    env: &Env,
    id: u64,
    voter: &Address,
    outcome: CommitmentStatus,
    votes_for: u32,
    votes_needed: u32,
) {
    env.events().publish(
        (symbol_short!("vote"), id, voter.clone()),
        (outcome, votes_for, votes_needed),
    );
}

/// Publishes an event when a panel attestor casts a vote on a disputed commitment.
pub fn attestor_vote_cast(env: &Env, id: u64, attestor: &Address, outcome: CommitmentStatus) {
    env.events()
        .publish((symbol_short!("votecast"), id, attestor.clone()), outcome);
}

/// Publishes an event when attestor voting resolves a disputed commitment to a final outcome.
pub fn commitment_resolved(env: &Env, id: u64, final_outcome: CommitmentStatus) {
    env.events()
        .publish((symbol_short!("voteres"), id), final_outcome);
}

/// Publishes an event when an unresolved dispute falls back to `Breached` after
/// the attestor voting window elapses without reaching the threshold.
pub fn commitment_fallback(env: &Env, id: u64, fallback_outcome: CommitmentStatus) {
    env.events()
        .publish((symbol_short!("votefall"), id), fallback_outcome);
}
pub fn protocol_paused(env: &Env) {
    let topics = (symbol_short!("paused"),);
    env.events().publish(topics, ());
}

pub fn protocol_unpaused(env: &Env) {
    let topics = (symbol_short!("unpaused"),);
    env.events().publish(topics, ());
}

/// Publishes an event when the contract's executable is replaced.
///
/// Emitted by the *outgoing* executable, before the swap takes effect, so the log
/// entry is produced by the code reviewers audited during the timelock window.
pub fn upgraded(
    env: &Env,
    new_wasm_hash: &BytesN<32>,
    old_schema_version: u32,
    new_schema_version: u32,
) {
    env.events().publish(
        (symbol_short!("upgraded"), new_wasm_hash.clone()),
        (old_schema_version, new_schema_version),
    );
}

/// Publishes an event when upgrade authority moves to a different address.
///
/// `old` is `None` only for the one-time bootstrap installation.
pub fn upgrade_admin_changed(env: &Env, old: Option<&Address>, new: &Address) {
    env.events()
        .publish((symbol_short!("upgadmin"), new.clone()), old.cloned());
}

/// Publishes an event when an address's reputation row is rewritten from V1 to V2.
pub fn reputation_migrated(env: &Env, address: &Address, migrated: &ReputationV2) {
    env.events().publish(
        (symbol_short!("repmigr"), address.clone()),
        migrated.clone(),
    );
}

/// Publishes an event when an archived reputation (or trust-history) entry is
/// successfully restored by a permissionless caller.
///
/// The `restored_v2` flag is `true` when a V2 reputation row was found after
/// restoration, and `false` when only a legacy V1 row (or trust-history entry)
/// was present.  Indexers can use this to update their TTL watchlists.
pub fn reputation_restored(env: &Env, address: &Address, restored_v2: bool) {
    env.events()
        .publish((symbol_short!("reprstr"), address.clone()), restored_v2);
}

/// Publishes an event when an attestor stakes tokens into the registry vault.
pub fn staked(env: &Env, attestor: &Address, amount: i128) {
    env.events()
        .publish((symbol_short!("staked"), attestor.clone()), amount);
}

/// Publishes an event when an attestor requests an unstake, starting the unbonding period.
pub fn unstake_requested(env: &Env, attestor: &Address, unbonding_until: u64) {
    env.events().publish(
        (symbol_short!("unbndreq"), attestor.clone()),
        unbonding_until,
    );
}

/// Publishes an event when an attestor withdraws their stake after the unbonding period.
pub fn unstaked(env: &Env, attestor: &Address, amount: i128) {
    env.events()
        .publish((symbol_short!("unstaked"), attestor.clone()), amount);
}

/// Publishes when a rollup batch Merkle root is accepted on-chain.
pub fn batch_root_submitted(
    env: &Env,
    root: &BytesN<32>,
    batch_seq: u64,
    submitter: &Address,
    submitted_at: u64,
) {
    env.events().publish(
        (symbol_short!("batchrt"), submitter.clone(), batch_seq),
        (root.clone(), submitted_at),
    );
}

/// Publishes when a micro-commitment is force-included outside the batch path.
pub fn forced_inclusion(
    env: &Env,
    leaf_hash: &BytesN<32>,
    sequence_id: u64,
    submitter: &Address,
    included_at: u64,
) {
    env.events().publish(
        (symbol_short!("forcein"), submitter.clone(), sequence_id),
        (leaf_hash.clone(), included_at),
    );
}

/// Publishes an event when the fee oracle updates its recommendation.
pub fn fee_oracle_updated(env: &Env, recommended_fee: i128, ledger: u32) {
    env.events()
        .publish((symbol_short!("fee_upd"), ledger), recommended_fee);
}

/// Publishes an event when an external escrow binding is verified against a commitment.
pub fn escrow_binding_verified(env: &Env, pact_id: u64, escrow: &Address, terms_hash: &BytesN<32>) {
    env.events().publish(
        (symbol_short!("esc_bind"), pact_id, escrow.clone()),
        terms_hash.clone(),
    );
}
