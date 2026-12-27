import { useMemo } from 'react';
import {
  FIAT_CASH_OUT_NOTICE,
  NATIVE_XLM,
  SUPPORTED_ASSET_LABEL,
  SUPPORTED_NETWORK_LABEL,
  TESTNET_FUNDING_AMOUNT_XLM,
  TESTNET_LAUNCH_SUPPORTED_ASSETS,
  assessFundingPrerequisites,
  explorerAccountUrl,
  friendbotUrl,
  shortenAddress,
  type AssetRef,
  type CheckStatus,
  type RecipientAccountState,
} from './fundingPrerequisites';
import './FundingPrerequisites.css';

export type CheckRunState = 'idle' | 'loading' | 'error' | 'done';
export type FundRunState = 'idle' | 'loading' | 'success' | 'error';

export interface FundingPrerequisitesPanelProps {
  walletAddress: string | null;
  isConnected: boolean;
  isConnecting?: boolean;
  network?: string | null;
  asset?: AssetRef | null;
  allowedAssets?: readonly string[];
  recipientAddress: string;
  onRecipientAddressChange: (value: string) => void;
  recipientAccount: RecipientAccountState | null;
  recipientCheckState: CheckRunState;
  recipientCheckError: string | null;
  onCheckRecipient: () => void;
  onConnectWallet: () => void;
  fundState: FundRunState;
  fundMessage: string | null;
  onFundTestnet: () => void;
  onContinueToCreate?: () => void;
}

const CHECK_SYMBOL: Record<CheckStatus, string> = {
  pass: '✓',
  action_required: '!',
  blocked: '×',
};

const CHECK_WORD: Record<CheckStatus, string> = {
  pass: 'Ready',
  action_required: 'Action needed',
  blocked: 'Blocked',
};

