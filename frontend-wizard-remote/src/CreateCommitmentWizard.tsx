import { publicEnv } from '../../frontend/src/lib/publicEnv';
import { signInWithFreighter } from 'host/walletSession';
import './CreateCommitmentWizard.css';
import { useState, useEffect, useMemo, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
// Both consumed from the host over Module Federation, not local relative imports — the host owns
// and exposes the single WalletContext and QueryClient module instances so every remote reads
// and writes the exact same Provider state and cache. See docs/module-federation.md.
import { queryClient } from 'host/queryClient';

import { sha256Hex } from './lib/hash';
import { encryptCommitmentTerms, type EncryptResult } from './lib/crypto';
import { stellarAddressSchema } from './lib/stellar';
import { decodeRegistryContractError } from './lib/errors';
import { createAstResolver, composeResolvers } from './lib/ast';
import { useValidationRules } from './hooks/useValidationRules';
import { useWallet } from 'host/WalletContext';
import { useWasmValidation } from './hooks/useWasmValidation';
import {
  submitCreateCommitment,
  fundTestnetAccount,
  preflightSimulate,
  fetchArbitrator,
  extractDiagnosticEventBlobs,
  type CreateCommitmentResult,
  type SimulationPreview,
  SorobanSimulationError,
  DEFAULT_NETWORK_PASSPHRASE,
} from './lib/soroban';
import { buildExplorerLink, explorerNetworkFromPassphrase } from '../../packages/payment-shared/src/explorerLinks';
import { decodeSimulationError } from './lib/xdrDecode';
import { formatDeadline, parseLocalDateTime } from './lib/deadline';
import { postEncryptedTerms } from './lib/api';
import UserProfile from './components/UserProfile';
import EncryptionConsentModal from './components/EncryptionConsentModal';
import { SorobanErrorModal } from './components/SorobanErrorModal';
import SimulationPreviewModal from './components/SimulationPreviewModal';
import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  Wallet,
  Hash,
  UserCheck,
  FileText,
  Calendar,
  Zap,
  Lock,
  ShieldOff,
} from 'lucide-react';

export interface CreateCommitmentPayload {
  counterparty: string;
  termsHash: string;
  dueAt: number;
}

interface CreateCommitmentWizardProps {
  onSubmit?: (payload: CreateCommitmentPayload) => void;
  onSuccess?: (result: CreateCommitmentResult) => void;
}

const commitmentFormSchema = z.object({
  counterparty: stellarAddressSchema,
  terms: z
    .string()
    .min(3, 'Terms must be at least 3 characters')
    .max(2000, 'Terms must not exceed 2000 characters'),
  dueAt: z
    .string()
    .min(1, 'Due date is required')
    .refine((value) => {
      const parsed = parseLocalDateTime(value);
      return parsed !== null && parsed.getTime() > Date.now();
    }, {
      message: 'Due date must be set in the future',
    }),
});

type CommitmentFormValues = z.infer<typeof commitmentFormSchema>;

const STEPS = [
  {
    title: 'Counterparty',
    subtitle: 'Who is the commitment owed to?',
    fields: ['counterparty'] as const,
  },
  {
    title: 'Terms & Conditions',
    subtitle: 'Describe the commitment in plain language',
    fields: ['terms'] as const,
  },
  {
    title: 'Deadline & Review',
    subtitle: 'Set the due date and confirm the details',
    fields: ['dueAt'] as const,
  },
];

const STEP_COUNT = STEPS.length;

function clearErrorToasts(): void {
  document
    .getElementById('toast-container')
    ?.querySelectorAll('.toast.error')
    .forEach((toast) => {
      toast.remove();
    });
}

function showErrorToast(message: string): void {
  const container = document.getElementById('toast-container');
  if (!container) {
    return;
  }

  clearErrorToasts();

  const toast = document.createElement('div');
  toast.className = 'toast error';
  toast.setAttribute('role', 'alert');
  toast.textContent = message;
  container.appendChild(toast);
}

