//! Emergency and constrained pause controls for the Pactum registry.
//!
//! Supports three distinct pause controls:
//! 1. **Global emergency halt** (`DataKey::Paused`): halts all state-mutating
//!    entry points with `Error::ProtocolPaused`. Controlled by `admin`.
//! 2. **Intake pause** (`PauseKey::IntakePaused`): halts new risk intake
//!    (`create_commitment`, `create_milestone_commitment`, `batch_create_commitments`)
//!    with `Error::IntakePaused` while leaving existing dispute, resolution,
//!    and money-exit paths operational. Controlled by `admin` or `PauseGuardian`.
//! 3. **Exit pause** (`PauseKey::ExitPaused`): halts money-exit and
//!    settlement-finalization paths (`resolve_dispute`, `finalize_paid_outcome`,
//!    `finalize_unstake`) with `Error::ExitPaused`. Controlled exclusively by `admin`
//!    so an operational pause guardian cannot freeze participant funds.
//!
//! Admin lifecycle operations (`pause`, `unpause`, `pause_intake`, `unpause_intake`,
//! `pause_exit`, `unpause_exit`, `upgrade`) are exempt from pause checks so recovery
//! remains possible while paused.

use crate::commitments::DataKey;
use crate::errors::Error;
use soroban_sdk::{contracttype, panic_with_error, Address, Env};

/// Separate storage keys for constrained intake/exit pause controls so existing
/// `DataKey` encodings remain untouched.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PauseKey {
    /// Instance storage: halts new commitment/risk intake when `true`.
    IntakePaused,
    /// Instance storage: halts money-exit / settlement finalization when `true`.
    ExitPaused,
    /// Instance storage: optional operational address permitted to pause/unpause intake only.
    PauseGuardian,
}

/// Returns `true` if the protocol is globally paused (emergency halt).
pub fn is_paused(env: &Env) -> bool {
    env.storage()
        .instance()
        .get(&DataKey::Paused)
        .unwrap_or(false)
}

/// Returns `true` if new risk intake is paused (either globally or via intake pause).
pub fn is_intake_paused(env: &Env) -> bool {
    is_paused(env)
        || env
            .storage()
            .instance()
            .get(&PauseKey::IntakePaused)
            .unwrap_or(false)
}

/// Returns `true` if money-exit paths are paused (either globally or via exit pause).
pub fn is_exit_paused(env: &Env) -> bool {
    is_paused(env)
        || env
            .storage()
            .instance()
            .get(&PauseKey::ExitPaused)
            .unwrap_or(false)
}

/// Returns the configured intake pause guardian, if any.
pub fn pause_guardian(env: &Env) -> Option<Address> {
    env.storage().instance().get(&PauseKey::PauseGuardian)
}

/// Panics with `Error::ProtocolPaused` if the protocol is globally paused.
pub fn require_not_paused(env: &Env) {
    if is_paused(env) {
        panic_with_error!(env, Error::ProtocolPaused);
    }
}

/// Panics with `Error::ProtocolPaused` or `Error::IntakePaused` if intake is paused.
pub fn require_intake_not_paused(env: &Env) {
    require_not_paused(env);
    if env
        .storage()
        .instance()
        .get(&PauseKey::IntakePaused)
        .unwrap_or(false)
    {
        panic_with_error!(env, Error::IntakePaused);
    }
}

/// Panics with `Error::ProtocolPaused` or `Error::ExitPaused` if money-exit paths are paused.
pub fn require_exit_not_paused(env: &Env) {
    require_not_paused(env);
    if env
        .storage()
        .instance()
        .get(&PauseKey::ExitPaused)
        .unwrap_or(false)
    {
        panic_with_error!(env, Error::ExitPaused);
    }
}

/// Sets the global paused flag and extends the instance TTL.
pub fn set_paused(env: &Env, paused: bool) {
    env.storage().instance().set(&DataKey::Paused, &paused);
    extend_ttl(env);
}

/// Sets the intake-only paused flag and extends the instance TTL.
pub fn set_intake_paused(env: &Env, paused: bool) {
    env.storage()
        .instance()
        .set(&PauseKey::IntakePaused, &paused);
    extend_ttl(env);
}

/// Sets the exit-only paused flag and extends the instance TTL.
pub fn set_exit_paused(env: &Env, paused: bool) {
    env.storage().instance().set(&PauseKey::ExitPaused, &paused);
    extend_ttl(env);
}

/// Sets or clears the intake pause guardian.
pub fn set_pause_guardian(env: &Env, guardian: Option<Address>) {
    match &guardian {
        Some(addr) => env.storage().instance().set(&PauseKey::PauseGuardian, addr),
        None => env.storage().instance().remove(&PauseKey::PauseGuardian),
    }
    extend_ttl(env);
}

/// Requires `caller` to be either the contract admin or the configured pause guardian.
pub fn require_admin_or_pause_guardian(env: &Env, caller: &Address) {
    let admin: Address = env
        .storage()
        .instance()
        .get(&DataKey::Admin)
        .unwrap_or_else(|| panic_with_error!(env, Error::NotInitialized));
    if caller == &admin {
        return;
    }
    if let Some(guardian) = pause_guardian(env) {
        if caller == &guardian {
            return;
        }
    }
    panic_with_error!(env, Error::NotPauseGuardian);
}

fn extend_ttl(env: &Env) {
    env.storage().instance().extend_ttl(
        crate::commitments::TTL_THRESHOLD_LEDGERS,
        crate::commitments::TTL_EXTEND_LEDGERS,
    );
}
