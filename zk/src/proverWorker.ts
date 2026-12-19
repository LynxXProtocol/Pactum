/**
 * Worker side of the local prover: message handling and default browser deps.
 *
 * A dedicated worker module only needs:
 *
 *     import { createProverWorkerHandler, browserProverDeps } from '@pactum/zk-reputation';
 *     const handle = createProverWorkerHandler(browserProverDeps());
 *     self.onmessage = (event) => handle(event.data, (message) => self.postMessage(message));
 *
 * Cancellation is cooperative between stages (an `AbortSignal` per job). Groth16
 * proving itself cannot be interrupted, so the page also terminates the worker on
 * cancel — see `LocalProofClient`.
 */

import * as snarkjs from 'snarkjs';

import {
  LocalProofError,
  isLocalProofError,
  runLocalProof,
  type LocalProofErrorCode,
  type LocalProofJob,
  type LocalProofResult,
  type LocalProofStage,
  type LocalProverDeps,
} from './localProver.ts';
import { buildPoseidonHash } from './tree.ts';

export type ProverRequestMessage =
  { type: 'prove'; id: string; job: LocalProofJob } | { type: 'cancel'; id: string };

export type ProverResponseMessage =
  | { type: 'progress'; id: string; stage: LocalProofStage }
  | { type: 'result'; id: string; result: LocalProofResult }
  | { type: 'error'; id: string; code: LocalProofErrorCode; message: string };

/** Converts any failure into a wire error without leaking an arbitrary message. */
export function toWireError(error: unknown): { code: LocalProofErrorCode; message: string } {
  if (isLocalProofError(error)) return { code: error.code, message: error.message };
  return { code: 'PROVER_FAILED', message: 'Local prover failed unexpectedly' };
}

export function createProverWorkerHandler(deps: LocalProverDeps) {
  const running = new Map<string, AbortController>();

  return function handle(
    message: ProverRequestMessage,
    post: (response: ProverResponseMessage) => void,
  ): Promise<void> {
    if (message?.type === 'cancel') {
      running.get(message.id)?.abort();
      return Promise.resolve();
    }
    if (message?.type !== 'prove') return Promise.resolve();

    const { id, job } = message;
    const controller = new AbortController();
    running.set(id, controller);

    return runLocalProof(job, deps, {
      signal: controller.signal,
      onStage: (stage) => post({ type: 'progress', id, stage }),
    })
      .then((result) => post({ type: 'result', id, result }))
      .catch((error: unknown) => post({ type: 'error', id, ...toWireError(error) }))
      .finally(() => running.delete(id));
  };
}

/** Lower-case hex SHA-256 via SubtleCrypto (available in workers and Node). */
export async function subtleSha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new LocalProofError('UNSUPPORTED_DEVICE', 'SubtleCrypto is unavailable');
  }
  const digest = await subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Production deps: global fetch, SubtleCrypto, circomlibjs Poseidon, snarkjs Groth16. */
export function browserProverDeps(): LocalProverDeps {
  return {
    fetch: (url, init) => globalThis.fetch(url, init),
    sha256Hex: subtleSha256Hex,
    buildHash: buildPoseidonHash,
    prove: async (input, wasm, zkey) => {
      const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, wasm, zkey);
      return { proof, publicSignals };
    },
  };
}
