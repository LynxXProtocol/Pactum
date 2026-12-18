use soroban_sdk::{symbol_short, Address, BytesN, Env, Symbol};

pub fn provider_registered(env: &Env, provider: &Address, version: u32, code_hash: &BytesN<32>) {
    env.events().publish(
        (symbol_short!("prov_reg"), provider.clone(), version),
        code_hash.clone(),
    );
}

pub fn provider_revoked(env: &Env, provider: &Address, version: u32) {
    env.events()
        .publish((symbol_short!("prov_rev"), provider.clone()), version);
}

pub fn escrow_bound(
    env: &Env,
    pact_id: u64,
    network: &Symbol,
    escrow_address: &Address,
    buyer: &Address,
    seller: &Address,
    asset: &Address,
    amount: i128,
    terms_digest: &BytesN<32>,
    provider_version: u32,
) {
    env.events().publish(
        (
            symbol_short!("bound"),
            pact_id,
            escrow_address.clone(),
            network.clone(),
        ),
        (
            buyer.clone(),
            seller.clone(),
            asset.clone(),
            amount,
            terms_digest.clone(),
            provider_version,
        ),
    );
}

pub fn escrow_funded(env: &Env, pact_id: u64, escrow_address: &Address) {
    env.events()
        .publish((symbol_short!("funded"), pact_id), escrow_address.clone());
}

pub fn escrow_finalized(env: &Env, pact_id: u64, escrow_address: &Address) {
    env.events().publish(
        (symbol_short!("finalized"), pact_id),
        escrow_address.clone(),
    );
}

pub fn escrow_cancelled(env: &Env, pact_id: u64, escrow_address: &Address) {
    env.events().publish(
        (symbol_short!("cancelled"), pact_id),
        escrow_address.clone(),
    );
}
