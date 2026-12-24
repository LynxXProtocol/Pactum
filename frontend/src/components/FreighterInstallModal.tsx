import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Wallet, ArrowUpRight, X, Download, KeyRound, Check } from 'lucide-react';
import './FreighterInstallModal.css';

export interface FreighterInstallModalProps {
  error: string | null;
  onDismiss: () => void;
}

export const FreighterInstallModal: React.FC<FreighterInstallModalProps> = ({
  error,
  onDismiss,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  useEffect(() => {
    if (!error) return;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismissRef.current();
      if (event.key !== 'Tab') return;
      const controls = dialogRef.current?.querySelectorAll<HTMLElement>('button, a[href]');
      if (!controls?.length) return;
      const first = controls[0],
        last = controls[controls.length - 1];
      if (
        event.shiftKey &&
        (document.activeElement === first || document.activeElement === dialogRef.current)
      ) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', keydown);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', keydown);
      previous?.focus();
    };
  }, [error]);
  if (!error) return null;
  return createPortal(
    <div
      className="freighter-overlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) onDismiss();
      }}
    >
      <div
        className="freighter-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="freighter-title"
        aria-describedby="freighter-description"
        tabIndex={-1}
        ref={dialogRef}
      >
        <header>
          <span>
            ✳ <span>PACTUM / GET CONNECTED</span>
          </span>
          <button onClick={onDismiss} aria-label="Close installation guide">
            <X size={16} />
          </button>
        </header>
        <div className="freighter-art" aria-hidden="true">
          <span />
          <span />
          <div>
            <Wallet size={33} strokeWidth={1.2} />
          </div>
          <i>
            <Check size={13} />
          </i>
        </div>
        <div className="freighter-intro">
          <span className="freighter-eyebrow">ONE SMALL STEP BEFORE YOU BEGIN</span>
          <h2 id="freighter-title">
            Your wallet.
            <br />
            Your next beginning.
          </h2>
          <p id="freighter-description">
            Freighter wasn’t detected in this browser.
            <br />
            Add the extension to connect your Stellar account.
          </p>
        </div>
        <ol className="freighter-steps">
          <li>
            <span className="freighter-step-icon">
              <Download size={17} />
            </span>
            <div>
              <strong>Add Freighter</strong>
              <p>Get the extension from the official website.</p>
            </div>
            <span className="freighter-step-number">01</span>
          </li>
          <li>
            <span className="freighter-step-icon">
              <KeyRound size={17} />
            </span>
            <div>
              <strong>Set up your wallet</strong>
              <p>Create an account or use an existing wallet.</p>
            </div>
            <span className="freighter-step-number">02</span>
          </li>
          <li>
            <span className="freighter-step-icon">
              <Wallet size={17} />
            </span>
            <div>
              <strong>Come back and connect</strong>
              <p>Return to Pactum and choose Freighter again.</p>
            </div>
            <span className="freighter-step-number">03</span>
          </li>
        </ol>
        <a
          className="freighter-install"
          href="https://www.freighter.app/"
          target="_blank"
          rel="noopener noreferrer"
        >
          Get Freighter <ArrowUpRight size={17} />
        </a>
        <span className="freighter-destination">Opens freighter.app in a new tab</span>
        <button className="freighter-dismiss" onClick={onDismiss}>
          I’ll do this later
        </button>
      </div>
    </div>,
    document.body,
  );
};
export default FreighterInstallModal;
