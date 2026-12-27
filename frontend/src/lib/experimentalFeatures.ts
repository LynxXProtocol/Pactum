import { publicEnv } from './publicEnv';
/**
 * Explicit opt-in switches for experimental subsystems (Issue #401).
 *
 * The payment shell (wallet connect, commitments, attest/dispute/resolve)
 * must start without the mesh, optimistic-rollup, or CRDT-bridge workers and
 * dependencies. Those subsystems are therefore:
 *
 * - disabled by default in every build, including production — there is no
 *   implicit "on in dev" behaviour to surprise a deployment;
 * - enabled only by setting the feature's env var to the exact string
 *   `true` at build time (the same convention as `NEXT_PUBLIC_E2E_DIAGNOSTICS`);
 * - loaded lazily by their entrypoints only when enabled, so a disabled
 *   feature contributes no module, worker, service worker, or interval to
 *   startup. See `App.tsx` and `experimentalFeatures.test.ts`, which pins
 *   the payment shell's static import graph.
 *
 * Any other value (`1`, `yes`, `TRUE`, empty, unset) keeps the feature off,
 * so a typo fails closed instead of silently starting experimental code in
 * front of a payment flow.
 */
export type ExperimentalFeature = 'mesh' | 'rollup' | 'crdtBridge';

export interface ExperimentalFeatures {
  /** BFT service-worker / WebRTC gossip mesh monitor (`lib/mesh`, `useMeshNetwork`). */
  mesh: boolean;
  /** Client-side optimistic rollup queue and panel (`lib/optimisticRollup`). */
  rollup: boolean;
  /**
   * CRDT cache bridge between Yjs/IndexedDB/BroadcastChannel (plus optional
   * WebRTC peer sync) and the React Query cache (`lib/crdt`, `useSyncCache`).
   */
  crdtBridge: boolean;
}

/** Build-time env var that explicitly enables each experimental feature. */
export const EXPERIMENTAL_FEATURE_ENV_VARS: Record<ExperimentalFeature, string> = {
  mesh: 'NEXT_PUBLIC_EXPERIMENTAL_MESH',
  rollup: 'NEXT_PUBLIC_EXPERIMENTAL_ROLLUP',
  crdtBridge: 'NEXT_PUBLIC_EXPERIMENTAL_CRDT_BRIDGE',
};

/** Human-readable name used in disabled-state UI and diagnostics. */
export const EXPERIMENTAL_FEATURE_LABELS: Record<ExperimentalFeature, string> = {
  mesh: 'BFT Mesh Network',
  rollup: 'Optimistic Rollup',
  crdtBridge: 'CRDT sync bridge',
};

/**
 * Resolve the feature switches from an env record. Pure and exported so the
 * production defaults are unit-testable without rebuilding the app.
 */
export function resolveExperimentalFeatures(
  env: Record<string, string | undefined>,
): ExperimentalFeatures {
  return {
    mesh: env[EXPERIMENTAL_FEATURE_ENV_VARS.mesh] === 'true',
    rollup: env[EXPERIMENTAL_FEATURE_ENV_VARS.rollup] === 'true',
    crdtBridge: env[EXPERIMENTAL_FEATURE_ENV_VARS.crdtBridge] === 'true',
  };
}

/** The switches for this build, resolved once from Vite's env. */
export const experimentalFeatures: ExperimentalFeatures = resolveExperimentalFeatures(
  publicEnv ?? {},
);

export function isExperimentalFeatureEnabled(feature: ExperimentalFeature): boolean {
  return experimentalFeatures[feature];
}

/** Script path of the experimental mesh service worker (see `public/sw-mesh.js`). */
export const MESH_SERVICE_WORKER_PATH = '/sw-mesh.js';

interface MeshServiceWorkerRegistrationLike {
  active?: { scriptURL: string } | null;
  waiting?: { scriptURL: string } | null;
  installing?: { scriptURL: string } | null;
  unregister: () => Promise<boolean>;
}

export interface ServiceWorkerContainerLike {
  getRegistrations: () => Promise<readonly MeshServiceWorkerRegistrationLike[]>;
}

function isMeshServiceWorkerScript(scriptURL: string | undefined): boolean {
  if (!scriptURL) return false;
  try {
    return new URL(scriptURL).pathname.endsWith(MESH_SERVICE_WORKER_PATH);
  } catch {
    return scriptURL.endsWith(MESH_SERVICE_WORKER_PATH);
  }
}

/**
 * Retire a mesh service-worker registration left behind by an earlier
 * opted-in (or pre-flag) build.
 *
 * The mesh flag only controls *new* registration: a browser that already
 * registered `/sw-mesh.js` at root scope stays controlled by it after
 * loading a mesh-disabled build, and the worker can keep reopening its
 * same-origin BroadcastChannel and relaying Soroban event messages. The
 * disabled shell therefore unregisters exactly that registration on
 * startup. Registrations for any other script are left untouched.
 * Unregistering stops the worker from controlling future navigations;
 * pages it already controls are replaced on their next navigation/reload.
 *
 * Returns how many mesh registrations were retired. The container is
 * injectable so the matching logic is unit-testable without a browser.
 */
export async function retireMeshServiceWorker(
  container?: ServiceWorkerContainerLike,
): Promise<number> {
  const serviceWorker =
    container ??
    (typeof navigator !== 'undefined' && 'serviceWorker' in navigator
      ? navigator.serviceWorker
      : undefined);
  if (!serviceWorker) return 0;

  const registrations = await serviceWorker.getRegistrations();
  const meshRegistrations = registrations.filter((registration) =>
    [registration.active, registration.waiting, registration.installing].some((worker) =>
      isMeshServiceWorkerScript(worker?.scriptURL),
    ),
  );
  const results = await Promise.allSettled(
    meshRegistrations.map((registration) => registration.unregister()),
  );
  return results.filter((result) => result.status === 'fulfilled' && result.value).length;
}

/**
 * Diagnosable explanation for a disabled entrypoint: what is off, that the
 * payment shell is unaffected, and the exact switch that turns it on.
 */
export function experimentalFeatureDisabledMessage(feature: ExperimentalFeature): string {
  return (
    `${EXPERIMENTAL_FEATURE_LABELS[feature]} is an experimental feature and is disabled ` +
    `in this build. Payment and commitment flows are unaffected. ` +
    `Set ${EXPERIMENTAL_FEATURE_ENV_VARS[feature]}=true and rebuild to enable it.`
  );
}
