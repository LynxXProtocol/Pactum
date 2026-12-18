/**
 * Version identifiers for the PACT-009 API and event compatibility contracts.
 *
 * One contract version (`pact-009.v1`) covers the pact DTOs, the cursor
 * response, the event envelope and the error envelope. `api_version` is the
 * URL/major route generation (`v1`); `contract_version` is the stricter
 * schema generation that consumers pin when they decode payloads.
 *
 * Compatibility rules:
 * - Additive optional fields may be added inside the same contract version.
 * - Removing, renaming or retyping a field, changing a lifecycle meaning, or
 *   changing string-valued IDs/amounts to numbers is a breaking change and
 *   requires a new contract version.
 * - A consumer that sees an unknown `contract_version` must fail closed with
 *   `UNSUPPORTED_CONTRACT_VERSION`, never silently parse the payload.
 */

export const PACT_API_VERSION = 'v1' as const;
export const PACT_CONTRACT_VERSION = 'pact-009.v1' as const;

export const PACT_DTO_SCHEMA_VERSION = PACT_CONTRACT_VERSION;
export const PACT_EVENT_ENVELOPE_VERSION = PACT_CONTRACT_VERSION;
export const PACT_ERROR_ENVELOPE_VERSION = PACT_CONTRACT_VERSION;
export const PACT_CURSOR_VERSION = 1 as const;

export const SUPPORTED_CONTRACT_VERSIONS = [PACT_CONTRACT_VERSION] as const;

export type PactApiVersion = typeof PACT_API_VERSION;
export type PactContractVersion = typeof PACT_CONTRACT_VERSION;

export interface PactCompatibilityPolicy {
  readonly contractVersion: PactContractVersion;
  readonly apiVersion: PactApiVersion;
  readonly additiveChanges: 'same-contract-version';
  readonly breakingChanges: 'new-contract-version';
  readonly unknownVersions: 'fail-closed';
}

export const PACT_COMPATIBILITY_POLICY: PactCompatibilityPolicy = Object.freeze({
  contractVersion: PACT_CONTRACT_VERSION,
  apiVersion: PACT_API_VERSION,
  additiveChanges: 'same-contract-version',
  breakingChanges: 'new-contract-version',
  unknownVersions: 'fail-closed',
});

/** Returns true only for contract versions this build explicitly understands. */
export function isSupportedContractVersion(value: unknown): value is PactContractVersion {
  return (
    typeof value === 'string' &&
    (SUPPORTED_CONTRACT_VERSIONS as readonly string[]).includes(value)
  );
}
