import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  EXPERIMENTAL_FEATURE_ENV_VARS,
  experimentalFeatureDisabledMessage,
  resolveExperimentalFeatures,
  type ExperimentalFeature,
} from './experimentalFeatures';

const FEATURES: ExperimentalFeature[] = ['mesh', 'rollup', 'crdtBridge'];

describe('resolveExperimentalFeatures (Issue #401 production defaults)', () => {
  it('disables mesh, rollup, and the CRDT bridge when nothing is configured', () => {
    expect(resolveExperimentalFeatures({})).toEqual({
      mesh: false,
      rollup: false,
      crdtBridge: false,
    });
  });

  it('enables each feature only via its own exact "true" opt-in', () => {
    for (const feature of FEATURES) {
      const env = { [EXPERIMENTAL_FEATURE_ENV_VARS[feature]]: 'true' };
      const resolved = resolveExperimentalFeatures(env);
      for (const other of FEATURES) {
        expect(resolved[other]).toBe(other === feature);
      }
    }
  });

  it('fails closed on near-miss values instead of starting experimental code', () => {
    for (const value of ['1', 'yes', 'TRUE', 'True', ' true', 'true ', '', 'false']) {
      const env = Object.fromEntries(
        FEATURES.map((feature) => [EXPERIMENTAL_FEATURE_ENV_VARS[feature], value]),
      );
      expect(resolveExperimentalFeatures(env)).toEqual({
        mesh: false,
        rollup: false,
        crdtBridge: false,
      });
    }
  });

  it('gives a diagnosable disabled message naming the exact enabling switch', () => {
    for (const feature of FEATURES) {
      const message = experimentalFeatureDisabledMessage(feature);
      expect(message).toContain('disabled');
      expect(message).toContain(`${EXPERIMENTAL_FEATURE_ENV_VARS[feature]}=true`);
      expect(message).toContain('unaffected');
    }
  });
});

/**
 * Payment-shell startup graph guard: the modules loaded to render the shell
 * must not statically import the experimental mesh / rollup / CRDT-bridge
 * code (which would instantiate Yjs/IndexedDB/BroadcastChannel, register
 * the mesh service worker, or start the rollup interval at startup).
 * Experimental entrypoints may only be reached through dynamic `import()`
 * behind the opt-in flags.
 */
describe('payment shell startup graph isolation (Issue #401)', () => {
  const shellModules = [
    '../main.tsx',
    '../App.tsx',
    './queryClient.ts',
    './optimisticEngine.ts',
    '../hooks/useCommitments.ts',
    '../hooks/useReputation.ts',
  ];

  const forbiddenStaticImports = [
    'lib/mesh',
    'MeshNetworkMonitor',
    'useMeshNetwork',
    'optimisticRollup',
    'RollupStatusPanel',
    'useOptimisticRollup',
    'lib/crdt',
    'useSyncCache',
    'ExperimentalSyncCache',
  ];

  function staticImportSpecifiers(source: string): string[] {
    const specifiers: string[] = [];
    // `import ... from 'x'`, `import 'x'`, `export ... from 'x'` — but not
    // dynamic `import('x')`, which is the sanctioned lazy entrypoint.
    const pattern = /(?:^|\n)\s*(?:import|export)\s+(?:[^'";]*?\sfrom\s*)?['"]([^'"]+)['"]/g;
    for (const match of source.matchAll(pattern)) {
      specifiers.push(match[1]);
    }
    return specifiers;
  }

  for (const modulePath of shellModules) {
    it(`${modulePath} statically imports no experimental mesh/rollup/bridge code`, () => {
      const source = readFileSync(fileURLToPath(new URL(modulePath, import.meta.url)), 'utf8');
      for (const specifier of staticImportSpecifiers(source)) {
        for (const forbidden of forbiddenStaticImports) {
          expect(specifier, `${modulePath} must not statically import ${forbidden}`).not.toContain(
            forbidden,
          );
        }
      }
    });
  }

  it('App.tsx reaches the experimental entrypoints only via dynamic import()', () => {
    const source = readFileSync(fileURLToPath(new URL('../App.tsx', import.meta.url)), 'utf8');
    expect(source).toContain("import('./components/MeshNetworkMonitor')");
    expect(source).toContain("import('./components/RollupStatusPanel')");
    expect(source).toContain("import('./components/ExperimentalSyncCache')");
    // And only renders the bridge when explicitly enabled.
    expect(source).toContain('experimentalFeatures.crdtBridge');
  });

  it('dashboard/wizard remotes contain no mesh/rollup/bridge entrypoints', () => {
    const remoteEntries = [
      '../../../frontend-dashboard-remote/src/main.tsx',
      '../../../frontend-dashboard-remote/src/ReputationDashboard.tsx',
      '../../../frontend-wizard-remote/src/main.tsx',
      '../../../frontend-wizard-remote/src/CreateCommitmentWizard.tsx',
    ];
    for (const entry of remoteEntries) {
      const source = readFileSync(fileURLToPath(new URL(entry, import.meta.url)), 'utf8');
      for (const specifier of staticImportSpecifiers(source)) {
        for (const forbidden of forbiddenStaticImports) {
          expect(specifier, `${entry} must not statically import ${forbidden}`).not.toContain(
            forbidden,
          );
        }
      }
    }
  });
});
