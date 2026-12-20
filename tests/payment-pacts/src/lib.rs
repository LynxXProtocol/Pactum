#![no_std]
//! Reusable adversarial fixtures and real-authorization regression harness for
//! Pactum Payment Pacts (#477).
//!
//! Exercises Soroban's real `__check_auth` account-contract flow (without
//! `mock_all_auths`) to cover missing signatures, replay attacks, adversarial
//! buyer/seller/resolver roles, and malicious cross-contract callbacks.

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    panic_with_error, symbol_short, vec, Address, BytesN, Env, IntoVal, Symbol, Val, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum AccountError {
    MissingSignature = 1,
    InvalidSignature = 2,
    ReplayDetected = 3,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AccountKey {
    ExpectedSigner,
    UsedPayload(BytesN<32>),
}

/// Real Soroban custom account contract fixture used in place of `mock_all_auths`.
///
/// Validates that the caller supplied a matching `BytesN<32>` token in `signatures`
/// and rejects replayed `signature_payload` hashes.
#[contract]
pub struct TestAccountContract;

#[contractimpl]
impl TestAccountContract {
    pub fn init(env: Env, expected_signer: BytesN<32>) {
        env.storage()
            .instance()
            .set(&AccountKey::ExpectedSigner, &expected_signer);
    }
}

#[contractimpl]
impl CustomAccountInterface for TestAccountContract {
    type Signature = Vec<BytesN<32>>;
    type Error = AccountError;

    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signatures: Self::Signature,
        _auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        let payload_bytes: BytesN<32> = signature_payload.into();
        if env
            .storage()
            .persistent()
            .has(&AccountKey::UsedPayload(payload_bytes.clone()))
        {
            return Err(AccountError::ReplayDetected);
        }

        let expected: BytesN<32> = env
            .storage()
            .instance()
            .get(&AccountKey::ExpectedSigner)
            .ok_or(AccountError::MissingSignature)?;

        let provided = signatures.get(0).ok_or(AccountError::MissingSignature)?;
        if provided != expected {
            return Err(AccountError::InvalidSignature);
        }

        env.storage()
            .persistent()
            .set(&AccountKey::UsedPayload(payload_bytes), &true);
        Ok(())
    }
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum MaliciousKey {
    TargetContract,
    AttackAction,
}

/// Adversarial cross-contract callback fixture that attempts unauthorized
/// callbacks into `RegistryContract` or `PactBridgeContract`.
#[contract]
pub struct MaliciousCallbackContract;

#[contractimpl]
impl MaliciousCallbackContract {
    pub fn configure(env: Env, target: Address) {
        env.storage()
            .instance()
            .set(&MaliciousKey::TargetContract, &target);
    }

    /// Attempts to spoof `mark_funded` on `PactBridgeContract` for a pact
    /// whose bound escrow is a different address.
    pub fn spoof_mark_funded(env: Env, pact_id: u64) {
        let target: Address = env
            .storage()
            .instance()
            .get(&MaliciousKey::TargetContract)
            .unwrap_or_else(|| panic_with_error!(&env, AccountError::MissingSignature));
        let self_addr = env.current_contract_address();
        env.invoke_contract::<Val>(
            &target,
            &Symbol::new(&env, "mark_funded"),
            vec![&env, pact_id.into_val(&env), self_addr.into_val(&env)],
        );
    }

    /// Attempts to call `resolve_dispute` on `RegistryContract` as an
    /// unauthorized cross-contract caller.
    pub fn spoof_resolve_dispute(env: Env, pact_id: u64, outcome_val: Val) {
        let target: Address = env
            .storage()
            .instance()
            .get(&MaliciousKey::TargetContract)
            .unwrap_or_else(|| panic_with_error!(&env, AccountError::MissingSignature));
        let self_addr = env.current_contract_address();
        env.invoke_contract::<Val>(
            &target,
            &Symbol::new(&env, "resolve_dispute"),
            vec![
                &env,
                self_addr.into_val(&env),
                pact_id.into_val(&env),
                outcome_val,
            ],
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pact_bridge::{PactBridgeContract, PactBridgeContractClient};
    use registry::{CommitmentStatus, RegistryContract, RegistryContractClient};
    use soroban_sdk::{
        auth::ContractContext,
        testutils::{Address as _, Ledger},
    };

    fn register_account(env: &Env, signer_tag: u8) -> (Address, BytesN<32>) {
        let addr = env.register(TestAccountContract, ());
        let client = TestAccountContractClient::new(env, &addr);
        let secret = BytesN::from_array(env, &[signer_tag; 32]);
        client.init(&secret);
        (addr, secret)
    }

    #[test]
    #[should_panic]
    fn real_auth_rejects_missing_signature_on_create_commitment() {
        let env = Env::default();
        // Deliberately do NOT call env.mock_all_auths().
        env.ledger().with_mut(|l| l.timestamp = 1_000);

        let registry_id = env.register(RegistryContract, ());
        let registry = RegistryContractClient::new(&env, &registry_id);

        let (admin, admin_sig) = register_account(&env, 0x01);
        let (arb, arb_sig) = register_account(&env, 0x02);
        let (buyer, _buyer_sig) = register_account(&env, 0x03);
        let (seller, _) = register_account(&env, 0x04);

        // Initialize with real account-contract auths.
        env.set_auths(&[
            soroban_sdk::xdr::SorobanAuthorizationEntry {
                credentials: soroban_sdk::xdr::SorobanCredentials::Address(
                    soroban_sdk::xdr::SorobanAddressCredentials {
                        address: admin.clone().try_into().unwrap(),
                        nonce: 1,
                        signature_expiration_ledger: 100,
                        signature: vec![&env, admin_sig].into_val(&env),
                    },
                ),
                root_invocation: soroban_sdk::xdr::SorobanAuthorizedInvocation {
                    function: soroban_sdk::xdr::SorobanAuthorizedFunction::ContractFn(
                        soroban_sdk::xdr::InvokeContractArgs {
                            contract_address: registry_id.clone().try_into().unwrap(),
                            function_name: symbol_short!("initialize").try_into().unwrap(),
                            args: vec![
                                &env,
                                vec![&env, arb.clone()].into_val(&env),
                                admin.clone().into_val(&env),
                            ]
                            .try_into()
                            .unwrap(),
                        },
                    ),
                    sub_invocations: Default::default(),
                },
            },
            soroban_sdk::xdr::SorobanAuthorizationEntry {
                credentials: soroban_sdk::xdr::SorobanCredentials::Address(
                    soroban_sdk::xdr::SorobanAddressCredentials {
                        address: arb.clone().try_into().unwrap(),
                        nonce: 1,
                        signature_expiration_ledger: 100,
                        signature: vec![&env, arb_sig].into_val(&env),
                    },
                ),
                root_invocation: soroban_sdk::xdr::SorobanAuthorizedInvocation {
                    function: soroban_sdk::xdr::SorobanAuthorizedFunction::ContractFn(
                        soroban_sdk::xdr::InvokeContractArgs {
                            contract_address: registry_id.clone().try_into().unwrap(),
                            function_name: symbol_short!("initialize").try_into().unwrap(),
                            args: vec![
                                &env,
                                vec![&env, arb.clone()].into_val(&env),
                                admin.clone().into_val(&env),
                            ]
                            .try_into()
                            .unwrap(),
                        },
                    ),
                    sub_invocations: Default::default(),
                },
            },
        ]);
        registry.initialize(&vec![&env, arb.clone()], &admin);

        // Now clear auths and attempt create_commitment without buyer signature.
        env.set_auths(&[]);
        let terms = BytesN::from_array(&env, &[0x55; 32]);
        registry.create_commitment(
            &buyer,
            &seller,
            &terms,
            &5_000,
            &arb,
            &None,
            &None,
            &vec![&env],
            &0,
        );
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #15)")]
    fn malicious_cross_contract_callback_cannot_spoof_escrow_funding() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| l.timestamp = 1_000);

        let admin = Address::generate(&env);
        let arb = Address::generate(&env);
        let buyer = Address::generate(&env);
        let seller = Address::generate(&env);
        let asset = Address::generate(&env);
        let provider = Address::generate(&env);
        let real_escrow = Address::generate(&env);

        let registry_id = env.register(RegistryContract, ());
        let registry = RegistryContractClient::new(&env, &registry_id);
        registry.initialize(&vec![&env, arb.clone()], &admin);

        let bridge_id = env.register(PactBridgeContract, ());
        let bridge = PactBridgeContractClient::new(&env, &bridge_id);
        bridge.initialize(&admin, &registry_id);

        let code_hash = BytesN::from_array(&env, &[0xAB; 32]);
        let terms = BytesN::from_array(&env, &[0x11; 32]);
        bridge.register_provider(&provider, &1, &code_hash, &true);

        let pact_id = registry.create_commitment(
            &buyer,
            &seller,
            &terms,
            &5_000,
            &arb,
            &None,
            &None,
            &vec![&env],
            &0,
        );

        bridge.bind_escrow_v2(
            &pact_id,
            &symbol_short!("testnet"),
            &real_escrow,
            &buyer,
            &seller,
            &asset,
            &100_000_000,
            &terms,
            &pact_bridge::types::ProviderIdentity { provider: provider.clone(), version: 1, code_hash: code_hash.clone() },
        );

        let attacker_id = env.register(MaliciousCallbackContract, ());
        let attacker = MaliciousCallbackContractClient::new(&env, &attacker_id);
        attacker.configure(&bridge_id);

        // Even with auths mocked, binding.escrow_address != attacker_id -> BindingMismatch (#15).
        attacker.spoof_mark_funded(&pact_id);
    }

    #[test]
    #[should_panic(expected = "Error(Contract, #7)")]
    fn adversarial_resolver_cannot_resolve_dispute_via_callback() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| l.timestamp = 1_000);

        let admin = Address::generate(&env);
        let arb = Address::generate(&env);
        let buyer = Address::generate(&env);
        let seller = Address::generate(&env);

        let registry_id = env.register(RegistryContract, ());
        let registry = RegistryContractClient::new(&env, &registry_id);
        registry.initialize(&vec![&env, arb.clone()], &admin);

        let terms = BytesN::from_array(&env, &[0x22; 32]);
        let pact_id = registry.create_commitment(
            &buyer,
            &seller,
            &terms,
            &5_000,
            &arb,
            &None,
            &None,
            &vec![&env],
            &0,
        );
        registry.dispute(&buyer, &pact_id);

        let attacker_id = env.register(MaliciousCallbackContract, ());
        let attacker = MaliciousCallbackContractClient::new(&env, &attacker_id);
        attacker.configure(&registry_id);

        // Attacker contract is not the designated resolver -> Error::NotArbitrator (#7).
        attacker.spoof_resolve_dispute(&pact_id, CommitmentStatus::Fulfilled.into_val(&env));
    }

    #[test]
    fn replay_protection_rejects_reused_account_payload() {
        let env = Env::default();
        let (acct_addr, sig) = register_account(&env, 0x77);
        let client = TestAccountContractClient::new(&env, &acct_addr);
        let _ = client;

        // Directly verify that __check_auth accepts the first payload and rejects replay.
        let payload = Hash::from_array(&env, &[0x33; 32]);
        let sigs = vec![&env, sig];
        let contexts: Vec<Context> = vec![
            &env,
            Context::Contract(ContractContext {
                contract: acct_addr.clone(),
                fn_name: symbol_short!("check"),
                args: vec![&env],
            }),
        ];

        let first = env.as_contract(&acct_addr, || {
            <TestAccountContract as CustomAccountInterface>::__check_auth(
                env.clone(),
                payload.clone(),
                sigs.clone(),
                contexts.clone(),
            )
        });
        assert!(first.is_ok());

        let replay = env.as_contract(&acct_addr, || {
            <TestAccountContract as CustomAccountInterface>::__check_auth(
                env.clone(),
                payload,
                sigs,
                contexts,
            )
        });
        assert_eq!(replay, Err(AccountError::ReplayDetected));
    }
}
