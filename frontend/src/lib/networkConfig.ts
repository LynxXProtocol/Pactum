import { publicEnv } from './publicEnv';
import { Networks } from '@stellar/stellar-sdk';

export const PACTUM_NETWORK_PASSPHRASE =
  (publicEnv.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE) ||
  Networks.TESTNET;
export const PACTUM_NETWORK_NAME = 'TESTNET';
