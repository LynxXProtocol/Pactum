//! Registry event emitters.
//!
//! PACT-009 compatibility contract: the short symbolic topics below are the
//! stable on-chain layout consumed by existing indexers and must not be renamed
//! or removed without a new contract version. Off-chain consumers wrap each
//! event in the versioned envelope defined in `packages/domain/src/events.ts`;
//! additive payload fields are compatible, while unknown topics fail closed.
//! See `docs/api-event-compatibility.md` for the full mapping.

use crate::commitments::CommitmentStatus;
use crate::reputation::{PaidOutcomeKind, ReputationV2};
use soroban_sdk::{contracttype, symbol_short, Address, BytesN, Env, IntoVal, Symbol, TryIntoVal, Vec};

/// Version tag for settlement lifecycle events. Bump only when the payload
/// shape changes in a backward-incompatible way; decoders must reject any
/// version they do not understand.
pub const SETTLEMENT_EVENT_VERSION: u32 = 1;

/// Lifecycle stages of a settlement that the backend projects.
///
/// The enum is intentionally coarse: it describes *what happened* to a
/// settlement, never the terms of the underlying agreement.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SettlementLifecycleKind {
    Created = 0,
    Attested = 1,
    Disputed = 2,
    Resolved = 3,
    Confirmed = 4,
    Failed = 5,
}

/// Versioned settlement lifecycle event payload.
///
/// Only public, projectable identifiers and amounts are carried. Plaintext
/// terms, terms-hash preimages, private evidence and any other private
/// agreement data are explicitly excluded from this struct.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SettlementLifecycleEvent {
    /// Event schema version (`SETTLEMENT_EVENT_VERSION`).
    pub version: u32,
    /// Binding id of the pact/commitment this settlement belongs to.
    pub pact_id: u64,
    /// Operation identity (sequence number of the settlement operation).
    pub operation_id: u64,
    /// Lifecycle stage being reported.
    pub kind: SettlementLifecycleKind,
    /// Amount moved or committed by the operation, in the asset's base units.
    pub amount: i128,
    /// Optional asset identifier (e.g. a Stellar asset contract address).
    pub asset: Option<Address>,
    /// Optional network identifier (e.g. testnet passphrase hash).
    pub network: Option<BytesN<32>>,
}

/// Emits a versioned settlement lifecycle event.
///
/// The topic is versioned (`stlmtv1`) so indexers can distinguish payload
/// shapes without inspecting the body. The payload is the canonical encoded
/// form produced by [`encode_settlement_lifecycle`].
pub fn emit_settlement_lifecycle(env: &Env, event: &SettlementLifecycleEvent) {
    let payload = encode_settlement_lifecycle(env, event);
    env.events().publish(
        (symbol_short!("stlmtv1"), event.pact_id, event.operation_id),
        payload,
    );
}

/// Encodes a settlement lifecycle event into its canonical on-chain payload.
///
/// Fails closed: an event whose `version` is not `SETTLEMENT_EVENT_VERSION`
/// is rejected rather than emitted, so a malformed event can never be
/// published under a versioned topic.
pub fn encode_settlement_lifecycle(
    env: &Env,
    event: &SettlementLifecycleEvent,
) -> Vec<soroban_sdk::Val> {
    if event.version != SETTLEMENT_EVENT_VERSION {
        panic!("unsupported settlement event version");
    }
    let mut out: Vec<soroban_sdk::Val> = Vec::new(env);
    out.push_back(event.version.into_val(env));
    out.push_back(event.pact_id.into_val(env));
    out.push_back(event.operation_id.into_val(env));
    out.push_back((event.kind as u32).into_val(env));
    out.push_back(event.amount.into_val(env));
    match &event.asset {
        Some(asset) => {
            out.push_back(1u32.into_val(env));
            out.push_back(asset.clone().into_val(env));
        }
        None => {
            out.push_back(0u32.into_val(env));
        }
    }
    match &event.network {
        Some(network) => {
            out.push_back(1u32.into_val(env));
            out.push_back(network.clone().into_val(env));
        }
        None => {
            out.push_back(0u32.into_val(env));
        }
    }
    out
}

