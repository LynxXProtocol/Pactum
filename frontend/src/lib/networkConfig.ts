import { Networks } from '@stellar/stellar-sdk';

export const PACTUM_NETWORK_PASSPHRASE =
  (typeof import.meta !== 'undefined' && import.meta.env?.VITE_STELLAR_NETWORK_PASSPHRASE) ||
  Networks.TESTNET;
export const PACTUM_NETWORK_NAME = 'TESTNET';
