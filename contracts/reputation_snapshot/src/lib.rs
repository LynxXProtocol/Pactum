#![no_std]

//! Authenticated Versioned Reputation Snapshot Anchor Contract (Issue #517).
//!
//! Binds every reputation Merkle root on-chain to:
//! - `network_id` (32-byte network hash)
//! - `registry_id` (32-byte registry contract identifier)
//! - `schema_version` (u32)
//! - `epoch` (u64, strictly monotonic)
//! - `eligibility_def_hash` (32-byte digest of the eligibility definition)
//! - `merkle_root` (32-byte reputation tree root)
//! - `evidence_hash` (32-byte digest of reproducible snapshot evidence)
//!
//! Enforces:
//! - Root-authority authorization (`require_auth`)
//! - Strictly monotonic version & epoch progression (no rollback)
//! - Idempotent replay for identical `(version, payload)` and conflict rejection otherwise
//! - Explicit freshness policy (`max_snapshot_age_ledgers`) and emergency revocation
//! - O(1) persistent storage reads/writes per call

use soroban_sdk::{contract, contracterror, contractimpl, contracttype, symbol_short, Address, BytesN, Env};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum SnapshotError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidConfig = 3,
    StaleVersion = 4,
    StaleEpoch = 5,
    VersionConflict = 6,
    SnapshotNotFound = 7,
    AlreadyRevoked = 8,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FreshnessStatus {
    Fresh,
    Stale,
    Revoked,
    Unknown,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnchorConfig {
    pub root_authority: Address,
    pub network_id: BytesN<32>,
    pub registry_id: BytesN<32>,
    pub max_snapshot_age_ledgers: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnchoredSnapshot {
    pub version: u64,
    pub network_id: BytesN<32>,
    pub registry_id: BytesN<32>,
    pub schema_version: u32,
    pub epoch: u64,
    pub eligibility_def_hash: BytesN<32>,
    pub merkle_root: BytesN<32>,
    pub evidence_hash: BytesN<32>,
    pub published_ledger: u32,
    pub expires_at_ledger: u32,
    pub revoked: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
enum DataKey {
    Config,
    LatestVersion,
    Snapshot(u64),
}

#[contract]
pub struct ReputationSnapshotContract;

#[contractimpl]
impl ReputationSnapshotContract {
    /// Initializes the snapshot anchor with immutable network/registry bindings,
    /// root authority (DAO timelock or multisig), and freshness window.
    pub fn init(
        env: Env,
        root_authority: Address,
        network_id: BytesN<32>,
        registry_id: BytesN<32>,
        max_snapshot_age_ledgers: u32,
    ) -> Result<(), SnapshotError> {
        if env.storage().instance().has(&DataKey::Config) {
            return Err(SnapshotError::AlreadyInitialized);
        }
        if max_snapshot_age_ledgers == 0 {
            return Err(SnapshotError::InvalidConfig);
        }
        root_authority.require_auth();

        let cfg = AnchorConfig {
            root_authority,
            network_id,
            registry_id,
            max_snapshot_age_ledgers,
        };
        env.storage().instance().set(&DataKey::Config, &cfg);
        env.storage().instance().set(&DataKey::LatestVersion, &0u64);
        Ok(())
    }

    /// Publishes an authenticated versioned snapshot.
    ///
    /// - Requires `root_authority` auth.
    /// - Idempotent if `(version, schema_version, epoch, eligibility_def_hash, merkle_root, evidence_hash)`
    ///   matches the already-anchored record for `version`.
    /// - Rejects conflicting payloads for an existing version (`VersionConflict`).
    /// - Rejects non-monotonic `version` (`StaleVersion`) or `epoch` (`StaleEpoch`).
    #[allow(clippy::too_many_arguments)]
    pub fn publish_snapshot(
        env: Env,
        version: u64,
        schema_version: u32,
        epoch: u64,
        eligibility_def_hash: BytesN<32>,
        merkle_root: BytesN<32>,
        evidence_hash: BytesN<32>,
    ) -> Result<AnchoredSnapshot, SnapshotError> {
        let cfg = Self::require_config(&env)?;
        cfg.root_authority.require_auth();

        if version == 0 || schema_version == 0 {
            return Err(SnapshotError::InvalidConfig);
        }

        // Idempotent replay / conflict check in O(1)
        if let Some(existing) = env
            .storage()
            .persistent()
            .get::<DataKey, AnchoredSnapshot>(&DataKey::Snapshot(version))
        {
            if existing.schema_version == schema_version
                && existing.epoch == epoch
                && existing.eligibility_def_hash == eligibility_def_hash
                && existing.merkle_root == merkle_root
                && existing.evidence_hash == evidence_hash
            {
                return Ok(existing);
            }
            return Err(SnapshotError::VersionConflict);
        }

        let latest_version: u64 = env
            .storage()
            .instance()
            .get(&DataKey::LatestVersion)
            .unwrap_or(0);

        if version <= latest_version {
            return Err(SnapshotError::StaleVersion);
        }

        if latest_version > 0 {
            if let Some(prev) = env
                .storage()
                .persistent()
                .get::<DataKey, AnchoredSnapshot>(&DataKey::Snapshot(latest_version))
            {
                if epoch <= prev.epoch {
                    return Err(SnapshotError::StaleEpoch);
                }
            }
        }

        let published_ledger = env.ledger().sequence();
        let expires_at_ledger = published_ledger.saturating_add(cfg.max_snapshot_age_ledgers);

        let snapshot = AnchoredSnapshot {
            version,
            network_id: cfg.network_id,
            registry_id: cfg.registry_id,
            schema_version,
            epoch,
            eligibility_def_hash,
            merkle_root,
            evidence_hash,
            published_ledger,
            expires_at_ledger,
            revoked: false,
        };

        env.storage()
            .persistent()
            .set(&DataKey::Snapshot(version), &snapshot);
        env.storage()
            .instance()
            .set(&DataKey::LatestVersion, &version);

        env.events().publish(
            (symbol_short!("snap_pub"), version),
            (epoch, snapshot.merkle_root.clone(), snapshot.evidence_hash.clone()),
        );

        Ok(snapshot)
    }

    /// Emergency revocation of a compromised or invalid snapshot.
    pub fn revoke_snapshot(env: Env, version: u64) -> Result<(), SnapshotError> {
        let cfg = Self::require_config(&env)?;
        cfg.root_authority.require_auth();

        let mut snapshot = env
            .storage()
            .persistent()
            .get::<DataKey, AnchoredSnapshot>(&DataKey::Snapshot(version))
            .ok_or(SnapshotError::SnapshotNotFound)?;

        if snapshot.revoked {
            return Err(SnapshotError::AlreadyRevoked);
        }

        snapshot.revoked = true;
        env.storage()
            .persistent()
            .set(&DataKey::Snapshot(version), &snapshot);

        env.events()
            .publish((symbol_short!("snap_rev"), version), env.ledger().sequence());
        Ok(())
    }

    /// Rotates the root authority (e.g. timelock governance upgrade).
    pub fn rotate_authority(env: Env, new_authority: Address) -> Result<(), SnapshotError> {
        let mut cfg = Self::require_config(&env)?;
        cfg.root_authority.require_auth();
        cfg.root_authority = new_authority.clone();
        env.storage().instance().set(&DataKey::Config, &cfg);
        env.events()
            .publish((symbol_short!("auth_rot"),), new_authority);
        Ok(())
    }

    pub fn get_config(env: Env) -> Result<AnchorConfig, SnapshotError> {
        Self::require_config(&env)
    }

    pub fn get_snapshot(env: Env, version: u64) -> Option<AnchoredSnapshot> {
        env.storage().persistent().get(&DataKey::Snapshot(version))
    }

    pub fn get_latest_snapshot(env: Env) -> Option<AnchoredSnapshot> {
        let latest: u64 = env
            .storage()
            .instance()
            .get(&DataKey::LatestVersion)
            .unwrap_or(0);
        if latest == 0 {
            return None;
        }
        Self::get_snapshot(env, latest)
    }

    /// Evaluates whether a snapshot version is fresh, stale, revoked, or unknown.
    pub fn verify_snapshot_freshness(env: Env, version: u64) -> FreshnessStatus {
        match Self::get_snapshot(env.clone(), version) {
            None => FreshnessStatus::Unknown,
            Some(snap) => {
                if snap.revoked {
                    return FreshnessStatus::Revoked;
                }
                if env.ledger().sequence() > snap.expires_at_ledger {
                    return FreshnessStatus::Stale;
                }
                FreshnessStatus::Fresh
            }
        }
    }

    fn require_config(env: &Env) -> Result<AnchorConfig, SnapshotError> {
        env.storage()
            .instance()
            .get(&DataKey::Config)
            .ok_or(SnapshotError::NotInitialized)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::testutils::{Address as _, Ledger};

    fn b32(env: &Env, byte: u8) -> BytesN<32> {
        BytesN::from_array(env, &[byte; 32])
    }

    #[test]
    fn test_publish_monotonic_idempotent_freshness_and_revocation() {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| l.sequence_number = 100);

        let contract_id = env.register(ReputationSnapshotContract, ());
        let client = ReputationSnapshotContractClient::new(&env, &contract_id);
        let authority = Address::generate(&env);

        client.init(&authority, &b32(&env, 1), &b32(&env, 2), &50);

        // Publish v1
        let s1 = client.publish_snapshot(&1, &1, &10, &b32(&env, 3), &b32(&env, 4), &b32(&env, 5));
        assert_eq!(s1.version, 1);
        assert_eq!(s1.expires_at_ledger, 150);
        assert_eq!(client.verify_snapshot_freshness(&1), FreshnessStatus::Fresh);

        // Idempotent replay of v1 succeeds
        let s1_replay =
            client.publish_snapshot(&1, &1, &10, &b32(&env, 3), &b32(&env, 4), &b32(&env, 5));
        assert_eq!(s1_replay, s1);

        // Conflicting v1 payload rejected
        let conflict = client.try_publish_snapshot(
            &1,
            &1,
            &10,
            &b32(&env, 3),
            &b32(&env, 9),
            &b32(&env, 5),
        );
        assert_eq!(conflict, Err(Ok(SnapshotError::VersionConflict)));

        // Advance past expiry -> Stale
        env.ledger().with_mut(|l| l.sequence_number = 151);
        assert_eq!(client.verify_snapshot_freshness(&1), FreshnessStatus::Stale);

        // Revoke v1 -> Revoked
        client.revoke_snapshot(&1);
        assert_eq!(client.verify_snapshot_freshness(&1), FreshnessStatus::Revoked);
    }
}
