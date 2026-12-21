/**
 * Browser-local reputation prover (PACT-148).
 *
 * Runs Groth16 proving off the UI thread. The connected address and the Merkle path
 * derived from it exist only inside this worker; its only network access is the
 * download-only allowlist enforced by `runLocalProof` (artifact manifest, public
 * snapshot, and the integrity-pinned artifacts the manifest names).
 */
import {
  browserProverDeps,
  createProverWorkerHandler,
  type ProverRequestMessage,
} from '@pactum/zk-reputation';

const handle = createProverWorkerHandler(browserProverDeps());

self.onmessage = (event: MessageEvent<ProverRequestMessage>) => {
  void handle(event.data, (message) => self.postMessage(message));
};
