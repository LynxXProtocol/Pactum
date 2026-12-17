#![cfg(test)]

use super::*;
use registry::commitments::CommitmentStatus;
use registry::reputation::PaidOutcomeKind;
use registry::{RegistryContract, RegistryContractClient};
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::{vec, Address, BytesN, Env};

struct Fixture {
    env: Env,
    registry: RegistryContractClient<'static>,
    bridge: PactBridgeContractClient<'static>,
    admin: Address,
    guardian: Address,
    timelock: Address,
    buyer: Address,
    seller: Address,
    escrow: Address,
    arbitrator: Address,
}

fn setup() -> Fixture {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = 1_700_000_000);

    let registry_id = env.register(RegistryContract, ());
    let registry = RegistryContractClient::new(&env, &registry_id);

    let bridge_id = env.register(PactBridgeContract, ());
    let bridge = PactBridgeContractClient::new(&env, &bridge_id);

    let admin = Address::generate(&env);
    let guardian = Address::generate(&env);
    let timelock = Address::generate(&env);
    let buyer = Address::generate(&env);
    let seller = Address::generate(&env);
    let escrow = Address::generate(&env);
    let arbitrator = Address::generate(&env);

    registry.initialize(&vec![&env, arbitrator.clone()], &admin);
    registry.init_upgrade_admin(&admin, &timelock);
    registry.set_pact_bridge(&admin, &bridge_id);
    registry.set_pause_guardian(&admin, &Some(guardian.clone()));

    bridge.initialize(&admin, &registry_id, &timelock);
    bridge.set_pause_guardian(&admin, &Some(guardian.clone()));

    Fixture {
        env,
        registry,
        bridge,
        admin,
        guardian,
        timelock,
        buyer,
        seller,
        escrow,
        arbitrator,
    }
}

fn create_test_commitment(f: &Fixture) -> u64 {
    let terms = BytesN::from_array(&f.env, &[1u8; 32]);
    f.registry.create_commitment(
        &f.seller,
        &f.buyer,
        &terms,
        &(f.env.ledger().timestamp() + 86_400),
        &f.arbitrator,
        &None,
        &None,
        &vec![&f.env],
        &0,
    )
}

#[test]
fn test_intake_pause_allows_exits_and_settlement() {
    let f = setup();
    let cid = create_test_commitment(&f);
    let pact_hash = BytesN::from_array(&f.env, &[2u8; 32]);
    let settle_digest = BytesN::from_array(&f.env, &[3u8; 32]);

    f.bridge.bind_pact_escrow(
        &f.buyer,
        &cid,
        &pact_hash,
        &f.escrow,
        &f.buyer,
        &f.seller,
        &1_000_000,
    );

    // Pause guardian can pause intake without blocking exits/settlements.
    f.bridge.pause_intake(&f.guardian);
    assert!(f.bridge.is_intake_paused());
    assert!(!f.bridge.is_exit_paused());

    // New intake fails while paused.
    let res = f.bridge.try_bind_pact_escrow(
        &f.buyer,
        &(cid + 1),
        &pact_hash,
        &f.escrow,
        &f.buyer,
        &f.seller,
        &500_000,
    );
    assert!(res.is_err());

    // Settlement finalization (exit path) still succeeds while intake is paused.
    f.bridge.finalize_settlement(
        &f.escrow,
        &cid,
        &settle_digest,
        &1_000_000,
        &0,
        &PaidOutcomeKind::Paid,
        &1_700_001_000,
    );

    let rep = f.registry.get_paid_reputation(&f.seller);
    assert_eq!(rep.paid_count, 1);
    assert_eq!(rep.total_paid_volume, 1_000_000);
}

#[test]
fn test_seller_self_attestation_rejected_for_paid_history() {
    let f = setup();
    let cid = create_test_commitment(&f);
    let pact_hash = BytesN::from_array(&f.env, &[4u8; 32]);
    let settle_digest = BytesN::from_array(&f.env, &[5u8; 32]);

    f.bridge.bind_pact_escrow(
        &f.buyer,
        &cid,
        &pact_hash,
        &f.escrow,
        &f.buyer,
        &f.seller,
        &1_000_000,
    );

    // Seller manual attestation on registry does not create paid-history record.
    f.registry
        .attest(&f.seller, &cid, &CommitmentStatus::Fulfilled);
    assert!(f.registry.get_paid_outcome(&cid).is_none());
    assert_eq!(f.registry.get_paid_reputation(&f.seller).paid_count, 0);

    // Seller attempting to finalize settlement via bridge is rejected.
    let err = f.bridge.try_finalize_settlement(
        &f.seller,
        &cid,
        &settle_digest,
        &1_000_000,
        &0,
        &PaidOutcomeKind::Paid,
        &1_700_001_000,
    );
    assert!(err.is_err());

    // Direct call to registry.finalize_paid_outcome by seller is also rejected.
    let direct_err = f.registry.try_finalize_paid_outcome(
        &f.seller,
        &cid,
        &pact_hash,
        &settle_digest,
        &f.escrow,
        &f.buyer,
        &f.seller,
        &1_000_000,
        &0,
        &PaidOutcomeKind::Paid,
        &1_700_001_000,
    );
    assert!(direct_err.is_err());
}

#[test]
fn test_idempotent_replay_and_conflict_rejection() {
    let f = setup();
    let cid = create_test_commitment(&f);
    let pact_hash = BytesN::from_array(&f.env, &[6u8; 32]);
    let settle_digest = BytesN::from_array(&f.env, &[7u8; 32]);

    f.bridge.bind_pact_escrow(
        &f.buyer,
        &cid,
        &pact_hash,
        &f.escrow,
        &f.buyer,
        &f.seller,
        &1_000_000,
    );

    f.bridge.finalize_settlement(
        &f.buyer,
        &cid,
        &settle_digest,
        &600_000,
        &400_000,
        &PaidOutcomeKind::SplitResolved,
        &1_700_001_000,
    );

    // Exact replay is idempotent (no double-count).
    f.bridge.finalize_settlement(
        &f.buyer,
        &cid,
        &settle_digest,
        &600_000,
        &400_000,
        &PaidOutcomeKind::SplitResolved,
        &1_700_001_000,
    );

    let rep = f.registry.get_paid_reputation(&f.seller);
    assert_eq!(rep.split_resolved_count, 1);
    assert_eq!(rep.total_paid_volume, 600_000);
    assert_eq!(rep.total_refunded_volume, 400_000);

    // Conflicting replay is rejected.
    let conflict = f.bridge.try_finalize_settlement(
        &f.buyer,
        &cid,
        &BytesN::from_array(&f.env, &[8u8; 32]),
        &1_000_000,
        &0,
        &PaidOutcomeKind::Paid,
        &1_700_001_000,
    );
    assert!(conflict.is_err());
}
