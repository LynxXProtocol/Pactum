#![no_std]
#![allow(clippy::too_many_arguments)]

pub mod errors;
pub mod events;
pub mod types;

#[cfg(test)]
mod test;

use errors::BridgeError;
use soroban_sdk::{
    contract, contractimpl, panic_with_error, vec, xdr::ToXdr, Address, Bytes, BytesN, Env,
    IntoVal, Map, Symbol, TryFromVal, Val,
};
use types::{BindingStatus, DataKey, EscrowBinding, ProviderIdentity, ProviderSpec};

fn enter_reentrancy(env: &Env) {
    if env.storage().instance().has(&DataKey::ReentrancyLock) {
        panic_with_error!(env, BridgeError::ReentrantCall);
    }
    env.storage()
        .instance()
        .set(&DataKey::ReentrancyLock, &true);
}

fn exit_reentrancy(env: &Env) {
    env.storage().instance().remove(&DataKey::ReentrancyLock);
}

fn require_admin(env: &Env) -> Address {
    let admin: Address = env
        .storage()
        .instance()
        .get(&DataKey::Admin)
        .unwrap_or_else(|| panic_with_error!(env, BridgeError::NotInitialized));
    admin.require_auth();
    admin
}

fn require_registry(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Registry)
        .unwrap_or_else(|| panic_with_error!(env, BridgeError::NotInitialized))
}

fn binding_tuple_digest(
    env: &Env,
    network: &Symbol,
    escrow_address: &Address,
    buyer: &Address,
    seller: &Address,
    asset: &Address,
    amount: i128,
    terms_digest: &BytesN<32>,
    provider_version: u32,
) -> BytesN<32> {
    let mut payload = Bytes::new(env);
    payload.append(&network.clone().to_xdr(env));
    payload.append(&escrow_address.clone().to_xdr(env));
    payload.append(&buyer.clone().to_xdr(env));
    payload.append(&seller.clone().to_xdr(env));
    payload.append(&asset.clone().to_xdr(env));
    payload.append(&amount.to_xdr(env));
    payload.append(&terms_digest.clone().to_xdr(env));
    payload.append(&provider_version.to_xdr(env));
    env.crypto().sha256(&payload).into()
}

fn verify_registry_commitment(
    env: &Env,
    registry: &Address,
    pact_id: u64,
    buyer: &Address,
    seller: &Address,
    terms_digest: &BytesN<32>,
) {
    let fn_name = Symbol::new(env, "get_commitment");
    let args = vec![env, pact_id.into_val(env)];
    let raw: Map<Symbol, Val> = env.invoke_contract(registry, &fn_name, args);

    let issuer_val = raw
        .get(Symbol::new(env, "issuer"))
        .unwrap_or_else(|| panic_with_error!(env, BridgeError::CommitmentMismatch));
    let counterparty_val = raw
        .get(Symbol::new(env, "counterparty"))
        .unwrap_or_else(|| panic_with_error!(env, BridgeError::CommitmentMismatch));
    let terms_val = raw
        .get(Symbol::new(env, "terms_hash"))
        .unwrap_or_else(|| panic_with_error!(env, BridgeError::CommitmentMismatch));

    let issuer = Address::try_from_val(env, &issuer_val)
        .unwrap_or_else(|_| panic_with_error!(env, BridgeError::CommitmentMismatch));
    let counterparty = Address::try_from_val(env, &counterparty_val)
        .unwrap_or_else(|_| panic_with_error!(env, BridgeError::CommitmentMismatch));
    let on_chain_terms = BytesN::<32>::try_from_val(env, &terms_val)
        .unwrap_or_else(|_| panic_with_error!(env, BridgeError::CommitmentMismatch));

    if &on_chain_terms != terms_digest {
        panic_with_error!(env, BridgeError::CommitmentMismatch);
    }

    let parties_match = (&issuer == buyer && &counterparty == seller)
        || (&issuer == seller && &counterparty == buyer);
    if !parties_match {
        panic_with_error!(env, BridgeError::CommitmentMismatch);
    }
}

/// Non-custodial binding and finalization adapter for Payment Pacts.
///
/// Binds accepted registry terms to a unique, immutable escrow implementation so
/// unrelated or duplicate escrows can never be presented as a funded pact.
#[contract]
pub struct PactBridgeContract;

