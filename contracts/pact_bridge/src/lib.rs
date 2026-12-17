//! Non-custodial binding and settlement-finalization adapter (`pact_bridge`).
//!
//! # Security & Ownership Boundaries
//! * **Non-custodial**: This contract holds zero tokens and has no token-transfer
//!   or seizure authority. Escrow funds remain solely in the bound escrow account.
//! * **Intake vs Exit Pause (#489)**: `pause_intake` (callable by `admin` or
//!   `PauseGuardian`) halts new `bind_pact_escrow` intake without blocking
//!   `finalize_settlement` or participant refunds/exits. `pause_exit` is
//!   restricted exclusively to `admin`.
//! * **Paid-History Finalization (#490)**: Only a verified bound escrow or the
//!   buyer may finalize settlement evidence; seller self-attestation is rejected
//!   (`Error::SelfAttestationForbidden`).

#![no_std]

use registry::reputation::PaidOutcomeKind;
use registry::RegistryContractClient;
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, symbol_short, Address,
    BytesN, Env,
};

pub const SCHEMA_VERSION_V1: u32 = 1;
pub const TTL_THRESHOLD_LEDGERS: u32 = 14 * 17280;
pub const TTL_EXTEND_LEDGERS: u32 = 30 * 17280;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum BridgeError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    NotAdmin = 3,
    NotPauseGuardian = 4,
    NotUpgradeAdmin = 5,
    IntakePaused = 6,
    ExitPaused = 7,
    Unauthorized = 8,
    SelfAttestationForbidden = 9,
    InvalidBinding = 10,
    BindingNotFound = 11,
    BindingConflict = 12,
    InvalidSettlementEvidence = 13,
    SettlementAlreadyFinalized = 14,
    SchemaDowngrade = 15,
    UnsupportedSchemaVersion = 16,
    Overflow = 17,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PactBinding {
    pub commitment_id: u64,
    pub pact_id_hash: BytesN<32>,
    pub escrow_address: Address,
    pub buyer: Address,
    pub seller: Address,
    pub total_amount: i128,
    pub bound_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SettlementEvidence {
    pub commitment_id: u64,
    pub settlement_digest: BytesN<32>,
    pub paid_amount: i128,
    pub refund_amount: i128,
    pub kind: PaidOutcomeKind,
    pub settled_at: u64,
    pub finalized_by: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum BridgeKey {
    Admin,
    Registry,
    UpgradeAdmin,
    SchemaVersion,
    IntakePaused,
    ExitPaused,
    PauseGuardian,
    Binding(u64),
    Settlement(u64),
}

#[contract]
pub struct PactBridgeContract;

#[contractimpl]
impl PactBridgeContract {
    /// Initializes the non-custodial `pact_bridge` adapter.
    pub fn initialize(env: Env, admin: Address, registry: Address, upgrade_admin: Address) {
        if env.storage().instance().has(&BridgeKey::Admin) {
            panic_with_error!(&env, BridgeError::AlreadyInitialized);
        }
        admin.require_auth();

        env.storage().instance().set(&BridgeKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&BridgeKey::Registry, &registry);
        env.storage()
            .instance()
            .set(&BridgeKey::UpgradeAdmin, &upgrade_admin);
        env.storage()
            .instance()
            .set(&BridgeKey::SchemaVersion, &SCHEMA_VERSION_V1);
        env.storage()
            .instance()
            .set(&BridgeKey::IntakePaused, &false);
        env.storage().instance().set(&BridgeKey::ExitPaused, &false);
        extend_instance_ttl(&env);

        env.events()
            .publish((symbol_short!("brg_init"), admin), (registry, upgrade_admin));
    }

    pub fn get_admin(env: Env) -> Address {
        require_admin_addr(&env)
    }

    pub fn get_registry(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&BridgeKey::Registry)
            .unwrap_or_else(|| panic_with_error!(&env, BridgeError::NotInitialized))
    }

    pub fn get_upgrade_admin(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&BridgeKey::UpgradeAdmin)
            .unwrap_or_else(|| panic_with_error!(&env, BridgeError::NotInitialized))
    }

    pub fn schema_version(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&BridgeKey::SchemaVersion)
            .unwrap_or(SCHEMA_VERSION_V1)
    }

    pub fn is_intake_paused(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&BridgeKey::IntakePaused)
            .unwrap_or(false)
    }

    pub fn is_exit_paused(env: Env) -> bool {
        env.storage()
            .instance()
            .get(&BridgeKey::ExitPaused)
            .unwrap_or(false)
    }

    pub fn get_pause_guardian(env: Env) -> Option<Address> {
        env.storage().instance().get(&BridgeKey::PauseGuardian)
    }

    pub fn set_pause_guardian(env: Env, admin: Address, guardian: Option<Address>) {
        admin.require_auth();
        if admin != require_admin_addr(&env) {
            panic_with_error!(&env, BridgeError::NotAdmin);
        }
        let old: Option<Address> = env.storage().instance().get(&BridgeKey::PauseGuardian);
        match &guardian {
            Some(addr) => env.storage().instance().set(&BridgeKey::PauseGuardian, addr),
            None => env.storage().instance().remove(&BridgeKey::PauseGuardian),
        }
        extend_instance_ttl(&env);
        env.events()
            .publish((symbol_short!("pguard"),), (old, guardian));
    }

    /// Pauses new pact-escrow bindings without halting settlement finalization or exits.
    pub fn pause_intake(env: Env, caller: Address) {
        caller.require_auth();
        require_admin_or_guardian(&env, &caller);
        env.storage()
            .instance()
            .set(&BridgeKey::IntakePaused, &true);
        extend_instance_ttl(&env);
        env.events()
            .publish((symbol_short!("intkpause"),), caller);
    }

    /// Resumes new pact-escrow bindings.
    pub fn unpause_intake(env: Env, caller: Address) {
        caller.require_auth();
        require_admin_or_guardian(&env, &caller);
        env.storage()
            .instance()
            .set(&BridgeKey::IntakePaused, &false);
        extend_instance_ttl(&env);
        env.events()
            .publish((symbol_short!("intkunp"),), caller);
    }

    /// Pauses settlement finalization / exit paths (admin only).
    pub fn pause_exit(env: Env, admin: Address) {
        admin.require_auth();
        if admin != require_admin_addr(&env) {
            panic_with_error!(&env, BridgeError::NotAdmin);
        }
        env.storage().instance().set(&BridgeKey::ExitPaused, &true);
        extend_instance_ttl(&env);
        env.events().publish((symbol_short!("exitpause"),), admin);
    }

    /// Resumes settlement finalization / exit paths (admin only).
    pub fn unpause_exit(env: Env, admin: Address) {
        admin.require_auth();
        if admin != require_admin_addr(&env) {
            panic_with_error!(&env, BridgeError::NotAdmin);
        }
        env.storage().instance().set(&BridgeKey::ExitPaused, &false);
        extend_instance_ttl(&env);
        env.events().publish((symbol_short!("exitunp"),), admin);
    }

    /// Transfers upgrade authority (must be authorized by current `UpgradeAdmin`, i.e. Timelock).
    pub fn set_upgrade_admin(env: Env, new_admin: Address) {
        let current = Self::get_upgrade_admin(env.clone());
        current.require_auth();
        env.storage()
            .instance()
            .set(&BridgeKey::UpgradeAdmin, &new_admin);
        extend_instance_ttl(&env);
        env.events()
            .publish((symbol_short!("upgadmin"), new_admin), current);
    }

    /// Upgrades this bridge contract's Wasm in-place (Timelock / `UpgradeAdmin` only).
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>, new_schema_version: u32) {
        let current_admin = Self::get_upgrade_admin(env.clone());
        current_admin.require_auth();

        let current_version = Self::schema_version(env.clone());
        if new_schema_version < current_version {
            panic_with_error!(&env, BridgeError::SchemaDowngrade);
        }
        if new_schema_version > SCHEMA_VERSION_V1 {
            panic_with_error!(&env, BridgeError::UnsupportedSchemaVersion);
        }
        env.storage()
            .instance()
            .set(&BridgeKey::SchemaVersion, &new_schema_version);
        extend_instance_ttl(&env);

        env.events().publish(
            (symbol_short!("upgraded"), new_wasm_hash.clone()),
            (current_version, new_schema_version),
        );
        env.deployer().update_current_contract_wasm(new_wasm_hash);
    }

    /// Binds a registry commitment to a non-custodial escrow account and participants.
    ///
    /// Gated by intake pause; idempotent on exact replay.
    #[allow(clippy::too_many_arguments)]
    pub fn bind_pact_escrow(
        env: Env,
        caller: Address,
        commitment_id: u64,
        pact_id_hash: BytesN<32>,
        escrow_address: Address,
        buyer: Address,
        seller: Address,
        total_amount: i128,
    ) {
        if Self::is_intake_paused(env.clone()) {
            panic_with_error!(&env, BridgeError::IntakePaused);
        }
        caller.require_auth();

        if caller != buyer && caller != seller {
            panic_with_error!(&env, BridgeError::Unauthorized);
        }
        if buyer == seller
            || escrow_address == buyer
            || escrow_address == seller
            || total_amount <= 0
            || pact_id_hash == BytesN::from_array(&env, &[0u8; 32])
        {
            panic_with_error!(&env, BridgeError::InvalidBinding);
        }

        let key = BridgeKey::Binding(commitment_id);
        if let Some(existing) = env
            .storage()
            .persistent()
            .get::<BridgeKey, PactBinding>(&key)
        {
            if existing.pact_id_hash == pact_id_hash
                && existing.escrow_address == escrow_address
                && existing.buyer == buyer
                && existing.seller == seller
                && existing.total_amount == total_amount
            {
                return;
            }
            panic_with_error!(&env, BridgeError::BindingConflict);
        }

        let binding = PactBinding {
            commitment_id,
            pact_id_hash: pact_id_hash.clone(),
            escrow_address: escrow_address.clone(),
            buyer,
            seller,
            total_amount,
            bound_at: env.ledger().timestamp(),
        };
        env.storage().persistent().set(&key, &binding);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD_LEDGERS, TTL_EXTEND_LEDGERS);

        env.events().publish(
            (symbol_short!("pactbind"), commitment_id),
            (pact_id_hash, escrow_address, total_amount),
        );
    }

    /// Finalizes a payment-backed outcome in the registry from verified bound escrow
    /// settlement evidence.
    ///
    /// Gated by exit pause (NOT intake pause, so participant exits remain open when
    /// intake is halted). Rejects seller self-attestation (`Error::SelfAttestationForbidden`).
    #[allow(clippy::too_many_arguments)]
    pub fn finalize_settlement(
        env: Env,
        caller: Address,
        commitment_id: u64,
        settlement_digest: BytesN<32>,
        paid_amount: i128,
        refund_amount: i128,
        kind: PaidOutcomeKind,
        settled_at: u64,
    ) {
        if Self::is_exit_paused(env.clone()) {
            panic_with_error!(&env, BridgeError::ExitPaused);
        }
        caller.require_auth();

        let binding: PactBinding = env
            .storage()
            .persistent()
            .get(&BridgeKey::Binding(commitment_id))
            .unwrap_or_else(|| panic_with_error!(&env, BridgeError::BindingNotFound));

        // Seller self-attestation can never finalize paid-completion history.
        if caller == binding.seller {
            panic_with_error!(&env, BridgeError::SelfAttestationForbidden);
        }
        if caller != binding.escrow_address && caller != binding.buyer {
            panic_with_error!(&env, BridgeError::Unauthorized);
        }

        if paid_amount < 0 || refund_amount < 0 {
            panic_with_error!(&env, BridgeError::InvalidSettlementEvidence);
        }
        let total_allocated = paid_amount
            .checked_add(refund_amount)
            .unwrap_or_else(|| panic_with_error!(&env, BridgeError::Overflow));
        if total_allocated > binding.total_amount {
            panic_with_error!(&env, BridgeError::InvalidSettlementEvidence);
        }

        let valid_kind = match kind {
            PaidOutcomeKind::Paid | PaidOutcomeKind::Late => paid_amount > 0 && refund_amount == 0,
            PaidOutcomeKind::SplitResolved => paid_amount > 0 && refund_amount > 0,
            PaidOutcomeKind::Refunded => refund_amount > 0,
            PaidOutcomeKind::Cancelled => paid_amount == 0 && refund_amount == 0,
        };
        if !valid_kind || settlement_digest == BytesN::from_array(&env, &[0u8; 32]) {
            panic_with_error!(&env, BridgeError::InvalidSettlementEvidence);
        }

        let s_key = BridgeKey::Settlement(commitment_id);
        if let Some(existing) = env
            .storage()
            .persistent()
            .get::<BridgeKey, SettlementEvidence>(&s_key)
        {
            if existing.settlement_digest == settlement_digest
                && existing.paid_amount == paid_amount
                && existing.refund_amount == refund_amount
                && existing.kind == kind
            {
                return;
            }
            panic_with_error!(&env, BridgeError::SettlementAlreadyFinalized);
        }

        let effective_settled_at = if settled_at > 0 {
            settled_at
        } else {
            env.ledger().timestamp()
        };

        let evidence = SettlementEvidence {
            commitment_id,
            settlement_digest: settlement_digest.clone(),
            paid_amount,
            refund_amount,
            kind,
            settled_at: effective_settled_at,
            finalized_by: caller,
        };
        env.storage().persistent().set(&s_key, &evidence);
        env.storage()
            .persistent()
            .extend_ttl(&s_key, TTL_THRESHOLD_LEDGERS, TTL_EXTEND_LEDGERS);

        let registry_addr = Self::get_registry(env.clone());
        let registry = RegistryContractClient::new(&env, &registry_addr);
        registry.finalize_paid_outcome(
            &env.current_contract_address(),
            &commitment_id,
            &binding.pact_id_hash,
            &settlement_digest,
            &binding.escrow_address,
            &binding.buyer,
            &binding.seller,
            &paid_amount,
            &refund_amount,
            &kind,
            &effective_settled_at,
        );

        env.events().publish(
            (symbol_short!("settlefin"), commitment_id),
            (kind, paid_amount, refund_amount, settlement_digest),
        );
    }

    pub fn get_binding(env: Env, commitment_id: u64) -> Option<PactBinding> {
        let key = BridgeKey::Binding(commitment_id);
        let binding = env.storage().persistent().get(&key);
        if binding.is_some() {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD_LEDGERS, TTL_EXTEND_LEDGERS);
        }
        binding
    }

    pub fn get_settlement_evidence(env: Env, commitment_id: u64) -> Option<SettlementEvidence> {
        let key = BridgeKey::Settlement(commitment_id);
        let evidence = env.storage().persistent().get(&key);
        if evidence.is_some() {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD_LEDGERS, TTL_EXTEND_LEDGERS);
        }
        evidence
    }
}

fn require_admin_addr(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&BridgeKey::Admin)
        .unwrap_or_else(|| panic_with_error!(env, BridgeError::NotInitialized))
}

fn require_admin_or_guardian(env: &Env, caller: &Address) {
    let admin = require_admin_addr(env);
    if caller == &admin {
        return;
    }
    if let Some(guardian) = env
        .storage()
        .instance()
        .get::<BridgeKey, Address>(&BridgeKey::PauseGuardian)
    {
        if caller == &guardian {
            return;
        }
    }
    panic_with_error!(env, BridgeError::NotPauseGuardian);
}

fn extend_instance_ttl(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD_LEDGERS, TTL_EXTEND_LEDGERS);
}

#[cfg(test)]
mod test;
