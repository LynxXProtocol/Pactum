import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

export default function config() {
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
        'host/walletSession$': 'frontend/src/lib/walletSession.ts',
        'host/SellerProfilePanel$': 'frontend/src/features/pacts/SellerProfilePanel.tsx',
        '@pactum/wallet$': 'packages/wallet/src/index.ts',
        '@': 'frontend/src',
      };
      config.resolve.modules = ['node_modules', ...config.resolve.modules, path.join(root, 'frontend/node_modules'), path.join(root, 'node_modules')];
      config.resolve.alias = {
        ...config.resolve.alias,
        '@tanstack/react-query$': require.resolve('@tanstack/react-query', { paths: [path.join(root, 'frontend'), root] }),
        ...Object.fromEntries(Object.entries(aliases).map(([key, value]) => [key, path.join(root, value)])),
      };
      config.module.rules.push({ resourceQuery: /^\?url$/, type: 'asset/resource' });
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