#[contractimpl]
impl PactBridgeContract {
    /// Initializes the bridge with an admin and the canonical Pactum registry contract.
    pub fn initialize(env: Env, admin: Address, registry: Address) {
        if env.storage().instance().has(&DataKey::Admin) {
            panic_with_error!(&env, BridgeError::AlreadyInitialized);
        }
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Registry, &registry);
    }

    /// Registers an approved, immutable escrow provider implementation.
    ///
    /// Rejects mutable implementations (`immutable == false`) fail-closed.
    pub fn register_provider(
        env: Env,
        provider: Address,
        version: u32,
        code_hash: BytesN<32>,
        immutable: bool,
    ) {
        require_admin(&env);
        if !immutable {
            panic_with_error!(&env, BridgeError::MutableImplementation);
        }

        let spec = ProviderSpec {
            provider: provider.clone(),
            version,
            code_hash: code_hash.clone(),
            immutable: true,
            active: true,
        };
        env.storage()
            .persistent()
            .set(&DataKey::Provider(provider.clone(), version), &spec);
        events::provider_registered(&env, &provider, version, &code_hash);
    }

    /// Revokes a previously registered provider implementation so no new pacts can bind to it.
    pub fn revoke_provider(env: Env, provider: Address, version: u32) {
        require_admin(&env);
        let key = DataKey::Provider(provider.clone(), version);
        let mut spec: ProviderSpec = env
            .storage()
            .persistent()
            .get(&key)
            .unwrap_or_else(|| panic_with_error!(&env, BridgeError::UnknownProvider));
        spec.active = false;
        env.storage().persistent().set(&key, &spec);
        events::provider_revoked(&env, &provider, version);
    }

    /// Binds accepted pact terms to a unique, immutable escrow instance.
    ///
    /// Enforces:
    /// - Both `buyer` and `seller` authorize the binding.
    /// - `pact_id` exists in the configured `RegistryContract` with matching
    ///   parties and `terms_digest`.
    /// - `provider` + `provider_version` + `provider_code_hash` matches an active,
    ///   immutable registered provider.
    /// - Neither `pact_id`, `escrow_address`, nor the canonical binding tuple has
    ///   already been bound.
    pub fn bind_escrow_v2(
        env: Env,
        pact_id: u64,
        network: Symbol,
        escrow_address: Address,
        buyer: Address,
        seller: Address,
        asset: Address,
        amount: i128,
        terms_digest: BytesN<32>,
        identity: ProviderIdentity,
    ) -> EscrowBinding {
        let provider = identity.provider;
        let provider_version = identity.version;
        let provider_code_hash = identity.code_hash;
        enter_reentrancy(&env);

        if buyer == seller {
            exit_reentrancy(&env);
            panic_with_error!(&env, BridgeError::SameParty);
        }
        if amount <= 0 {
            exit_reentrancy(&env);
            panic_with_error!(&env, BridgeError::InvalidAmount);
        }

        buyer.require_auth();
        seller.require_auth();

        let provider_key = DataKey::Provider(provider.clone(), provider_version);
        let spec: ProviderSpec = env
            .storage()
            .persistent()
            .get(&provider_key)
            .unwrap_or_else(|| {
                exit_reentrancy(&env);
                panic_with_error!(&env, BridgeError::UnknownProvider)
            });

        if !spec.active {
            exit_reentrancy(&env);
            panic_with_error!(&env, BridgeError::UnknownProvider);
        }
        if !spec.immutable {
            exit_reentrancy(&env);
            panic_with_error!(&env, BridgeError::MutableImplementation);
        }
        if spec.code_hash != provider_code_hash || spec.version != provider_version {
            exit_reentrancy(&env);
            panic_with_error!(&env, BridgeError::ProviderVersionMismatch);
        }

        if env
            .storage()
            .persistent()
            .has(&DataKey::BindingByPact(pact_id))
        {
            exit_reentrancy(&env);
            panic_with_error!(&env, BridgeError::DuplicatePactBinding);
        }
        if env
            .storage()
            .persistent()
            .has(&DataKey::PactByEscrow(escrow_address.clone()))
        {
            exit_reentrancy(&env);
            panic_with_error!(&env, BridgeError::DuplicateEscrowBinding);
        }

        let tuple_digest = binding_tuple_digest(
            &env,
            &network,
            &escrow_address,
            &buyer,
            &seller,
            &asset,
            amount,
            &terms_digest,
            provider_version,
        );
        if env
            .storage()
            .persistent()
            .has(&DataKey::TermsBinding(tuple_digest.clone()))
        {
            exit_reentrancy(&env);
            panic_with_error!(&env, BridgeError::DuplicateTermsBinding);
        }

        let registry = require_registry(&env);
        verify_registry_commitment(&env, &registry, pact_id, &buyer, &seller, &terms_digest);

        let binding = EscrowBinding {
            pact_id,
            network: network.clone(),
            escrow_address: escrow_address.clone(),
            buyer: buyer.clone(),
            seller: seller.clone(),
            asset: asset.clone(),
            amount,
            terms_digest: terms_digest.clone(),
            provider,
            provider_version,
            provider_code_hash,
            status: BindingStatus::Bound,
            bound_at: env.ledger().timestamp(),
        };

        env.storage()
            .persistent()
            .set(&DataKey::BindingByPact(pact_id), &binding);
        env.storage()
            .persistent()
            .set(&DataKey::PactByEscrow(escrow_address.clone()), &pact_id);
        env.storage()
            .persistent()
            .set(&DataKey::TermsBinding(tuple_digest), &pact_id);

        events::escrow_bound(
            &env,
            pact_id,
            &network,
            &escrow_address,
            &buyer,
            &seller,
            &asset,
            amount,
            &terms_digest,
            provider_version,
        );

        exit_reentrancy(&env);
        binding
    }

    /// Marks a bound escrow as funded. Only the bound `escrow_address` may authorize this transition.
    pub fn mark_funded(env: Env, pact_id: u64, escrow_address: Address) {
        enter_reentrancy(&env);
        escrow_address.require_auth();

        let mut binding: EscrowBinding = env
            .storage()
            .persistent()
            .get(&DataKey::BindingByPact(pact_id))
            .unwrap_or_else(|| {
                exit_reentrancy(&env);
                panic_with_error!(&env, BridgeError::BindingNotFound)
            });

        if binding.escrow_address != escrow_address {
            exit_reentrancy(&env);
            panic_with_error!(&env, BridgeError::BindingMismatch);
        }
        if binding.status == BindingStatus::Funded {
            exit_reentrancy(&env);
            return;
        }
        if binding.status != BindingStatus::Bound {
            exit_reentrancy(&env);
            panic_with_error!(&env, BridgeError::InvalidBindingState);
        }

        binding.status = BindingStatus::Funded;
        env.storage()
            .persistent()
            .set(&DataKey::BindingByPact(pact_id), &binding);
        events::escrow_funded(&env, pact_id, &escrow_address);
        exit_reentrancy(&env);
    }

    /// Finalizes a funded binding. Only the bound `escrow_address` may authorize finalization.
    pub fn finalize_binding(env: Env, pact_id: u64, escrow_address: Address) {
        enter_reentrancy(&env);
        escrow_address.require_auth();

        let mut binding: EscrowBinding = env
            .storage()
            .persistent()
            .get(&DataKey::BindingByPact(pact_id))
            .unwrap_or_else(|| {
                exit_reentrancy(&env);
                panic_with_error!(&env, BridgeError::BindingNotFound)
            });

        if binding.escrow_address != escrow_address {
            exit_reentrancy(&env);
            panic_with_error!(&env, BridgeError::BindingMismatch);
        }
        if binding.status == BindingStatus::Finalized {
            exit_reentrancy(&env);
            return;
        }
        if binding.status != BindingStatus::Funded {
            exit_reentrancy(&env);
            panic_with_error!(&env, BridgeError::InvalidBindingState);
        }

        binding.status = BindingStatus::Finalized;
        env.storage()
            .persistent()
            .set(&DataKey::BindingByPact(pact_id), &binding);
        events::escrow_finalized(&env, pact_id, &escrow_address);
        exit_reentrancy(&env);
    }

    /// Cancels an unfunded binding with mutual buyer + seller authorization.
    pub fn cancel_binding(env: Env, pact_id: u64) {
        enter_reentrancy(&env);
        let mut binding: EscrowBinding = env
            .storage()
            .persistent()
            .get(&DataKey::BindingByPact(pact_id))
            .unwrap_or_else(|| {
                exit_reentrancy(&env);
                panic_with_error!(&env, BridgeError::BindingNotFound)
            });

        binding.buyer.require_auth();
        binding.seller.require_auth();

        if binding.status == BindingStatus::Cancelled {
            exit_reentrancy(&env);
            return;
        }
        if binding.status != BindingStatus::Bound {
            exit_reentrancy(&env);
            panic_with_error!(&env, BridgeError::InvalidBindingState);
        }

        binding.status = BindingStatus::Cancelled;
        env.storage()
            .persistent()
            .set(&DataKey::BindingByPact(pact_id), &binding);
        events::escrow_cancelled(&env, pact_id, &binding.escrow_address);
        exit_reentrancy(&env);
    }

    /// Verifies that every binding field matches the stored, non-cancelled binding for `pact_id`.
    pub fn verify_binding(
        env: Env,
        pact_id: u64,
        network: Symbol,
        escrow_address: Address,
        buyer: Address,
        seller: Address,
        asset: Address,
        amount: i128,
        terms_digest: BytesN<32>,
        provider_version: u32,
    ) -> bool {
        let Some(binding) = Self::get_binding(env.clone(), pact_id) else {
            return false;
        };
        if binding.status == BindingStatus::Cancelled {
            return false;
        }
        let Some(spec) =
            env.storage()
                .persistent()
                .get::<DataKey, ProviderSpec>(&DataKey::Provider(
                    binding.provider.clone(),
                    binding.provider_version,
                ))
        else {
            return false;
        };
        if !spec.immutable || !spec.active {
            return false;
        }
        binding.network == network
            && binding.escrow_address == escrow_address
            && binding.buyer == buyer
            && binding.seller == seller
            && binding.asset == asset
            && binding.amount == amount
            && binding.terms_digest == terms_digest
            && binding.provider_version == provider_version
    }

    pub fn get_binding(env: Env, pact_id: u64) -> Option<EscrowBinding> {
        env.storage()
            .persistent()
            .get(&DataKey::BindingByPact(pact_id))
    }

    pub fn get_pact_by_escrow(env: Env, escrow_address: Address) -> Option<u64> {
        env.storage()
            .persistent()
            .get(&DataKey::PactByEscrow(escrow_address))
    }

    pub fn get_provider(env: Env, provider: Address, version: u32) -> Option<ProviderSpec> {
        env.storage()
            .persistent()
            .get(&DataKey::Provider(provider, version))
    }
}
