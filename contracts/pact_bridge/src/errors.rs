use soroban_sdk::contracterror;

/// Fail-closed error codes for the non-custodial Pactum escrow binding adapter.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum BridgeError {
    /// Contract has not been initialized yet.
    NotInitialized = 1,
    /// Contract is already initialized.
    AlreadyInitialized = 2,
    /// Caller is not authorized for this operation.
    Unauthorized = 3,
    /// The pact already has a bound escrow.
    DuplicatePactBinding = 4,
    /// The escrow address is already bound to another pact.
    DuplicateEscrowBinding = 5,
    /// The exact binding tuple was already registered.
    DuplicateTermsBinding = 6,
    /// The escrow provider implementation is unknown or revoked.
    UnknownProvider = 7,
    /// The escrow provider implementation is mutable and cannot be trusted.
    MutableImplementation = 8,
    /// The supplied provider version or code hash does not match the registered immutable implementation.
    ProviderVersionMismatch = 9,
    /// Buyer and seller addresses cannot be identical.
    SameParty = 10,
    /// Escrow amount must be strictly positive.
    InvalidAmount = 11,
    /// No binding exists for the given pact ID.
    BindingNotFound = 12,
    /// The binding is in an invalid lifecycle state for the requested transition.
    InvalidBindingState = 13,
    /// The binding does not match the registry commitment's terms or parties.
    CommitmentMismatch = 14,
    /// One or more binding attributes (network, asset, amount, digest, version) do not match.
    BindingMismatch = 15,
    /// A reentrant call was detected.
    ReentrantCall = 16,
}
