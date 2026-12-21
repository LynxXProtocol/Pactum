/**
 * Deterministic local-host escrow provider used by PACT-051 artifact
 * verification. The provider executes the pinned registry and pact_bridge
 * authorization rules plus escrow conservation transitions. Every ABI method
 * and contract error name is resolved from the loaded ABI artifact, so an
 * interface drift fails closed before any scenario runs.
 */
import { createHash } from 'node:crypto';

export const DISPUTE_WINDOW_SECONDS = 7 * 24 * 60 * 60;

export class ProviderError extends Error {
  constructor(kind, contract, name, message, code = null) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    this.contract = contract;
    this.errorName = name;
    this.code = code;
  }
}

export class HarnessConfigError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'HarnessConfigError';
    this.code = code;
  }
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function canonicalJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function assertNoSecretMaterial(value, path = 'root') {
  if (value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (/S[A-Z2-7]{55}/.test(value)) {
      throw new HarnessConfigError(
        'SECRET_MATERIAL_DETECTED',
        `Secret seed-shaped value detected at ${path}.`,
      );
    }
    return;
  }
  if (typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertNoSecretMaterial(entry, `${path}[${index}]`));
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (/^(secret|seed|privateKey|private_key|mnemonic|password|token|apiKey|api_key)$/i.test(key)) {
      throw new HarnessConfigError(
        'SECRET_MATERIAL_DETECTED',
        `Forbidden secret field "${key}" detected at ${path}.`,
      );
    }
    assertNoSecretMaterial(entry, `${path}.${key}`);
  }
}

export function balancesFromState(state) {
  const balances = state.escrow.balances;
  return {
    credited: String(balances.credited),
    released: String(balances.released),
    refunded: String(balances.refunded),
    fees: String(balances.fees),
    remaining: String(balances.remaining),
  };
}

export function evaluateConservation(balances) {
  const credited = BigInt(balances.credited);
  const released = BigInt(balances.released);
  const refunded = BigInt(balances.refunded);
  const fees = BigInt(balances.fees);
  const remaining = BigInt(balances.remaining);
  const nonNegative = [credited, released, refunded, fees, remaining].every((v) => v >= 0n);
  const conserved = credited === released + refunded + fees + remaining;
  return { conserved: nonNegative && conserved, nonNegative, equalsSum: conserved };
}

export function assertConservation(balances) {
  const result = evaluateConservation(balances);
  if (!result.conserved) {
    throw new HarnessConfigError(
      'CONSERVATION_VIOLATION',
      `Escrow conservation failed: ${JSON.stringify(balances)}`,
    );
  }
}

function snapshotState(state) {
  const commitments = {};
  for (const id of Object.keys(state.registry.commitments).sort((a, b) => Number(a) - Number(b))) {
    const commitment = state.registry.commitments[id];
    commitments[id] = {
      status: commitment.status,
      attestedAt: commitment.attestedAt,
    };
  }
  const bindings = {};
  for (const pactId of Object.keys(state.bridge.bindings).sort((a, b) => Number(a) - Number(b))) {
    bindings[pactId] = {
      status: state.bridge.bindings[pactId].status,
      escrowAddress: state.bridge.bindings[pactId].escrowAddress,
    };
  }
  return {
    initialized: {
      registry: state.registry.initialized,
      bridge: state.bridge.initialized,
    },
    commitments,
    bindings,
  };
}

function emptyBalances() {
  return { credited: 0n, released: 0n, refunded: 0n, fees: 0n, remaining: 0n };
}

function freshState() {
  return {
    registry: {
      initialized: false,
      admin: null,
      arbitrators: [],
      nextId: 1,
      commitments: {},
      disputeTokenConfigured: true,
    },
    bridge: {
      initialized: false,
      admin: null,
      registry: null,
      providers: {},
      bindings: {},
      pactByEscrow: {},
    },
    escrow: { balances: emptyBalances() },
  };
}