/// Decodes a canonical settlement lifecycle payload back into a struct.
///
/// Fails closed on unknown versions, truncated payloads, or invalid enum
/// discriminants. Returns `Err` rather than panicking so callers can decide
/// whether to skip or quarantine a malformed log entry.
pub fn decode_settlement_lifecycle(
    env: &Env,
    payload: &Vec<soroban_sdk::Val>,
) -> Result<SettlementLifecycleEvent, Symbol> {
    let len = payload.len();
    if len < 5 {
        return Err(symbol_short!("badpayld"));
    }
    let version: u32 = payload
        .get(0)
        .ok_or(symbol_short!("badpayld"))?
        .try_into_val(env)
        .map_err(|_| symbol_short!("badpayld"))?;
    if version != SETTLEMENT_EVENT_VERSION {
        return Err(symbol_short!("badver"));
    }
    let pact_id: u64 = payload
        .get(1)
        .ok_or(symbol_short!("badpayld"))?
        .try_into_val(env)
        .map_err(|_| symbol_short!("badpayld"))?;
    let operation_id: u64 = payload
        .get(2)
        .ok_or(symbol_short!("badpayld"))?
        .try_into_val(env)
        .map_err(|_| symbol_short!("badpayld"))?;
    let kind_raw: u32 = payload
        .get(3)
        .ok_or(symbol_short!("badpayld"))?
        .try_into_val(env)
        .map_err(|_| symbol_short!("badpayld"))?;
    let kind = match kind_raw {
        0 => SettlementLifecycleKind::Created,
        1 => SettlementLifecycleKind::Attested,
        2 => SettlementLifecycleKind::Disputed,
        3 => SettlementLifecycleKind::Resolved,
        4 => SettlementLifecycleKind::Confirmed,
        5 => SettlementLifecycleKind::Failed,
        _ => return Err(symbol_short!("badkind")),
    };
    let amount: i128 = payload
        .get(4)
        .ok_or(symbol_short!("badpayld"))?
        .try_into_val(env)
        .map_err(|_| symbol_short!("badpayld"))?;

    let mut idx: u32 = 5;
    let asset = if idx < len {
        let flag: u32 = payload
            .get(idx)
            .ok_or(symbol_short!("badpayld"))?
            .try_into_val(env)
            .map_err(|_| symbol_short!("badpayld"))?;
        idx += 1;
        if flag == 1 {
            let val = payload.get(idx).ok_or(symbol_short!("badpayld"))?;
            idx += 1;
            Some(val.try_into_val(env).map_err(|_| symbol_short!("badpayld"))?)
        } else if flag == 0 {
            None
        } else {
            return Err(symbol_short!("badpayld"));
        }
    } else {
        None
    };

    let network = if idx < len {
        let flag: u32 = payload
            .get(idx)
            .ok_or(symbol_short!("badpayld"))?
            .try_into_val(env)
            .map_err(|_| symbol_short!("badpayld"))?;
        idx += 1;
        if flag == 1 {
            let val = payload.get(idx).ok_or(symbol_short!("badpayld"))?;
            Some(val.try_into_val(env).map_err(|_| symbol_short!("badpayld"))?)
        } else if flag == 0 {
            None
        } else {
            return Err(symbol_short!("badpayld"));
        }
    } else {
        None
    };

    Ok(SettlementLifecycleEvent {
        version,
        pact_id,
        operation_id,
        kind,
        amount,
        asset,
        network,
    })
}

/// Publishes an event when a provider's implementation identity is pinned.
///
/// Only the implementation hash is emitted; no private data is included.
pub fn provider_implementation_pinned(
    env: &Env,
    provider: &Address,
    implementation_hash: &BytesN<32>,
) {
    env.events().publish(
        (symbol_short!("provpin"), provider.clone()),
        implementation_hash.clone(),
    );
}

/// Publishes an event when a provider upgrade attempt is rejected.
///
/// `reason_code` is a short, non-sensitive diagnostic code (e.g. `drift`,
/// `unpinned`, `quarantined`). Only hashes and identifiers are emitted.
pub fn provider_upgrade_rejected(
    env: &Env,
    provider: &Address,
    attempted_hash: &BytesN<32>,
    reason_code: Symbol,
) {
    env.events().publish(
        (symbol_short!("provrej"), provider.clone()),
        (attempted_hash.clone(), reason_code),
    );
}

/// Publishes an event when a provider is quarantined because its
/// implementation no longer matches the pinned identity.
///
/// Existing exit procedures remain available; only new bindings are blocked.
pub fn provider_quarantined(
    env: &Env,
    provider: &Address,
    implementation_hash: &BytesN<32>,
) {
    env.events().publish(
        (symbol_short!("provquar"), provider.clone()),
        implementation_hash.clone(),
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

/// Publishes an event when the authorized pact bridge address changes.
pub fn pact_bridge_changed(env: &Env, old: Option<&Address>, bridge: &Address) {
    env.events().publish(
        (symbol_short!("pactbrdg"),),
        (old.cloned(), bridge.clone()),
    );
}

/// Publishes an event when a payment-backed outcome is finalized.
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
        (kind as u32, paid_amount, refund_amount, settlement_digest.clone()),
    );
}

/// Publishes an event when a provider upgrade attempt is rejected due to
/// implementation identity drift.
pub fn provider_implementation_rejected(
    env: &Env,
    provider: &Address,
    observed_hash: &BytesN<32>,
    pinned: &BytesN<32>,
) {
    env.events().publish(
        (symbol_short!("provrej"), provider.clone()),
        (observed_hash.clone(), pinned.clone()),
    );
}

/// Publishes an event when the pause guardian changes.
pub fn pause_guardian_changed(env: &Env, old: Option<&Address>, new: Option<&Address>) {
    env.events().publish(
        (symbol_short!("pausgrd"),),
        (old.cloned(), new.cloned()),
    );
}

/// Publishes an event when new risk intake is paused.
pub fn intake_paused(env: &Env, caller: &Address) {
    env.events()
        .publish((symbol_short!("intkpaus"), caller.clone()), ());
}

/// Publishes an event when new risk intake is resumed.
pub fn intake_unpaused(env: &Env, caller: &Address) {
    env.events()
        .publish((symbol_short!("intkres"), caller.clone()), ());
}

/// Publishes an event when money-exit paths are paused.
pub fn exit_paused(env: &Env, admin: &Address) {
    env.events()
        .publish((symbol_short!("exitpaus"), admin.clone()), ());
}

/// Publishes an event when money-exit paths are resumed.
pub fn exit_unpaused(env: &Env, admin: &Address) {
    env.events()
        .publish((symbol_short!("exitres"), admin.clone()), ());
}
