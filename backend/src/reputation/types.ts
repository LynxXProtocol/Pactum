import type {
  LabeledLegacyScore,
  REPUTATION_RULES_VERSION,
  ReputationRatesBasisPoints,
} from '@pactum/domain';

export interface Reputation {
  address: string;
  policyVersion: typeof REPUTATION_RULES_VERSION;
  sampleSize: number;
  trustScore: number;
  legacyScore: LabeledLegacyScore;
  totalCommitments: number;
  fulfilledCommitments: number;
  lateCommitments: number;
  breachedCommitments: number;
  fulfillmentRate: number;
  ratesBasisPoints: ReputationRatesBasisPoints;
  updatedAt: string;
}

export interface ReputationRepository {
  findByAddress(address: string): Promise<Reputation | null>;
}
