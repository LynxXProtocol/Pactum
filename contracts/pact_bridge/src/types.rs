use soroban_sdk::{contracttype, Address, BytesN, Symbol};

/// Lifecycle state of a non-custodial escrow binding.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BindingStatus {
    Bound = 0,
    Funded = 1,
    Finalized = 2,
    Cancelled = 3,
}

/// Approved immutable escrow provider implementation record.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProviderSpec {
    pub provider: Address,
    pub version: u32,
    pub code_hash: BytesN<32>,
    pub immutable: bool,
    pub active: bool,
}

/// Provider identity explicitly authorized by both parties in a V2 binding.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProviderIdentity {
    pub provider: Address,
    pub version: u32,
    pub code_hash: BytesN<32>,
}

/// Canonical binding between an accepted Pactum commitment and a unique escrow.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EscrowBinding {
    pub pact_id: u64,
    pub network: Symbol,
    pub escrow_address: Address,
    pub buyer: Address,
    pub seller: Address,
    pub asset: Address,
    pub amount: i128,
    pub terms_digest: BytesN<32>,
    pub provider: Address,
    pub provider_version: u32,
    pub provider_code_hash: BytesN<32>,
    pub status: BindingStatus,
    pub bound_at: u64,
}

/// Storage keys for `PactBridgeContract`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    Registry,
    ReentrancyLock,
    Provider(Address, u32),
    BindingByPact(u64),
    PactByEscrow(Address),
    TermsBinding(BytesN<32>),
}