export class LocalHostProvider {
  constructor({ registryAbi, bridgeAbi, providerArtifact, roles, providerCodeHash }) {
    this.registryAbi = registryAbi;
    this.bridgeAbi = bridgeAbi;
    this.providerArtifact = providerArtifact;
    this.roles = roles;
    this.providerCodeHash = providerCodeHash;
    this.roleByAddress = new Map(Object.entries(roles).map(([role, address]) => [address, role]));
    this.abi = {
      registry: {
        methods: new Set(registryAbi.methods.map((m) => m.name)),
        errors: new Map(registryAbi.errors.map((e) => [e.name, e.code])),
      },
      pact_bridge: {
        methods: new Set(bridgeAbi.methods.map((m) => m.name)),
        errors: new Map(bridgeAbi.errors.map((e) => [e.name, e.code])),
      },
      local_host_provider: {
        methods: new Set(providerArtifact.provider.methods),
        errors: new Set(providerArtifact.provider.errors),
      },
    };
    this.reset();
  }

  reset() {
    this.state = freshState();
    this.now = 0;
  }

  roleFor(address) {
    return this.roleByAddress.get(address) ?? null;
  }

  addressFor(role) {
    const address = this.roles[role];
    if (!address) {
      throw new HarnessConfigError('UNKNOWN_ROLE', `Unknown role "${role}".`);
    }
    return address;
  }

  assertAbiMethod(contract, method) {
    const spec = this.abi[contract];
    if (!spec) {
      throw new HarnessConfigError('UNKNOWN_CONTRACT', `Unknown contract "${contract}".`);
    }
    if (!spec.methods.has(method)) {
      throw new HarnessConfigError(
        'ABI_METHOD_MISSING',
        `Method "${method}" is not present in the pinned ${contract} ABI artifact.`,
      );
    }
  }

  requireAuth(contract, address, signers) {
    const role = this.roleFor(address);
    if (!role || !signers.includes(role)) {
      throw new ProviderError(
        'auth',
        contract,
        'AuthRequired',
        `Missing authorization for ${role ?? 'unmapped address'}.`,
      );
    }
  }

  contractError(contract, name, message) {
    const spec = this.abi[contract];
    const code = contract === 'local_host_provider' ? null : spec.errors.get(name);
    if (contract === 'local_host_provider') {
      if (!spec.errors.has(name)) {
        throw new HarnessConfigError(
          'ABI_ERROR_MISSING',
          `Provider error "${name}" is not present in the pinned provider artifact.`,
        );
      }
    } else if (code === undefined) {
      throw new HarnessConfigError(
        'ABI_ERROR_MISSING',
        `Contract error "${name}" is not present in the pinned ${contract} ABI artifact.`,
      );
    }
    return new ProviderError('contract', contract, name, message, code ?? null);
  }