export default function CreateCommitmentWizard({
  onSubmit,
  onSuccess,
}: CreateCommitmentWizardProps) {
  // Read from the host's federated WalletContext, not a local copy — see the import comment
  // above. Also used by the e2e suite to prove this remote shares the exact same Provider
  // instance as the host, by comparing `contextModuleId` to window.__PACTUM_WALLET_PROVIDER_MODULE_ID__.
  const wallet = useWallet();
  const {
    address: connectedAddress,
    isConnected,
    connectWallet,
    provider,
    contextModuleId,
  } = wallet;
  const { validateCommitmentWithWasm } = useWasmValidation();

  // Dynamic, governance-controlled validation rules (downloaded as a JSON AST,
  // compiled once) layered on top of the static Zod schema.
  const { compiled: dynamicRules } = useValidationRules();
  const resolver = useMemo(
    () =>
      composeResolvers<CommitmentFormValues>(
        zodResolver(commitmentFormSchema),
        createAstResolver<CommitmentFormValues>(dynamicRules),
      ),
    [dynamicRules],
  );

  const [step, setStep] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [funding, setFunding] = useState(false);
  const [fundMessage, setFundMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [txResult, setTxResult] = useState<CreateCommitmentResult | null>(null);
  const [previewHash, setPreviewHash] = useState<string | null>(null);

  // ── Encryption state ───────────────────────────────────────────────────
  const [encryptEnabled, setEncryptEnabled] = useState(false);
  const [showEncryptModal, setShowEncryptModal] = useState(false);
  // Resolved after the consent modal signs and encrypts (used in reset)
  const [encryptResolve, setEncryptResolve] = useState<((r: EncryptResult) => void) | null>(null);
  const [encryptReject, setEncryptReject] = useState<((e: Error) => void) | null>(null);

  const [simulationPreview, setSimulationPreview] = useState<SimulationPreview | null>(null);
  const [showSimModal, setShowSimModal] = useState(false);
  // Snapshot the signer/provider/network/counterparty the preview was built
  // for. Display and submission both use this snapshot; a wallet change
  // while the preview waits invalidates it (see effect below).
  const [previewSnapshot, setPreviewSnapshot] = useState<{
    signerAddress: string;
    provider: string | null;
    counterparty: string;
    networkPassphrase: string;
  } | null>(null);

  /**
   * Ref for storing promise resolvers for the simulation preview modal.
   * This replaces the previous window.__simConfirm/__simCancel global
   * handlers with a component-local approach.
   *
   * The ref stores resolve/reject functions that are called when the user
   * confirms or cancels the simulation preview modal. This allows the
   * submission flow to pause and wait for user confirmation without
   * using global state.
   *
   * @remarks
   * - The ref is cleared after the modal is dismissed
   * - On unmount, pending promises are rejected to prevent memory leaks
   * - Each component instance has its own ref, preventing race conditions
   */
  const modalResolverRef = useRef<{
    resolve: () => void;
    reject: (error: Error) => void;
  } | null>(null);

  // Invalidate a pending preview if the connected wallet changes: the
  // confirmed signer must be the submitted signer.
  useEffect(() => {
    if (!showSimModal || !previewSnapshot) return;
    if (
      connectedAddress !== previewSnapshot.signerAddress ||
      (provider ?? null) !== previewSnapshot.provider
    ) {
      modalResolverRef.current?.reject(
        new Error('Wallet changed while reviewing the preview. Review the new wallet and retry.'),
      );
      modalResolverRef.current = null;
      setShowSimModal(false);
      setPreviewSnapshot(null);
    }
  }, [showSimModal, previewSnapshot, connectedAddress, provider]);

  /**
   * Ref to track whether the component is still mounted.
   * Used to prevent submission flow from continuing after unmount.
   */
  const isMountedRef = useRef(true);

  /**
   * Cleanup effect for the modal resolver ref.
   *
   * Rejects any pending confirmation promise if the component unmounts
   * while waiting for user input. This prevents:
   * - Memory leaks from stale closures
   * - The submission flow continuing after component unmount
   * - Unexpected commitment creation when the wizard is closed mid-flow
   *
   * The cleanup runs once on component unmount and clears the ref
   * after rejecting the promise.
   */
  useEffect(() => {
    return () => {
      isMountedRef.current = false;
      if (modalResolverRef.current) {
        modalResolverRef.current.reject(
          new Error('Component unmounted while waiting for confirmation'),
        );
        modalResolverRef.current = null;
      }
    };
  }, []);

  // ── XDR Error Modal state ─────────────────────────────────────────────────
  const [xdrError, setXdrError] = useState<SorobanSimulationError | null>(null);

  const isFreighter = provider === 'freighter';

  useEffect(() => {
    // NEXT_PUBLIC_E2E_DIAGNOSTICS, not DEV: needs to be readable from a real production build served
    // via `vite preview` too. See frontend/src/contexts/WalletContext.tsx for the full rationale.
    if (publicEnv.NEXT_PUBLIC_E2E_DIAGNOSTICS === 'true') {
      (window as unknown as Record<string, unknown>).__PACTUM_WIZARD_SEEN_WALLET_MODULE_ID__ =
        contextModuleId;
    }
  }, [contextModuleId]);

  // PACT-064: synchronize wizard state with host-owned session transitions.
  // Any account/network/provider change rejects pending confirmations and clears
  // stale simulation/encryption state so one account cannot sign or submit
  // another account's prepared intent.
  const lastSessionEpochRef = useRef<number | undefined>(wallet.sessionEpoch);
  useEffect(() => {
    if (wallet.sessionEpoch === undefined) return;
    if (lastSessionEpochRef.current === undefined) {
      lastSessionEpochRef.current = wallet.sessionEpoch;
      return;
    }
    if (lastSessionEpochRef.current === wallet.sessionEpoch) return;
    lastSessionEpochRef.current = wallet.sessionEpoch;

    if (modalResolverRef.current) {
      modalResolverRef.current.reject(
        new Error('Wallet session changed. Please review and confirm again.'),
      );
      modalResolverRef.current = null;
    }
    if (encryptReject) {
      encryptReject(new Error('Wallet session changed while encrypting terms.'));
      setEncryptResolve(null);
      setEncryptReject(null);
    }
    setShowSimModal(false);
    setSimulationPreview(null);
    setShowEncryptModal(false);
    setEncryptEnabled(false);
    setPreviewHash(null);
    setTxResult(null);
    setStatusMessage(null);
    setFundMessage(null);
    setSubmitting(false);
    setFunding(false);
  }, [wallet.sessionEpoch, encryptReject]);

  const {
    register,
    handleSubmit,
    trigger,
    watch,
    reset,
    formState: { errors },
  } = useForm<CommitmentFormValues>({
    resolver,
    mode: 'onChange',
    defaultValues: { counterparty: '', terms: '', dueAt: '' },
  });

  const values = watch();
  const dueAtMs = values.dueAt ? (parseLocalDateTime(values.dueAt)?.getTime() ?? NaN) : NaN;
  const dueAtUnix = Number.isNaN(dueAtMs) ? null : Math.floor(dueAtMs / 1000);

  // Compute live SHA-256 hash when terms change (when not encrypting)
  useEffect(() => {
    if (!encryptEnabled && values.terms && values.terms.trim().length > 0) {
      sha256Hex(values.terms)
        .then((h) => setPreviewHash(h))
        .catch(() => setPreviewHash(null));
    } else {
      setPreviewHash(null);
    }
  }, [values.terms, encryptEnabled]);

  const isSameAddress = Boolean(
    connectedAddress &&
    values.counterparty &&
    connectedAddress.trim().toUpperCase() === values.counterparty.trim().toUpperCase(),
  );

  const handleFundWallet = async () => {
    if (!connectedAddress) return;
    setFunding(true);
    setFundMessage(null);
    try {
      const ok = await fundTestnetAccount(connectedAddress);
      if (ok) {
        setFundMessage('Successfully requested 10,000 Testnet XLM from Friendbot!');
      } else {
        setFundMessage('Friendbot request submitted. Please check your balance in Freighter.');
      }
    } catch {
      setFundMessage(
        'Could not reach Friendbot automatically. You can also fund in Freighter extension settings.',
      );
    } finally {
      setFunding(false);
    }
  };

  const handleNext = async () => {
    const valid = await trigger(STEPS[step].fields);
    if (valid) {
      setStep((current) => Math.min(current + 1, STEP_COUNT - 1));
    }
  };

  const handleBack = () => {
    setStep((current) => Math.max(current - 1, 0));
  };

  const handleFinalSubmit = handleSubmit(async (data) => {
    if (!isConnected || !connectedAddress) {
      showErrorToast(
        'Please connect your Freighter wallet before submitting an on-chain commitment.',
      );
      return;
    }

    if (isSameAddress) {
      showErrorToast('Issuer and Counterparty addresses cannot be identical.');
      return;
    }

    setSubmitting(true);
    clearErrorToasts();
    setTxResult(null);
    setStatusMessage('Validating commitment with WASM contract rules...');

    try {
      const dueAt = parseLocalDateTime(data.dueAt);
      if (!dueAt) {
        showErrorToast('Choose a valid local deadline. Times skipped by daylight-saving changes are not accepted.');
        setSubmitting(false);
        setStatusMessage(null);
        return;
      }
      const dueAtSeconds = Math.floor(dueAt.getTime() / 1000);
      const nowSeconds = Math.floor(Date.now() / 1000);

      console.log('[DEBUG] Starting WASM validation...', { dueAtSeconds, nowSeconds });
      // Pre-flight WASM Web Worker validation before transaction simulation & wallet submission
      const wasmResult = await validateCommitmentWithWasm(dueAtSeconds, nowSeconds, 1);
      console.log('[DEBUG] WASM validation result:', wasmResult);
      if (!wasmResult.isValid) {
        showErrorToast(wasmResult.error || 'Contract validation failed in WASM Web Worker.');
        setSubmitting(false);
        setStatusMessage(null);
        return;
      }

      setStatusMessage('Preparing commitment data...');
      let termsHashHex: string;
      let encryptResult: EncryptResult | null = null;

      if (encryptEnabled && isFreighter) {
        // ── Encrypted path ───────────────────────────────────────────────
        // Open the consent modal and wait for the user to sign + encrypt
        setStatusMessage(null);
        setSubmitting(false); // let modal take over UX

        try {
          encryptResult = await new Promise<EncryptResult>((resolve, reject) => {
            setEncryptResolve(() => resolve);
            setEncryptReject(() => reject);
            setShowEncryptModal(true);
          });
        } catch {
          // User cancelled or signing failed — abort submission
          setShowEncryptModal(false);
          return;
        }

        setSubmitting(true);
        setStatusMessage('Encryption complete. Preparing on-chain submission...');
        termsHashHex = encryptResult.termsHash;
      } else {
        // ── Plaintext path (hash of raw terms, same as before) ────────────────
        termsHashHex = await sha256Hex(data.terms);
      }

      onSubmit?.({
        counterparty: data.counterparty,
        termsHash: termsHashHex,
        dueAt: dueAtSeconds,
      });

      // Preflight simulation before prompting Freighter
      setStatusMessage('Running preflight simulation...');
      const { Networks: SnapshotNetworks } = await import('@stellar/stellar-sdk');
      const snapshot = {
        signerAddress: connectedAddress,
        provider: provider ?? null,
        counterparty: data.counterparty,
        networkPassphrase:
          publicEnv.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE || SnapshotNetworks.TESTNET,
      };
      setPreviewSnapshot(snapshot);
      setShowSimModal(true);
      setSimulationPreview(null);

      try {
        // Build the same tx as soroban.ts does, just for simulation
        const { rpc, TransactionBuilder, Contract, Address, xdr, Networks, BASE_FEE } =
          await import('@stellar/stellar-sdk');
        const rpcUrl =
          publicEnv.NEXT_PUBLIC_SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org';
        const server = new rpc.Server(rpcUrl, { allowHttp: true });
        const account = await server.getAccount(connectedAddress);
        const contractId =
          publicEnv.NEXT_PUBLIC_PACTUM_CONTRACT_ID ||
          'CBADTVTJ6IN332HIKZ7LWUYMYTLPZYCEBV3X2HS47VHR5UDBHQ3GAA7E';
        const contract = new Contract(contractId);
        const networkPassphrase =
          publicEnv.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;
        const { hexToBytes } = await import('./lib/soroban');
        const termsHashBytes = hexToBytes(termsHashHex);
        // Mirror submitCreateCommitment's own argument list exactly (see soroban.ts) --
        // create_commitment takes 9 parameters, and a preflight built with only the first
        // 4 fails simulation with a MismatchingParameterLen host error regardless of
        // whether the real submission would have succeeded.
        const arbitratorAddress = await fetchArbitrator(rpcUrl, contractId, networkPassphrase);
        const simTx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase })
          .addOperation(
            contract.call(
              'create_commitment',
              Address.fromString(connectedAddress).toScVal(),
              Address.fromString(data.counterparty).toScVal(),
              xdr.ScVal.scvBytes(termsHashBytes as any),
              xdr.ScVal.scvU64(xdr.Uint64.fromString(dueAtSeconds.toString())),
              Address.fromString(arbitratorAddress).toScVal(),
              xdr.ScVal.scvVoid(),
              xdr.ScVal.scvVoid(),
              xdr.ScVal.scvVec([]),
              xdr.ScVal.scvU32(0),
            ),
          )
          .setTimeout(60)
          .build();

        const preview = await preflightSimulate(simTx);
        setSimulationPreview(preview);

        if (!preview.success) {
          // Simulation failed — route through the same rich XDR error modal as an
          // on-chain submission failure, rather than a plain toast, so a preflight
          // rejection and a submit-time rejection look identical to the user.
          setShowSimModal(false);
          const diagBlobs = extractDiagnosticEventBlobs(preview.rawSimulation);
          const decoded = decodeSimulationError(
            preview.error ?? '',
            diagBlobs,
            'create_commitment',
          );
          setXdrError(
            new SorobanSimulationError(
              decoded.message ?? `Transaction simulation failed: ${preview.error}`,
              preview.error ?? '',
              diagBlobs,
              'create_commitment',
            ),
          );
          return;
        }

        // Wait for user to confirm in modal
        await new Promise<void>((resolve, reject) => {
          // Store resolvers in ref for modal callbacks
          modalResolverRef.current = { resolve, reject };
        });

        // Check if component is still mounted after confirmation
        // Prevents submission from continuing if wizard was unmounted during confirmation
        if (!isMountedRef.current) {
          console.log(
            '[CreateCommitmentWizard] Component unmounted during confirmation, aborting submission',
          );
          return;
        }
      } catch (simErr: unknown) {
        if ((simErr as Error).message?.includes('cancelled')) {
          setShowSimModal(false);
          return;
        }
        // PACT-105 fail-closed: without a successful preview the user has not
        // reviewed signer/network/destination, so never proceed to signing.
        console.warn('[Preflight] simulation error, aborting before signing:', simErr);
        setShowSimModal(false);
        throw simErr;
      }

      // Only confirmed chain events should populate the index. Private terms
      // require a verified session before the transaction is submitted.
      let storageToken = wallet.authToken;
      if (encryptResult && !storageToken) {
        if (provider !== 'freighter') throw new Error('Connect Freighter to sign in for private storage.');
        const session = await signInWithFreighter(connectedAddress, {
          expectedEpoch: wallet.sessionEpoch,
          expectedNetworkPassphrase: wallet.networkPassphrase ?? undefined,
        });
        wallet.setAuthSession(session.token, session.linkedAddresses, {
          address: session.address, networkPassphrase: session.networkPassphrase,
          expectedEpoch: session.epoch,
        });
        storageToken = session.token;
      }

      // Submit Soroban transaction to Stellar Testnet via the connected wallet.
      // Errors propagate to the outer catch so users always see on-chain failures.
      if (
        connectedAddress !== snapshot.signerAddress ||
        (provider ?? null) !== snapshot.provider
      ) {
        throw new Error('Wallet changed while reviewing the preview. Review the new wallet and retry.');
      }
      const result = await submitCreateCommitment({
        issuerAddress: snapshot.signerAddress,
        counterpartyAddress: snapshot.counterparty,
        termsHashHex,
        dueAtSeconds,
        walletProvider: (snapshot.provider as typeof provider) ?? 'freighter',
        onStatusUpdate: (msg: string) => setStatusMessage(msg),
      });

      // After on-chain confirmation: upload encrypted blob to backend (encrypted path only)
      if (encryptResult && result.commitmentId !== undefined) {
        setStatusMessage('Storing encrypted terms on backend...');
        try {
          await postEncryptedTerms({
            commitmentId: String(result.commitmentId),
            issuer: connectedAddress,
            counterparty: data.counterparty,
            ciphertext: encryptResult.ciphertext,
          }, storageToken!);
        } catch (uploadErr) {
          console.warn('[CreateCommitmentWizard] Encrypted payload upload failed:', uploadErr);
          // Non-fatal: on-chain commitment is already confirmed
          showErrorToast(
            'On-chain commitment created, but the encrypted terms could not be stored. ' +
              'Please retry uploading later.',
          );
        }
      }

      setTxResult(result);
      onSuccess?.(result);

      // Invalidate the shared `commitments` cache on the host's QueryClient — this remote never
      // fetched into it directly, so a subsequent refetch succeeding here (rather than acting on
      // an empty, separately-instantiated cache) is a functional proof that this is the same
      // QueryClient the host and dashboard remote read. See docs/module-federation.md.
      await queryClient.invalidateQueries({ queryKey: ['commitments'] });
    } catch (err: unknown) {
      console.error('[CreateCommitmentWizard] Soroban error:', err);
      // Show rich modal for Soroban XDR simulation errors, simple toast for everything else
      if (err instanceof SorobanSimulationError) {
        setXdrError(err);
      } else {
        showErrorToast(decodeRegistryContractError(err));
      }
    } finally {
      setSubmitting(false);
      setStatusMessage(null);
    }
  });

  const txExplorerLink = txResult
    ? buildExplorerLink({
        network:
          explorerNetworkFromPassphrase(
            publicEnv.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE || DEFAULT_NETWORK_PASSPHRASE,
          ) ?? undefined,
        target: 'tx',
        id: txResult.hash,
      })
    : null;

  const handleReset = () => {
    reset();
    setStep(0);
    setTxResult(null);
    clearErrorToasts();
    setPreviewHash(null);
    setStatusMessage(null);
    setFundMessage(null);
    setEncryptEnabled(false);
    setShowEncryptModal(false);
  };

  const isLastStep = step === STEP_COUNT - 1;

  // ── Modal onConfirm handler (runs inside the EncryptionConsentModal) ──────
  const handleEncryptModalConfirm = async () => {
    if (!connectedAddress || !values.counterparty) return;
    const result = await encryptCommitmentTerms(
      values.terms,
      connectedAddress,
      values.counterparty,
    );
    setShowEncryptModal(false);
    if (encryptResolve) encryptResolve(result);
  };

  const handleEncryptModalCancel = () => {
    setShowEncryptModal(false);
    if (encryptReject) encryptReject(new Error('User cancelled encryption'));
  };

  return (
    <div className="wizard commitment-studio">
      {/* Wallet status, read from the host's shared WalletContext singleton (see useWallet import above). */}
      <div
        id="wizard-remote-wallet-status"
        data-connected={wallet.isConnected}
        style={{
          fontSize: '12px',
          color: 'var(--text-secondary, #64748b)',
          marginBottom: '10px',
          fontFamily: 'monospace',
        }}
      >
        {wallet.isConnected ? `Issuing as: ${wallet.address}` : 'Wallet: not connected'}
      </div>

      {/* Step Indicator */}
      <ol className="wizard-steps">
        {STEPS.map((s, index) => {
          const state = index === step ? 'active' : index < step ? 'done' : '';
          return (
            <li key={s.title} className={`wizard-step ${state}`} aria-current={index === step ? 'step' : undefined}>
              <button type="button" className="studio-step-button" disabled={index > step || submitting} onClick={() => setStep(index)} aria-label={`Step ${index + 1}: ${s.title}`}>
                <span className="wizard-step-dot">{index < step ? '✓' : `0${index + 1}`}</span>
                <span className="wizard-step-label">{s.title}</span>
              </button>
            </li>
          );
        })}
      </ol>

      <div className="wizard-progress">
        <div
          className="wizard-progress-fill"
          style={{ width: `${((step + 1) / STEP_COUNT) * 100}%` }}
        ></div>
      </div>

      <div className="studio-layout"><div className="studio-form">
      {/* Success View */}
      {txResult ? (
        <div className="card" style={{ padding: '32px', textAlign: 'center' }}>
          <div
            style={{
              width: '64px',
              height: '64px',
              borderRadius: '50%',
              background: '#f0fdf4',
              color: '#16a34a',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              margin: '0 auto 16px auto',
              border: '2px solid #bbf7d0',
            }}
          >
            <CheckCircle2 size={36} />
          </div>

          <h3
            style={{ fontSize: '20px', fontWeight: '800', color: '#0f172a', margin: '0 0 6px 0' }}
          >
            Commitment created successfully
          </h3>
          <p style={{ fontSize: '13.5px', color: '#64748b', margin: '0 0 24px 0' }}>
            {txResult
              ? 'Your transaction has been confirmed on Stellar Testnet.'
              : 'Your commitment has been registered.'}
          </p>

          {txResult && (
            <div
              style={{
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                borderRadius: '14px',
                padding: '18px',
                textAlign: 'left',
                marginBottom: '24px',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
              }}
            >
              {txResult.commitmentId !== undefined && (
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                  <span style={{ color: '#64748b', fontWeight: '600' }}>Commitment ID:</span>
                  <span style={{ fontWeight: '800', color: '#0f172a' }}>
                    #{String(txResult.commitmentId)}
                  </span>
                </div>
              )}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: '13px',
                  alignItems: 'center',
                }}
              >
                <span style={{ color: '#64748b', fontWeight: '600' }}>Tx Hash:</span>
                <span style={{ fontFamily: 'monospace', fontWeight: '700', color: '#334155' }}>
                  {txResult.hash.substring(0, 10)}...
                  {txResult.hash.substring(txResult.hash.length - 8)}
                </span>
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: '13px',
                  alignItems: 'center',
                }}
              >
                <span style={{ color: '#64748b', fontWeight: '600' }}>Network:</span>
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: '800',
                    color: '#16a34a',
                    background: '#dcfce7',
                    padding: '2px 8px',
                    borderRadius: '100px',
                  }}
                >
                  Stellar Testnet
                </span>
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
            {txExplorerLink?.state === 'ready' && (
              <a
                href={txExplorerLink.url}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  background: '#0f172a',
                  color: '#ffffff',
                  fontWeight: '700',
                  fontSize: '13px',
                  padding: '10px 18px',
                  borderRadius: '10px',
                  textDecoration: 'none',
                }}
              >
                View on Stellar Expert <ExternalLink size={14} />
              </a>
            )}
            {txExplorerLink && txExplorerLink.state !== 'ready' && (
              <span
                data-explorer-state={txExplorerLink.state}
                role="status"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontSize: '13px',
                  fontWeight: '600',
                  color: '#475569',
                }}
              >
                {txExplorerLink.message}
              </span>
            )}
            <button
              onClick={handleReset}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                background: '#ffffff',
                border: '1px solid #cbd5e1',
                color: '#334155',
                fontWeight: '700',
                fontSize: '13px',
                padding: '10px 18px',
                borderRadius: '10px',
                cursor: 'pointer',
              }}
            >
              <RefreshCw size={14} /> Create Another
            </button>
          </div>
        </div>
      ) : (
        /* Wizard Card */
        <div className="card">
          <div className="card-header">
            <span className="studio-eyebrow">COMMITMENT STUDIO · STEP {step + 1}</span>
            <div className="card-title">{STEPS[step].title}</div>
          </div>
          <div className="card-body">
            {/* Wallet Status Banner with 1-Click Friendbot Fund Button */}
            <div
              style={{
                background: isConnected ? '#f0fdf4' : '#fff7ed',
                border: `1px solid ${isConnected ? '#bbf7d0' : '#fed7aa'}`,
                borderRadius: '12px',
                padding: '12px 16px',
                marginBottom: '20px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '10px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <Wallet size={16} color={isConnected ? '#16a34a' : '#ea580c'} />
                <div>
                  <div
                    style={{
                      fontSize: '11px',
                      fontWeight: '800',
                      color: isConnected ? '#15803d' : '#c2410c',
                      textTransform: 'uppercase',
                    }}
                  >
                    {isConnected ? 'Issuer (Connected Wallet)' : 'Wallet Disconnected'}
                  </div>
                  <div
                    style={{
                      fontSize: '12.5px',
                      fontWeight: '700',
                      color: '#0f172a',
                      marginTop: '1px',
                    }}
                  >
                    {isConnected && connectedAddress ? (
                      <UserProfile address={connectedAddress} showAvatar={false} />
                    ) : (
                      'Connect Freighter wallet to submit on-chain'
                    )}
                  </div>
                </div>
              </div>

              {isConnected ? (
                <button
                  type="button"
                  onClick={handleFundWallet}
                  disabled={funding}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    background: '#ffffff',
                    border: '1px solid #bbf7d0',
                    color: '#15803d',
                    borderRadius: '8px',
                    padding: '6px 12px',
                    fontSize: '11.5px',
                    fontWeight: '700',
                    cursor: funding ? 'wait' : 'pointer',
                  }}
                  title="Fund account with 10,000 Testnet XLM via Friendbot"
                >
                  <Zap size={13} color="#16a34a" />
                  {funding ? 'Funding...' : 'Fund Testnet XLM'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => connectWallet()}
                  style={{
                    background: '#ea580c',
                    color: '#ffffff',
                    border: 'none',
                    borderRadius: '8px',
                    padding: '6px 12px',
                    fontSize: '12px',
                    fontWeight: '700',
                    cursor: 'pointer',
                  }}
                >
                  Connect Wallet
                </button>
              )}
            </div>

            {fundMessage && (
              <div
                style={{
                  marginBottom: '16px',
                  background: '#f0fdf4',
                  border: '1px solid #bbf7d0',
                  borderRadius: '10px',
                  padding: '10px 14px',
                  fontSize: '12px',
                  color: '#15803d',
                  fontWeight: '600',
                }}
              >
                {fundMessage}
              </div>
            )}

            {step === 0 && (
              <>
                <div className="form-group">
                  <label
                    className="form-label"
                    htmlFor="wizard-counterparty"
                    style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
                  >
                    <UserCheck size={14} color="#6366f1" /> Counterparty Address
                  </label>
                  <input
                    type="text"
                    className={`form-input ${errors.counterparty || isSameAddress ? 'has-error' : ''}`}
                    id="wizard-counterparty"
                    placeholder="G..."
                    autoComplete="off"
                    spellCheck="false"
                    disabled={submitting}
                    {...register('counterparty')}
                  />
                  {errors.counterparty ? (
                    <div className="form-error">{errors.counterparty.message}</div>
                  ) : isSameAddress ? (
                    <div className="form-error">
                      Counterparty address cannot be identical to connected issuer address.
                    </div>
                  ) : (
                    <div className="form-hint">
                      The Stellar address to whom the commitment is owed. Must be a valid G...
                      address.
                    </div>
                  )}
                  {values.counterparty && !errors.counterparty && !isSameAddress && (
                    <div style={{ marginTop: '8px' }}>
                      <UserProfile address={values.counterparty} />
                    </div>
                  )}
                </div>
              </>
            )}

            {step === 1 && (
              <div className="form-group">
                <label
                  className="form-label"
                  htmlFor="wizard-terms"
                  style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
                >
                  <FileText size={14} color="#6366f1" /> Terms / Description
                </label>
                <textarea
                  className={`form-textarea ${errors.terms ? 'has-error' : ''}`}
                  id="wizard-terms"
                  placeholder="Describe the commitment terms in plain language. This will be hashed (SHA-256) before being stored on-chain."
                  disabled={submitting}
                  {...register('terms')}
                ></textarea>
                {errors.terms ? (
                  <div className="form-error">{errors.terms.message}</div>
                ) : (
                  <div className="form-hint">
                    {encryptEnabled
                      ? 'Terms will be AES-256 encrypted locally before leaving your browser.'
                      : 'Stored as a SHA-256 hash on-chain. Keep a copy of the original off-chain.'}
                  </div>
                )}
                {/* Encryption toggle */}
                <div
                  id="encrypt-toggle-container"
                  style={{
                    marginTop: '12px',
                    padding: '12px 14px',
                    borderRadius: '10px',
                    border: encryptEnabled ? '1.5px solid #a5b4fc' : '1px solid #e2e8f0',
                    background: encryptEnabled ? '#eef2ff' : '#f8fafc',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    transition: 'all 0.2s',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    {encryptEnabled ? (
                      <Lock size={14} color="#4f46e5" />
                    ) : (
                      <ShieldOff size={14} color="#94a3b8" />
                    )}
                    <div>
                      <div
                        style={{
                          fontSize: '12.5px',
                          fontWeight: '700',
                          color: encryptEnabled ? '#312e81' : '#475569',
                        }}
                      >
                        {encryptEnabled ? 'E2E Encrypted' : 'Encryption Off'}
                      </div>
                      <div
                        style={{ fontSize: '11px', color: encryptEnabled ? '#4338ca' : '#94a3b8' }}
                      >
                        {encryptEnabled
                          ? 'Only you & counterparty can read the terms'
                          : isFreighter
                            ? 'Enable to encrypt terms with your wallet key'
                            : 'Requires Freighter wallet'}
                      </div>
                    </div>
                  </div>
                  <label
                    htmlFor="encrypt-toggle"
                    style={{ cursor: isFreighter ? 'pointer' : 'not-allowed', flexShrink: 0 }}
                  >
                    <input
                      type="checkbox"
                      id="encrypt-toggle"
                      checked={encryptEnabled}
                      disabled={!isFreighter || submitting}
                      onChange={(e) => setEncryptEnabled(e.target.checked)}
                      style={{ display: 'none' }}
                    />
                    <div
                      aria-checked={encryptEnabled}
                      role="switch"
                      style={{
                        width: '40px',
                        height: '22px',
                        borderRadius: '100px',
                        background: encryptEnabled ? '#4f46e5' : '#cbd5e1',
                        position: 'relative',
                        transition: 'background 0.2s',
                        opacity: !isFreighter ? 0.45 : 1,
                      }}
                    >
                      <div
                        style={{
                          position: 'absolute',
                          top: '3px',
                          left: encryptEnabled ? '21px' : '3px',
                          width: '16px',
                          height: '16px',
                          borderRadius: '50%',
                          background: '#ffffff',
                          boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                          transition: 'left 0.2s',
                        }}
                      />
                    </div>
                  </label>
                </div>
                {previewHash && !encryptEnabled && (
                  <div
                    style={{
                      marginTop: '8px',
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0',
                      borderRadius: '8px',
                      padding: '8px 12px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      fontSize: '11.5px',
                      color: '#475569',
                    }}
                  >
                    <Hash size={13} color="#6366f1" />
                    <span style={{ fontWeight: '600' }}>SHA-256 Hash:</span>
                    <span
                      style={{
                        fontFamily: 'monospace',
                        fontWeight: '700',
                        wordBreak: 'break-all',
                        color: '#0f172a',
                      }}
                    >
                      0x{previewHash}
                    </span>
                  </div>
                )}
                {encryptEnabled && values.terms && values.terms.trim().length > 0 && (
                  <div
                    style={{
                      marginTop: '8px',
                      background: '#eef2ff',
                      border: '1px solid #a5b4fc',
                      borderRadius: '8px',
                      padding: '8px 12px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      fontSize: '11.5px',
                      color: '#3730a3',
                    }}
                  >
                    <Lock size={13} color="#4f46e5" />
                    <span style={{ fontWeight: '600' }}>On-chain hash:</span>
                    <span style={{ fontWeight: '600', color: '#6366f1', fontStyle: 'italic' }}>
                      SHA-256(ciphertext) — computed after signing
                    </span>
                  </div>
                )}
              </div>
            )}

            {step === 2 && (
              <>
                <div className="form-group">
                  <label
                    className="form-label"
                    htmlFor="wizard-dueat"
                    style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
                  >
                    <Calendar size={14} color="#6366f1" /> Due Date
                  </label>
                  <input
                    type="datetime-local"
                    className={`form-input ${errors.dueAt ? 'has-error' : ''}`}
                    id="wizard-dueat"
                    disabled={submitting}
                    {...register('dueAt')}
                  />
                  {errors.dueAt ? (
                    <div className="form-error">{errors.dueAt.message}</div>
                  ) : (
                    <div className="form-hint">
                      Choose a future time in your local timezone. The exact timezone is shown below; the chain stores a UTC Unix timestamp.
                    </div>
                  )}
                </div>

                <div className="wizard-review">
                  <div className="wizard-review-title">Review Details</div>
                  <div className="detail-panel">
                    <div className="detail-row">
                      <span className="detail-key">Counterparty</span>
                      <span className="detail-val mono">
                        {values.counterparty ? <UserProfile address={values.counterparty} /> : '—'}
                      </span>
                    </div>
                    <div className="detail-row">
                      <span className="detail-key">Terms</span>
                      <span className="detail-val">{values.terms || '—'}</span>
                    </div>
                    <div className="detail-row">
                      <span className="detail-key">Due Date</span>
                      <span className="detail-val">
                        {values.dueAt && parseLocalDateTime(values.dueAt) ? formatDeadline(parseLocalDateTime(values.dueAt)!) : '—'}
                      </span>
                    </div>
                    <div className="detail-row">
                      <span className="detail-key">Unix Ts</span>
                      <span className="detail-val mono">{dueAtUnix ?? '—'}</span>
                    </div>
                    <div className="detail-row">
                      <span className="detail-key">Dispute &amp; Refund</span>
                      <span className="detail-val">
                        7-day dispute window · Mutual cancellation requires both parties · Resolver
                        allocations restricted to agreed buyer/seller
                      </span>
                    </div>
                  </div>
                </div>
              </>
            )}

            {/* In-Flight Progress Banner */}
            {statusMessage && (
              <div
                style={{
                  marginTop: '16px',
                  background: '#eff6ff',
                  border: '1px solid #bfdbfe',
                  borderRadius: '10px',
                  padding: '12px 14px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  color: '#1d4ed8',
                  fontSize: '12.5px',
                  fontWeight: '600',
                }}
              >
                <Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} />
                <span>{statusMessage}</span>
              </div>
            )}

            <div className="wizard-nav" style={{ marginTop: '20px' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleBack}
                disabled={step === 0 || submitting}
              >
                Back
              </button>

              {isLastStep ? (
                <button
                  id="wizard-submit-btn"
                  type="button"
                  className="btn btn-primary"
                  style={{ flex: '1' }}
                  onClick={handleFinalSubmit}
                  disabled={submitting || isSameAddress}
                >
                  {submitting ? (
                    <>
                      <Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} />
                      <span className="btn-text">Submitting to Soroban...</span>
                    </>
                  ) : (
                    <span className="btn-text">Continue</span>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flex: '1' }}
                  onClick={handleNext}
                >
                  Continue
                  <svg
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M3 8h10M9 4l4 4-4 4" />
                  </svg>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      </div><aside className="studio-companion">
        <div className="studio-companion-art" aria-hidden="true"><span/><span/><i>✳</i></div>
        <span className="studio-eyebrow">YOUR COMMITMENT</span>
        <h2>Build a clear agreement.</h2>
        <p>Set the counterparty, define your terms, and review the details before signing.</p>
        <div className="studio-outline"><span className="studio-eyebrow">CURRENT STEP</span><div><span>Stage</span><strong>{STEPS[step].title}</strong></div></div>
        <div className="studio-testnet-note"><span/> Stellar Testnet</div>
      </aside></div>
      {/* EncryptionConsentModal portal — rendered outside the wizard card */}
      {showEncryptModal && connectedAddress && values.counterparty && (
        <EncryptionConsentModal
          onConfirm={handleEncryptModalConfirm}
          onCancel={handleEncryptModalCancel}
          issuerAddress={connectedAddress}
          counterpartyAddress={values.counterparty}
          isFreighter={isFreighter}
        />
      )}

      <SimulationPreviewModal
        isOpen={showSimModal}
        preview={simulationPreview}
        details={(() => {
          const passphrase =
            previewSnapshot?.networkPassphrase ??
            publicEnv.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE ??
            'Test SDF Network ; September 2015';
          const network =
            passphrase === 'Test SDF Network ; September 2015'
              ? { label: 'Stellar Testnet', warning: 'Stellar Testnet: no mainnet funds will move.', blocked: undefined }
              : passphrase === 'Public Global Stellar Network ; September 2015'
                ? { label: 'Stellar Mainnet', warning: 'Stellar Mainnet: real funds will move for the network fee.', blocked: undefined }
                : passphrase === 'Standalone Network ; February 2017'
                  ? { label: 'Stellar Standalone (local)', warning: 'Local standalone network: no mainnet funds will move.', blocked: undefined }
                  : {
                      label: 'Unsupported network',
                      warning: 'The configured network is not recognized, so this cannot be approved.',
                      blocked: 'Unsupported network configuration.',
                    };
          return {
            signerAddress: previewSnapshot?.signerAddress ?? connectedAddress ?? null,
            networkLabel: network.label,
            destinationLabel: 'Counterparty',
            destination: previewSnapshot?.counterparty ?? values.counterparty ?? null,
            tokenLabel: 'No token transfer',
            amountLabel: 'No funds move in this action (network fee only)',
            warnings: [network.warning, 'Creating a pact records its terms hash on-chain.'],
            blockedReason: network.blocked,
          };
        })()}
        onConfirm={() => {
          if (modalResolverRef.current) {
            modalResolverRef.current.resolve();
            modalResolverRef.current = null;
          }
          setShowSimModal(false);
        }}
        onCancel={() => {
          if (modalResolverRef.current) {
            modalResolverRef.current.reject(new Error('User cancelled preflight.'));
            modalResolverRef.current = null;
          }
          setShowSimModal(false);
        }}
      />

      {/* ── Soroban XDR Error Modal ── */}
      {xdrError && (
        <SorobanErrorModal
          error={xdrError}
          diagnosticEventBlobs={xdrError.diagnosticEventBlobs}
          attemptedFunction={xdrError.attemptedFunction ?? undefined}
          onDismiss={() => {
            setXdrError(null);
            setSubmitting(false);
            setStatusMessage(null);
          }}
          onRetry={
            isConnected && isLastStep
              ? () => {
                  setXdrError(null);
                  handleFinalSubmit();
                }
              : undefined
          }
        />
      )}
    </div>
  );
}
