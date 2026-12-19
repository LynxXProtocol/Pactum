#![cfg(test)]

use crate::{types::BindingStatus, PactBridgeContract, PactBridgeContractClient};
use registry::{RegistryContract, RegistryContractClient};
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Ledger},
    vec, Address, BytesN, Env,
};

fn setup_env() -> (
    Env,
    Address,
    RegistryContractClient<'static>,
    PactBridgeContractClient<'static>,
    Address,
    Address,
    Address,
    Address,
    Address,
    BytesN<32>,
    BytesN<32>,
) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| {
        l.timestamp = 1_000;
    });

    let admin = Address::generate(&env);
    let arbitrator = Address::generate(&env);
    let buyer = Address::generate(&env);
    let seller = Address::generate(&env);
    let asset = Address::generate(&env);
    let provider = Address::generate(&env);
    let escrow = Address::generate(&env);

    let registry_id = env.register(RegistryContract, ());
    let registry = RegistryContractClient::new(&env, &registry_id);
    registry.initialize(&vec![&env, arbitrator.clone()], &admin);

    let bridge_id = env.register(PactBridgeContract, ());
    let bridge = PactBridgeContractClient::new(&env, &bridge_id);
    bridge.initialize(&admin, &registry_id);

    let code_hash = BytesN::from_array(&env, &[0xAB; 32]);
    let terms_digest = BytesN::from_array(&env, &[0x11; 32]);

    bridge.register_provider(&provider, &1, &code_hash, &true);

    (
        env,
        admin,
        registry,
        bridge,
        buyer,
        seller,
        asset,
        provider,
        escrow,
        code_hash,
        terms_digest,
    )
}

#[test]
fn binds_and_verifies_unique_escrow_to_registry_commitment() {
    let (
        env,
        _admin,
        registry,
        bridge,
        buyer,
        seller,
        asset,
        provider,
        escrow,
        code_hash,
        terms_digest,
    ) = setup_env();

    let arbitrator = registry.get_arbitrator();
    let pact_id = registry.create_commitment(
        &buyer,
        &seller,
        &terms_digest,
        &5_000,
        &arbitrator,
        &None,
        &None,
        &vec![&env],
        &0,
    );

    let binding = bridge.bind_escrow_v2(
        &pact_id,
        &symbol_short!("testnet"),
        &escrow,
        &buyer,
        &seller,
        &asset,
        &100_000_000,
        &terms_digest,
        &crate::types::ProviderIdentity {
            provider: provider.clone(),
            version: 1,
            code_hash: code_hash.clone(),
        },
    );

    assert_eq!(binding.pact_id, pact_id);
    assert_eq!(binding.status, BindingStatus::Bound);
    assert_eq!(bridge.get_pact_by_escrow(&escrow), Some(pact_id));
    assert!(bridge.verify_binding(
        &pact_id,
        &symbol_short!("testnet"),
        &escrow,
        &buyer,
        &seller,
        &asset,
        &100_000_000,
        &terms_digest,
        &1,
    ));

    bridge.mark_funded(&pact_id, &escrow);
    bridge.finalize_binding(&pact_id, &escrow);
    assert_eq!(
        bridge.get_binding(&pact_id).unwrap().status,
        BindingStatus::Finalized
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #8)")]
fn rejects_mutable_provider_registration() {
    let (_env, _admin, _registry, bridge, _buyer, _seller, _asset, provider, _escrow, code_hash, _) =
        setup_env();
    bridge.register_provider(&provider, &2, &code_hash, &false);
}

#[test]
#[should_panic(expected = "Error(Contract, #5)")]
fn rejects_presenting_same_escrow_for_second_pact() {
    let (
        env,
        _admin,
        registry,
        bridge,
        buyer,
        seller,
        asset,
        provider,
        escrow,
        code_hash,
        terms_digest,
    ) = setup_env();

    let arbitrator = registry.get_arbitrator();
    let pact_1 = registry.create_commitment(
        &buyer,
        &seller,
        &terms_digest,
        &5_000,
        &arbitrator,
        &None,
        &None,
        &vec![&env],
        &0,
    );
    let pact_2 = registry.create_commitment(
        &buyer,
        &seller,
        &terms_digest,
        &6_000,
        &arbitrator,
        &None,
        &None,
        &vec![&env],
        &0,
    );

    bridge.bind_escrow_v2(
        &pact_1,
        &symbol_short!("testnet"),
        &escrow,
        &buyer,
        &seller,
        &asset,
        &100_000_000,
        &terms_digest,
        &crate::types::ProviderIdentity {
            provider: provider.clone(),
            version: 1,
            code_hash: code_hash.clone(),
        },
    );

    bridge.bind_escrow_v2(
        &pact_2,
        &symbol_short!("testnet"),
        &escrow,
        &buyer,
        &seller,
        &asset,
        &100_000_000,
        &terms_digest,
        &crate::types::ProviderIdentity {
            provider: provider.clone(),
            version: 1,
            code_hash: code_hash.clone(),
        },
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #14)")]
fn rejects_binding_when_terms_digest_mismatches_registry() {
    let (
        env,
        _admin,
        registry,
        bridge,
        buyer,
        seller,
        asset,
        provider,
        escrow,
        code_hash,
        terms_digest,
    ) = setup_env();

    let arbitrator = registry.get_arbitrator();
    let pact_id = registry.create_commitment(
        &buyer,
        &seller,
        &terms_digest,
        &5_000,
        &arbitrator,
        &None,
        &None,
        &vec![&env],
        &0,
    );
    let wrong_digest = BytesN::from_array(&env, &[0x99; 32]);

    bridge.bind_escrow_v2(
        &pact_id,
        &symbol_short!("testnet"),
        &escrow,
        &buyer,
        &seller,
        &asset,
        &100_000_000,
        &wrong_digest,
        &crate::types::ProviderIdentity {
            provider: provider.clone(),
            version: 1,
            code_hash: code_hash.clone(),
        },
    );
}
