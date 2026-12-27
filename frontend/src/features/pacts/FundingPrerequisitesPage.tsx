import { useState } from 'react';
import { useWallet } from '../../context/WalletContext';
import { fundTestnetAccount } from '../../lib/soroban';
import { PACTUM_NETWORK_NAME } from '../../lib/wallet';
import FundingPrerequisitesPanel, { type CheckRunState, type FundRunState } from './FundingPrerequisitesPanel';
import {
  NATIVE_XLM,
  TESTNET_LAUNCH_SUPPORTED_ASSETS,
  TESTNET_FUNDING_AMOUNT_XLM,
  checkRecipientReadiness,
  type RecipientAccountState,
} from './fundingPrerequisites';

interface FundingPrerequisitesPageProps {
  onContinueToCreate?: () => void;
}

/**
 * Connected container for the funding prerequisite guide. It only uses the
 * wallet's public address and public Stellar endpoints. No secret key input
 * exists anywhere in this flow.
 */
export default function FundingPrerequisitesPage({
  onContinueToCreate,
}: FundingPrerequisitesPageProps) {
  const { address, isConnected, isConnecting, connectWallet } = useWallet();
  const [recipientAddress, setRecipientAddress] = useState('');
  const [recipientAccount, setRecipientAccount] = useState<RecipientAccountState | null>(null);
  const [recipientCheckState, setRecipientCheckState] = useState<CheckRunState>('idle');
  const [recipientCheckError, setRecipientCheckError] = useState<string | null>(null);
  const [fundState, setFundState] = useState<FundRunState>('idle');
  const [fundMessage, setFundMessage] = useState<string | null>(null);

  const handleRecipientChange = (value: string) => {
    setRecipientAddress(value);
    setRecipientCheckState('idle');
    setRecipientCheckError(null);
    if (recipientAccount && recipientAccount.checkedAddress !== value.trim()) {
      setRecipientAccount(null);
    }
  };

  const handleCheckRecipient = async () => {
    setRecipientCheckState('loading');
    setRecipientCheckError(null);
    setRecipientAccount(null);
    try {
      const result = await checkRecipientReadiness(recipientAddress, NATIVE_XLM);
      setRecipientAccount(result);
      setRecipientCheckState('done');
    } catch (error) {
      setRecipientCheckState('error');
      setRecipientCheckError(
        error instanceof Error ? error.message : 'The recipient readiness check failed.',
      );
    }
  };

  const handleFundTestnet = async () => {
    if (!address) return;
    setFundState('loading');
    setFundMessage(null);
    try {
      const accepted = await fundTestnetAccount(address);
      if (accepted) {
        setFundState('success');
        setFundMessage(
          `Friendbot accepted the request for ${TESTNET_FUNDING_AMOUNT_XLM.toLocaleString('en-US')} Testnet XLM. Wait a few seconds, then check your balance in your wallet.`,
        );
      } else {
        setFundState('error');
        setFundMessage(
          'Friendbot did not accept the request. Open Friendbot for your address or use the Testnet fund option in your wallet, then try again.',
        );
      }
    } catch {
      setFundState('error');
      setFundMessage(
        'Could not reach Friendbot. Open Friendbot for your address or use the Testnet fund option in your wallet, then try again.',
      );
    }
  };

  return (
    <div className="funding-page">
      <div className="section-header">
        <div>
          <div className="section-title">Funding Prerequisites</div>
          <div className="section-sub">
            Everything a new user needs before funding a Payment Pact on Stellar Testnet
          </div>
        </div>
      </div>
      <FundingPrerequisitesPanel
        walletAddress={address}
        isConnected={isConnected}
        isConnecting={isConnecting}
        network={PACTUM_NETWORK_NAME.toLowerCase()}
        asset={NATIVE_XLM}
        allowedAssets={TESTNET_LAUNCH_SUPPORTED_ASSETS}
        recipientAddress={recipientAddress}
        onRecipientAddressChange={handleRecipientChange}
        recipientAccount={recipientAccount}
        recipientCheckState={recipientCheckState}
        recipientCheckError={recipientCheckError}
        onCheckRecipient={handleCheckRecipient}
        onConnectWallet={() => void connectWallet()}
        fundState={fundState}
        fundMessage={fundMessage}
        onFundTestnet={handleFundTestnet}
        onContinueToCreate={onContinueToCreate}
      />
    </div>
  );
}