  call(spec) {
    const { contract, method, actorRole, signers = [], args = {}, now } = spec;
    this.assertAbiMethod(contract, method);
    if (now !== undefined) this.now = now;

    const beforeState = snapshotState(this.state);
    const beforeBalances = balancesFromState(this.state);
    const beforeFull = structuredClone(this.state);
    let error = null;
    let result = null;

    try {
      if (!actorRole || !signers.includes(actorRole)) {
        throw new ProviderError(
          'auth',
          contract,
          'AuthRequired',
          `Actor role "${actorRole ?? 'missing'}" is not among the provided signers.`,
        );
      }
      const handler = this.handlers().find(
        (entry) => entry.contract === contract && entry.method === method,
      );
      if (!handler) {
        throw new HarnessConfigError(
          'ABI_HANDLER_MISSING',
          `No local-host handler for ${contract}.${method}.`,
        );
      }
      result = handler.run({ actorRole, signers, args });
      assertConservation(balancesFromState(this.state));
    } catch (caught) {
      if (!(caught instanceof ProviderError)) throw caught;
      // Rejected transitions must be atomic: restore the pre-call state.
      this.state = beforeFull;
      error = caught;
    }

    const afterState = snapshotState(this.state);
    const afterBalances = balancesFromState(this.state);
    const conservation = evaluateConservation(afterBalances);
    const stateUnchanged = JSON.stringify(beforeState) === JSON.stringify(afterState);
    const balancesUnchanged = JSON.stringify(beforeBalances) === JSON.stringify(afterBalances);

    return {
      contract,
      method,
      actorRole,
      signers: [...signers],
      outcome: error ? 'rejected' : 'accepted',
      error: error
        ? {
            kind: error.kind,
            contract: error.contract,
            code: error.code,
            name: error.errorName,
          }
        : null,
      result,
      stateBefore: beforeState,
      stateAfter: afterState,
      balancesBefore: beforeBalances,
      balancesAfter: afterBalances,
      conservation: conservation.conserved,
      atomic: error ? stateUnchanged && balancesUnchanged : true,
      stateMutated: !stateUnchanged,
      balancesMutated: !balancesUnchanged,
    };
  }