export default function FundingPrerequisitesPanel({
  walletAddress,
  isConnected,
  isConnecting = false,
  network = 'testnet',
  asset = NATIVE_XLM,
  allowedAssets = TESTNET_LAUNCH_SUPPORTED_ASSETS,
  recipientAddress,
  onRecipientAddressChange,
  recipientAccount,
  recipientCheckState,
  recipientCheckError,
  onCheckRecipient,
  onConnectWallet,
  fundState,
  fundMessage,
  onFundTestnet,
  onContinueToCreate,
}: FundingPrerequisitesPanelProps) {
  const report = useMemo(
    () =>
      assessFundingPrerequisites({
        walletAddress: walletAddress ?? null,
        network: walletAddress ? network : null,
        asset,
        allowedAssets,
        recipientAddress,
        recipientAccount,
      }),
    [walletAddress, network, asset, allowedAssets, recipientAddress, recipientAccount],
  );

  const explorerUrl = explorerAccountUrl(recipientAddress);
  const friendbotHref = walletAddress ? friendbotUrl(walletAddress) : null;
  const canCheckRecipient =
    recipientCheckState !== 'loading' && recipientAddress.trim().length > 0;
  const isValidAssetKey = asset !== null && allowedAssets.length > 0;

  return (
    <div className="funding-guide" id="funding-prerequisites">
      <div className="funding-guide-intro">
        <h2 className="funding-guide-title">Funding prerequisites</h2>
        <p className="funding-guide-lead">
          Complete this checklist before you fund a Payment Pact on {SUPPORTED_NETWORK_LABEL}. You
          only need a public Stellar address and a wallet connection. Never enter a secret key.
        </p>
      </div>

      <section className="funding-card" aria-labelledby="funding-asset-heading">
        <h3 id="funding-asset-heading" className="funding-card-title">
          1. Supported asset
        </h3>
        <dl className="funding-facts">
          <div className="funding-fact">
            <dt>Network</dt>
            <dd>{SUPPORTED_NETWORK_LABEL}</dd>
          </div>
          <div className="funding-fact">
            <dt>Asset allow-list</dt>
            <dd>
              {asset && isValidAssetKey
                ? allowedAssets.includes(asset.issuer ? `${asset.code}:${asset.issuer}` : 'native')
                  ? asset.issuer
                    ? `${asset.code}:${asset.issuer}`
                    : SUPPORTED_ASSET_LABEL
                  : `${asset.code}${asset.issuer ? `:${asset.issuer}` : ''} (not allow-listed)`
                : 'XLM (native) only'}
            </dd>
          </div>
        </dl>
        <p className="funding-copy">
          The testnet launch policy allows only {SUPPORTED_ASSET_LABEL}. An issued Stellar asset
          such as USDC is supported only when the accepted policy explicitly allow-lists it as{' '}
          <code>CODE:ISSUER</code> and the recipient holds a trustline for that asset. Funding is
          exact: the escrow must receive the full agreed amount in the pact asset.
        </p>
      </section>

      <section className="funding-card" aria-labelledby="funding-wallet-heading">
        <h3 id="funding-wallet-heading" className="funding-card-title">
          2. Buyer wallet
        </h3>
        <div
          className={`funding-status funding-status--${isConnected && walletAddress ? 'pass' : 'action_required'}`}
          role="status"
        >
          <span className="funding-status-symbol" aria-hidden="true">
            {isConnected && walletAddress ? CHECK_SYMBOL.pass : CHECK_SYMBOL.action_required}
          </span>
          <div>
            <div className="funding-status-word">
              {isConnected && walletAddress
                ? `${CHECK_WORD.pass}: wallet connected`
                : `${CHECK_WORD.action_required}: wallet disconnected`}
            </div>
            <div className="funding-status-detail">
              {isConnected && walletAddress
                ? `Public address ${shortenAddress(walletAddress)} on ${SUPPORTED_NETWORK_LABEL}.`
                : 'Connect a Stellar wallet to continue. Pactum asks your wallet to sign; it never asks for your secret key.'}
            </div>
          </div>
        </div>
        {!isConnected && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onConnectWallet}
            disabled={isConnecting}
          >
            {isConnecting ? 'Connecting…' : 'Connect Wallet'}
          </button>
        )}
        <p className="funding-hint">
          Use Freighter, Albedo, Ledger, or social login. Never paste a secret key (a value that
          starts with S) into any field.
        </p>
      </section>

      <section className="funding-card" aria-labelledby="funding-recipient-heading">
        <h3 id="funding-recipient-heading" className="funding-card-title">
          3. Recipient readiness
        </h3>
        <label className="form-label" htmlFor="funding-recipient-address">
          Recipient (seller) public address
        </label>
        <input
          id="funding-recipient-address"
          className="form-input funding-recipient-input"
          type="text"
          inputMode="text"
          autoComplete="off"
          spellCheck={false}
          placeholder="G..."
          value={recipientAddress}
          onChange={(event) => onRecipientAddressChange(event.target.value)}
          aria-describedby="funding-recipient-hint"
        />
        <p id="funding-recipient-hint" className="funding-hint">
          Enter the 56-character public address that starts with G. Pactum never asks for a secret
          key.
        </p>
        <div className="funding-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onCheckRecipient}
            disabled={!canCheckRecipient}
          >
            {recipientCheckState === 'loading' ? 'Checking recipient…' : 'Check recipient readiness'}
          </button>
          {explorerUrl && (
            <a
              className="funding-link"
              href={explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              View account on Stellar Expert ↗
            </a>
          )}
        </div>

        {recipientCheckState === 'loading' && (
          <div className="funding-status funding-status--action_required" role="status">
            <span className="funding-status-symbol" aria-hidden="true">
              …
            </span>
            <div>
              <div className="funding-status-word">Checking recipient</div>
              <div className="funding-status-detail">
                Reading the recipient account from {SUPPORTED_NETWORK_LABEL} Horizon…
              </div>
            </div>
          </div>
        )}

        {recipientCheckState === 'error' && (
          <div className="funding-status funding-status--blocked" role="alert">
            <span className="funding-status-symbol" aria-hidden="true">
              {CHECK_SYMBOL.blocked}
            </span>
            <div>
              <div className="funding-status-word">Could not check recipient</div>
              <div className="funding-status-detail">
                {recipientCheckError ?? 'The readiness check failed.'} Try again.
              </div>
            </div>
          </div>
        )}

        {recipientCheckState === 'done' && recipientAccount && (
          <div
            className={`funding-status funding-status--${
              recipientAccount.status === 'ready' ? 'pass' : 'blocked'
            }`}
            role="status"
          >
            <span className="funding-status-symbol" aria-hidden="true">
              {recipientAccount.status === 'ready' ? CHECK_SYMBOL.pass : CHECK_SYMBOL.blocked}
            </span>
            <div>
              <div className="funding-status-word">
                {recipientAccount.status === 'ready'
                  ? `${CHECK_WORD.pass}: recipient can receive the asset`
                  : recipientAccount.status === 'missing'
                    ? `${CHECK_WORD.action_required}: recipient account is not active`
                    : `${CHECK_WORD.blocked}: recipient trustline missing`}
              </div>
              <div className="funding-status-detail">{recipientAccount.detail}</div>
            </div>
          </div>
        )}
      </section>

      <section className="funding-card" aria-labelledby="funding-testnet-heading">
        <h3 id="funding-testnet-heading" className="funding-card-title">
          4. Testnet funding
        </h3>
        <p className="funding-copy">
          Testnet XLM is free and has no real-world value. If your buyer wallet is not active yet,
          request {TESTNET_FUNDING_AMOUNT_XLM.toLocaleString('en-US')} Testnet XLM from Stellar
          Friendbot. The recipient can use the same free source if their account is inactive. No
          secret key is needed for Friendbot: it only takes a public address.
        </p>
        <div className="funding-actions">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onFundTestnet}
            disabled={!isConnected || !walletAddress || fundState === 'loading'}
          >
            {fundState === 'loading'
              ? 'Requesting Testnet XLM…'
              : 'Fund wallet with Testnet XLM via Friendbot'}
          </button>
          {friendbotHref && (
            <a
              className="funding-link"
              href={friendbotHref}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open Friendbot for your address ↗
            </a>
          )}
        </div>
        {!isConnected && (
          <p className="funding-hint">
            Connect a wallet first. The Friendbot button uses your connected public address.
          </p>
        )}
        {fundState === 'success' && fundMessage && (
          <div className="funding-status funding-status--pass" role="status">
            <span className="funding-status-symbol" aria-hidden="true">
              {CHECK_SYMBOL.pass}
            </span>
            <div>
              <div className="funding-status-word">Testnet funding requested</div>
              <div className="funding-status-detail">{fundMessage}</div>
            </div>
          </div>
        )}
        {fundState === 'error' && (
          <div className="funding-status funding-status--blocked" role="alert">
            <span className="funding-status-symbol" aria-hidden="true">
              {CHECK_SYMBOL.blocked}
            </span>
            <div>
              <div className="funding-status-word">Could not request Testnet XLM</div>
              <div className="funding-status-detail">
                {fundMessage ??
                  'Friendbot did not accept the request. Open Friendbot or use the Testnet fund option in your wallet, then try again.'}
              </div>
            </div>
          </div>
        )}
      </section>

      <section className="funding-card funding-card-notice" aria-labelledby="funding-fiat-heading">
        <h3 id="funding-fiat-heading" className="funding-card-title">
          Fiat cash-out
        </h3>
        <div className="funding-status funding-status--blocked" role="note">
          <span className="funding-status-symbol" aria-hidden="true">
            {CHECK_SYMBOL.blocked}
          </span>
          <div>
            <div className="funding-status-word">Not supported</div>
            <div className="funding-status-detail">{FIAT_CASH_OUT_NOTICE}</div>
          </div>
        </div>
      </section>

      <section className="funding-card" aria-labelledby="funding-summary-heading">
        <h3 id="funding-summary-heading" className="funding-card-title">
          Prerequisite summary
        </h3>
        <ul className="funding-checklist">
          {report.checks.map((check) => (
            <li key={check.id} className={`funding-check funding-check--${check.status}`}>
              <span className="funding-check-symbol" aria-hidden="true">
                {CHECK_SYMBOL[check.status]}
              </span>
              <span className="funding-check-body">
                <span className="funding-check-label">
                  {check.label}: <strong>{CHECK_WORD[check.status]}</strong>
                </span>
                <span className="funding-check-detail">{check.detail}</span>
              </span>
            </li>
          ))}
        </ul>
        <div
          className={`funding-status ${report.ready ? 'funding-status--pass' : 'funding-status--action_required'}`}
          role="status"
        >
          <span className="funding-status-symbol" aria-hidden="true">
            {report.ready ? CHECK_SYMBOL.pass : CHECK_SYMBOL.action_required}
          </span>
          <div>
            <div className="funding-status-word">
              {report.ready
                ? `${CHECK_WORD.pass}: all funding prerequisites are met`
                : `${CHECK_WORD.action_required}: complete the steps above before funding`}
            </div>
            <div className="funding-status-detail">
              {report.ready
                ? 'Your wallet, network, asset and recipient are ready. Continue to create the commitment and fund the bound escrow with the exact agreed amount.'
                : 'Funding stays blocked until every item is Ready. You can still review these steps without connecting a wallet.'}
            </div>
          </div>
        </div>
        {report.ready && onContinueToCreate && (
          <button type="button" className="btn btn-primary btn-sm" onClick={onContinueToCreate}>
            Continue to Create Commitment
          </button>
        )}
      </section>
    </div>
  );
}
