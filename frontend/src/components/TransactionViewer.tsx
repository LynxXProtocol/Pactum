import { useState, type FormEvent } from 'react';
import { ExternalLink } from 'lucide-react';
import { inspectContract, inspectTransaction, isContractId, isTransactionHash } from '../lib/transactionViewer';

export default function TransactionViewer() {
  const [hash, setHash] = useState('');
  const [contractId, setContractId] = useState('');
  const [contract, setContract] = useState<Awaited<ReturnType<typeof inspectContract>> | null>(null);
  const [contractError, setContractError] = useState('');
  const [checkingContract, setCheckingContract] = useState(false);

  async function lookupContract(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setContract(null);
    setContractError('');
    if (!isContractId(contractId.trim())) {
      setContractError('Enter a valid Stellar contract ID beginning with C.');
      return;
    }
    setCheckingContract(true);
    try {
      setContract(await inspectContract(contractId.trim()));
    } catch {
      setContractError('Unable to verify the contract on the configured Testnet RPC. Check the connection and try again.');
    } finally {
      setCheckingContract(false);
    }
  }
  const [result, setResult] = useState<Awaited<ReturnType<typeof inspectTransaction>> | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = hash.trim();
    setResult(null);
    setError('');
    if (!isTransactionHash(value)) {
      setError('Enter a 64-character hexadecimal transaction hash.');
      return;
    }
    setLoading(true);
    try {
      setResult(await inspectTransaction(value));
    } catch {
      setError('Unable to verify this transaction on the configured Testnet RPC. Check the network connection and try again.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="page active" aria-labelledby="transaction-viewer-title">
      <div className="section-header">
        <div>
          <h1 className="section-title" id="transaction-viewer-title">Transaction Viewer</h1>
          <p className="section-sub">Inspect Stellar Testnet contracts and transactions directly from RPC.</p>
        </div>
      </div>
      <div className="card">
        <div className="card-header"><h2 className="card-title">Contract lookup</h2></div>
        <div className="card-body">
          <form onSubmit={lookupContract}>
            <label htmlFor="contract-id">Contract ID</label>
            <input id="contract-id" className="form-input" value={contractId} onChange={(event) => { setContractId(event.target.value); setContract(null); }} placeholder="Paste a C… contract ID" autoComplete="off" spellCheck={false} />
            <button className="btn btn-primary" type="submit" disabled={checkingContract}>{checkingContract ? 'Checking…' : 'Inspect contract'}</button>
          </form>
          {contractError && <p role="alert">{contractError}</p>}
          {contract && <div style={{ overflowWrap: 'anywhere' }}>
            <p><strong>Ledger status</strong> · {contract.found ? 'Contract instance found' : 'Instance not found'}</p>
            <p><strong>Ledger</strong> · {contract.ledger}</p>
            {contract.found && <>
              <p><strong>Executable</strong> · {contract.executable}</p>
              {contract.wasmHash && <p><strong>WASM hash</strong> · {contract.wasmHash}</p>}
              {contract.liveUntilLedger != null && <p><strong>Live until ledger</strong> · {contract.liveUntilLedger}</p>}
            </>}
            <a href={'https://stellar.expert/explorer/testnet/contract/' + contractId.trim()} target="_blank" rel="noreferrer">View on Stellar Expert <ExternalLink size={14} aria-hidden="true" /></a>
          </div>}
        </div>
      </div>
      <div className="card">
        <div className="card-body">
          <form onSubmit={lookup}>
            <label htmlFor="transaction-hash">Transaction hash</label>
            <input id="transaction-hash" className="form-input" value={hash} onChange={(event) => setHash(event.target.value)} placeholder="Paste a Stellar transaction hash" autoComplete="off" spellCheck={false} />
            <button className="btn btn-primary" type="submit" disabled={loading}>{loading ? 'Checking…' : 'Inspect transaction'}</button>
          </form>
          {error && <p role="alert">{error}</p>}
        </div>
      </div>
      {result && <div className="card">
        <div className="card-header"><h2 className="card-title">Transaction result</h2></div>
        <div className="card-body" style={{ overflowWrap: 'anywhere' }}>
          <p><strong>Status</strong> · {result.status}</p>
          {result.status === 'NOT_FOUND' ? <p>The RPC did not find this hash in its retained ledger history (oldest ledger {result.oldestLedger}). Try Stellar Expert for older transactions.</p> : <>
            <p><strong>Hash</strong> · {result.hash}</p>
            <p><strong>Ledger</strong> · {result.ledger}</p>
            <p><strong>Time</strong> · {new Date(result.createdAt * 1000).toLocaleString()}</p>
            <p><strong>Source</strong> · {result.source}</p>
            <p><strong>Fee</strong> · {result.fee} stroops</p>
            <p><strong>Contract events</strong> · {result.contractEventCount}</p>
            <h3>Operations</h3>
            <ol>{result.operations.map((op, index) => <li key={index}>
              {op.type}
              {'contract' in op && <div>Contract {op.contract} · {op.functionName}</div>}
              {'destination' in op && <div>To {op.destination} · {op.amount} {op.asset}</div>}
              {'limit' in op && <div>Asset {op.asset} · Limit {op.limit}</div>}
            </li>)}</ol>
            <a href={'https://stellar.expert/explorer/testnet/tx/' + result.hash} target="_blank" rel="noreferrer">View on Stellar Expert <ExternalLink size={14} aria-hidden="true" /></a>
          </>}
        </div>
      </div>}
    </section>
  );
}