  handlers() {
    const self = this;
    return [
      {
        contract: 'registry',
        method: 'initialize',
        run({ signers, args }) {
          const { admin, arbitrators } = args;
          if (self.state.registry.initialized) {
            throw self.contractError('registry', 'AlreadyInitialized', 'registry is initialized');
          }
          if (!arbitrators || arbitrators.length === 0) {
            throw self.contractError('registry', 'EmptyArbitratorSet', 'empty arbitrator set');
          }
          self.requireAuth('registry', admin, signers);
          for (const arbitrator of arbitrators) {
            self.requireAuth('registry', arbitrator, signers);
          }
          self.state.registry.initialized = true;
          self.state.registry.admin = admin;
          self.state.registry.arbitrators = [...arbitrators];
          return { initialized: true };
        },
      },
      {
        contract: 'registry',
        method: 'create_commitment',
        run({ signers, args }) {
          const {
            issuer,
            counterparty,
            resolverAddress,
            dueAt,
            milestoneCount = 1,
            attestors = [],
            voteThreshold = 0,
            termsDigest = '0'.repeat(64),
          } = args;
          self.requireAuth('registry', issuer, signers);
          if (dueAt < self.now) {
            throw self.contractError('registry', 'DueAtInPast', 'due date is in the past');
          }
          const hasPanel = attestors.length > 0;
          if (hasPanel !== voteThreshold > 0 || voteThreshold > attestors.length) {
            throw self.contractError('registry', 'ThresholdInvalid', 'invalid vote threshold');
          }
          const id = self.state.registry.nextId;
          self.state.registry.nextId += 1;
          self.state.registry.commitments[String(id)] = {
            id,
            issuer,
            counterparty,
            resolverAddress,
            termsDigest,
            dueAt,
            status: 'Pending',
            attestedAt: null,
            attestors: [...attestors],
            voteThreshold,
            milestoneCount,
            milestonesAttested: 0,
          };
          return { id };
        },
      },
      {
        contract: 'registry',
        method: 'attest',
        run({ signers, args }) {
          const { caller, id, outcome } = args;
          self.requireAuth('registry', caller, signers);
          if (outcome === 'Pending' || outcome === 'Disputed' || !outcome) {
            throw self.contractError('registry', 'InvalidOutcome', 'invalid outcome');
          }
          const commitment = self.state.registry.commitments[String(id)];
          if (!commitment) {
            throw self.contractError('registry', 'CommitmentNotFound', 'commitment not found');
          }
          if (caller !== commitment.issuer && caller !== commitment.counterparty) {
            throw self.contractError('registry', 'Unauthorized', 'caller is not a party');
          }
          if (commitment.status !== 'Pending') {
            throw self.contractError('registry', 'AlreadyResolved', 'already resolved');
          }
          commitment.milestonesAttested += 1;
          const finalOutcome = outcome === 'Breached' ? 'Breached' : outcome;
          commitment.status = finalOutcome;
          commitment.attestedAt = self.now;
          return { status: finalOutcome };
        },
      },
      {
        contract: 'registry',
        method: 'dispute',
        run({ signers, args }) {
          const { caller, id } = args;
          if (!self.state.registry.disputeTokenConfigured) {
            throw self.contractError('registry', 'DisputeTokenNotSet', 'dispute token not set');
          }
          self.requireAuth('registry', caller, signers);
          const commitment = self.state.registry.commitments[String(id)];
          if (!commitment) {
            throw self.contractError('registry', 'CommitmentNotFound', 'commitment not found');
          }
          if (caller !== commitment.issuer && caller !== commitment.counterparty) {
            throw self.contractError('registry', 'Unauthorized', 'caller is not a party');
          }
          if (!['Fulfilled', 'Late', 'Breached'].includes(commitment.status)) {
            throw self.contractError('registry', 'InvalidTransition', 'not attested');
          }
          if (
            commitment.attestedAt === null ||
            self.now > commitment.attestedAt + DISPUTE_WINDOW_SECONDS
          ) {
            throw self.contractError(
              'registry',
              'DisputeWindowExpired',
              'dispute window expired',
            );
          }
          commitment.status = 'Disputed';
          commitment.attestedAt = null;
          return { status: 'Disputed' };
        },
      },
      {
        contract: 'registry',
        method: 'resolve_dispute',
        run({ signers, args }) {
          const { caller, id, outcome } = args;
          self.requireAuth('registry', caller, signers);
          if (!['Fulfilled', 'Late', 'Breached'].includes(outcome)) {
            throw self.contractError('registry', 'InvalidOutcome', 'invalid outcome');
          }
          const commitment = self.state.registry.commitments[String(id)];
          if (!commitment) {
            throw self.contractError('registry', 'CommitmentNotFound', 'commitment not found');
          }
          if (commitment.attestors.length > 0) {
            throw self.contractError(
              'registry',
              'UseVotingResolution',
              'panel requires voting resolution',
            );
          }
          if (commitment.status !== 'Disputed') {
            throw self.contractError('registry', 'InvalidTransition', 'not disputed');
          }
          const isDesignatedResolver = caller === commitment.resolverAddress;
          const committeeRouted = self.state.registry.arbitrators.includes(
            commitment.resolverAddress,
          );
          if (!(isDesignatedResolver && !committeeRouted)) {
            const isArbitrator = self.state.registry.arbitrators.includes(caller);
            if (!isArbitrator || !committeeRouted) {
              throw self.contractError(
                'registry',
                'NotArbitrator',
                'caller is not the designated resolver or an eligible arbitrator',
              );
            }
          }
          commitment.status = outcome;
          commitment.attestedAt = null;
          return { status: outcome };
        },
      },
      {
        contract: 'pact_bridge',
        method: 'initialize',
        run({ signers, args }) {
          if (self.state.bridge.initialized) {
            throw self.contractError('pact_bridge', 'AlreadyInitialized', 'already initialized');
          }
          self.requireAuth('pact_bridge', args.admin, signers);
          self.state.bridge.initialized = true;
          self.state.bridge.admin = args.admin;
          self.state.bridge.registry = args.registry;
          return { initialized: true };
        },
      },
      {
        contract: 'pact_bridge',
        method: 'register_provider',
        run({ signers, args }) {
          self.requireAuth('pact_bridge', self.state.bridge.admin, signers);
          const key = `${args.provider}:${args.version}`;
          self.state.bridge.providers[key] = {
            provider: args.provider,
            version: args.version,
            codeHash: args.codeHash,
            immutable: args.immutable === true,
            active: true,
          };
          return { registered: true };
        },
      },
      {
        contract: 'pact_bridge',
        method: 'bind_escrow_v2',
        run({ signers, args }) {
          if (!self.state.bridge.initialized) {
            throw self.contractError('pact_bridge', 'NotInitialized', 'not initialized');
          }
          const { buyer, seller, escrowAddress, asset, amount, termsDigest, identity, pactId } =
            args;
          if (buyer === seller) {
            throw self.contractError('pact_bridge', 'SameParty', 'buyer equals seller');
          }
          if (BigInt(amount) <= 0n) {
            throw self.contractError('pact_bridge', 'InvalidAmount', 'non-positive amount');
          }
          self.requireAuth('pact_bridge', buyer, signers);
          self.requireAuth('pact_bridge', seller, signers);
          const spec = self.state.bridge.providers[`${identity.provider}:${identity.version}`];
          if (!spec || !spec.active) {
            throw self.contractError('pact_bridge', 'UnknownProvider', 'unknown provider');
          }
          if (!spec.immutable) {
            throw self.contractError(
              'pact_bridge',
              'MutableImplementation',
              'provider is mutable',
            );
          }
          if (spec.codeHash !== identity.codeHash || spec.version !== identity.version) {
            throw self.contractError(
              'pact_bridge',
              'ProviderVersionMismatch',
              'provider identity mismatch',
            );
          }
          if (self.state.bridge.bindings[String(pactId)]) {
            throw self.contractError(
              'pact_bridge',
              'DuplicatePactBinding',
              'pact already bound',
            );
          }
          if (self.state.bridge.pactByEscrow[escrowAddress]) {
            throw self.contractError(
              'pact_bridge',
              'DuplicateEscrowBinding',
              'escrow already bound',
            );
          }
          const commitment = self.state.registry.commitments[String(pactId)];
          if (
            commitment &&
            (commitment.issuer !== buyer ||
              commitment.counterparty !== seller ||
              commitment.termsDigest !== termsDigest)
          ) {
            throw self.contractError('pact_bridge', 'CommitmentMismatch', 'commitment mismatch');
          }
          self.state.bridge.bindings[String(pactId)] = {
            pactId,
            buyer,
            seller,
            escrowAddress,
            asset,
            amount: String(amount),
            termsDigest,
            provider: identity.provider,
            providerVersion: identity.version,
            providerCodeHash: identity.codeHash,
            status: 'Bound',
          };
          self.state.bridge.pactByEscrow[escrowAddress] = pactId;
          return { status: 'Bound' };
        },
      },
      {
        contract: 'pact_bridge',
        method: 'mark_funded',
        run({ signers, args }) {
          const { pactId, escrowAddress } = args;
          self.requireAuth('pact_bridge', escrowAddress, signers);
          const binding = self.state.bridge.bindings[String(pactId)];
          if (!binding) {
            throw self.contractError('pact_bridge', 'BindingNotFound', 'binding not found');
          }
          if (binding.escrowAddress !== escrowAddress) {
            throw self.contractError('pact_bridge', 'BindingMismatch', 'escrow mismatch');
          }
          if (binding.status === 'Funded') {
            return { status: 'Funded', duplicate: true };
          }
          if (binding.status !== 'Bound') {
            throw self.contractError(
              'pact_bridge',
              'InvalidBindingState',
              'binding is not bound',
            );
          }
          binding.status = 'Funded';
          const amount = BigInt(binding.amount);
          self.state.escrow.balances = {
            credited: amount,
            released: 0n,
            refunded: 0n,
            fees: 0n,
            remaining: amount,
          };
          return { status: 'Funded', duplicate: false };
        },
      },
      {
        contract: 'pact_bridge',
        method: 'finalize_binding',
        run({ signers, args }) {
          const { pactId, escrowAddress } = args;
          self.requireAuth('pact_bridge', escrowAddress, signers);
          const binding = self.state.bridge.bindings[String(pactId)];
          if (!binding) {
            throw self.contractError('pact_bridge', 'BindingNotFound', 'binding not found');
          }
          if (binding.escrowAddress !== escrowAddress) {
            throw self.contractError('pact_bridge', 'BindingMismatch', 'escrow mismatch');
          }
          if (binding.status === 'Finalized') {
            return { status: 'Finalized', duplicate: true };
          }
          if (binding.status !== 'Funded') {
            throw self.contractError(
              'pact_bridge',
              'InvalidBindingState',
              'binding is not funded',
            );
          }
          binding.status = 'Finalized';
          return { status: 'Finalized', duplicate: false };
        },
      },
      {
        contract: 'pact_bridge',
        method: 'cancel_binding',
        run({ signers, args }) {
          const binding = self.state.bridge.bindings[String(args.pactId)];
          if (!binding) {
            throw self.contractError('pact_bridge', 'BindingNotFound', 'binding not found');
          }
          self.requireAuth('pact_bridge', binding.buyer, signers);
          self.requireAuth('pact_bridge', binding.seller, signers);
          if (binding.status === 'Cancelled') {
            return { status: 'Cancelled', duplicate: true };
          }
          if (binding.status !== 'Bound') {
            throw self.contractError(
              'pact_bridge',
              'InvalidBindingState',
              'binding is not bound',
            );
          }
          binding.status = 'Cancelled';
          return { status: 'Cancelled', duplicate: false };
        },
      },
      {
        contract: 'local_host_provider',
        method: 'release',
        run({ signers }) {
          self.requireAuth('local_host_provider', self.addressFor('buyer'), signers);
          const balances = self.state.escrow.balances;
          if (balances.remaining <= 0n) {
            throw self.contractError(
              'local_host_provider',
              'EscrowNotFunded',
              'escrow has no remaining balance',
            );
          }
          const amount = balances.remaining;
          balances.released += amount;
          balances.remaining = 0n;
          return { released: String(amount), payee: 'seller' };
        },
      },
      {
        contract: 'local_host_provider',
        method: 'refund',
        run({ signers }) {
          self.requireAuth('local_host_provider', self.addressFor('buyer'), signers);
          self.requireAuth('local_host_provider', self.addressFor('seller'), signers);
          const balances = self.state.escrow.balances;
          if (balances.remaining <= 0n) {
            throw self.contractError(
              'local_host_provider',
              'EscrowNotFunded',
              'escrow has no remaining balance',
            );
          }
          const amount = balances.remaining;
          balances.refunded += amount;
          balances.remaining = 0n;
          return { refunded: String(amount), destination: 'buyer', fee: '0' };
        },
      },
      {
        contract: 'local_host_provider',
        method: 'split',
        run({ signers, args }) {
          self.requireAuth('local_host_provider', self.addressFor('resolver'), signers);
          const balances = self.state.escrow.balances;
          if (balances.remaining <= 0n) {
            throw self.contractError(
              'local_host_provider',
              'EscrowNotFunded',
              'escrow has no remaining balance',
            );
          }
          const sellerAmount = BigInt(args.sellerAmount);
          const buyerAmount = BigInt(args.buyerAmount);
          const feeAmount = BigInt(args.feeAmount);
          if (
            sellerAmount < 0n ||
            buyerAmount < 0n ||
            feeAmount < 0n ||
            sellerAmount + buyerAmount + feeAmount !== balances.remaining
          ) {
            throw self.contractError(
              'local_host_provider',
              'InvalidSplit',
              'split must be non-negative and conserve the escrow remainder',
            );
          }
          balances.released += sellerAmount;
          balances.refunded += buyerAmount;
          balances.fees += feeAmount;
          balances.remaining = 0n;
          return {
            sellerAmount: String(sellerAmount),
            buyerAmount: String(buyerAmount),
            feeAmount: String(feeAmount),
          };
        },
      },
    ];
  }
}
