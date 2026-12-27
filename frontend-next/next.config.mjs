import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { loadEnv } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const frontendRequire = createRequire(path.join(root, 'frontend/package.json'));

export default function config() {
  const mode = process.env.NODE_ENV === 'production' ? 'production' : 'development';
  const env = {
    ...loadEnv(mode, path.join(root, 'frontend'), 'VITE_'),
    MODE: mode, DEV: mode === 'development', PROD: mode === 'production', BASE_URL: '/',
  };
  return {
    reactStrictMode: true,
    agentRules: false,
    experimental: { externalDir: true },
    webpack(config, { webpack, isServer }) {
      const aliases = {
        'dashboard/ReputationDashboard$': 'frontend-dashboard-remote/src/ReputationDashboard.tsx',
        'wizard/CreateCommitmentWizard$': 'frontend-wizard-remote/src/CreateCommitmentWizard.tsx',
        'host/WalletContext$': 'frontend/src/context/WalletContext.tsx',
        'host/queryClient$': 'frontend/src/lib/queryClient.ts',
        'host/walletSigning$': 'frontend/src/lib/walletSigning.ts',
        '@pactum/wallet$': 'packages/wallet/src/index.ts',
        '@': 'frontend/src',
      };
      config.resolve.modules = ['node_modules', ...config.resolve.modules, path.join(root, 'frontend/node_modules'), path.join(root, 'node_modules')];
      config.resolve.alias = {
        ...config.resolve.alias,
        ...Object.fromEntries(Object.entries(aliases).map(([key, value]) => [key, path.join(root, value)])),
        '@tanstack/react-query$': frontendRequire.resolve('@tanstack/react-query'),
      };
      config.plugins.push(new webpack.DefinePlugin({ 'import.meta.env': JSON.stringify(env) }));
      config.module.rules.push(
        { resourceQuery: /^\?url$/, type: 'asset/resource' },
        {
          test: /frontend-wizard-remote.*useWasmValidation\.ts$/,
          enforce: 'pre',
          use: [path.join(root, 'frontend-next/build/wizard-worker-loader.cjs')],
        },
      );
      if (!isServer) {
        config.resolve.fallback = {
          ...config.resolve.fallback,
          buffer: require.resolve('buffer/'),
          process: require.resolve('process/browser'),
          stream: require.resolve('stream-browserify'),
          crypto: require.resolve('crypto-browserify'),
          util: require.resolve('util/'),
        };
        config.plugins.push(new webpack.ProvidePlugin({
          Buffer: [require.resolve('buffer/'), 'Buffer'],
          process: require.resolve('process/browser'),
        }));
      }
      return config;
    },
  };
}
