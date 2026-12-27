import { useState, type CSSProperties } from 'react';
import {
  ArrowUpRight,
  ArrowRight,
  Check,
  Plus,
  ShieldCheck,
  Fingerprint,
  FileText,
  Globe,
  Code2,
  Layers,
  Menu,
  X,
} from 'lucide-react';
import './LandingPage.css';

interface LandingPageProps {
  onLaunchApp: () => void;
  onOpenDocs: () => void;
  onOpenDesign?: () => void;
  onOpenDemo?: (role: 'buyer' | 'seller') => void;
}

const stages = [
  {
    name: 'Agree',
    title: 'Good work starts with clear terms.',
    description:
      'A deliverable, a deadline, and an amount. Give both sides a shared understanding before the work begins.',
    status: 'Terms agreed',
    detail: 'Website design · 500 USDC',
    progress: 1,
  },
  {
    name: 'Fund',
    title: 'Put the payment in the plan.',
    description:
      'Follow the funding step and review the wallet request. Both parties can see where the agreement stands.',
    status: 'Funding recorded',
    detail: 'Payment pact · Stellar Testnet',
    progress: 2,
  },
  {
    name: 'Deliver',
    title: 'Keep the work moving forward.',
    description:
      'Share delivery evidence and follow progress in one place. The next step stays clear for everyone involved.',
    status: 'Delivery submitted',
    detail: 'Brand website · Ready for review',
    progress: 3,
  },
  {
    name: 'Complete',
    title: 'Close the loop. Keep the history.',
    description:
      'Review the outcome and explore payment release, dispute paths, and a history of recorded settlements.',
    status: 'Outcome recorded',
    detail: 'Completion · Settlement history',
    progress: 4,
  },
];
const faqs = [
  [
    'What is a Payment Pact?',
    'A shared agreement between a client and a contributor. It brings the terms, delivery progress, payment steps, and recorded outcome into one workflow.',
  ],
  [
    'Do I need a wallet to try it?',
    'The interactive demo works without a wallet and uses simulated agreements. Wallet-connected actions are available in the app where supported.',
  ],
  [
    'Is Pactum live on mainnet?',
    'Pactum is in active development on Stellar Testnet. The demo is simulated and non-financial. Payment and escrow integrations are still being connected and reviewed.',
  ],
  [
    'What becomes public?',
    'Recorded outcomes can support payment history. Public completion receipts are consented and designed to share selected settlement evidence without publishing private agreement terms.',
  ],
];

export default function LandingPage({
  onLaunchApp,
  onOpenDocs,
  onOpenDesign,
  onOpenDemo,
}: LandingPageProps) {
  const [stage, setStage] = useState(0);
  const [role, setRole] = useState<'buyer' | 'seller'>('buyer');
  const [menuOpen, setMenuOpen] = useState(false);
  const [tilt, setTilt] = useState({ x: 0, y: 0 });
  const demo = () => (onOpenDemo ? onOpenDemo(role) : onLaunchApp());
  const current = stages[stage];
  return (
    <div className="pact-landing">
      <header className="pl-nav">
        <a className="pl-brand" href="#" aria-label="Pactum home">
          <span className="pl-brand-mark">✳</span> pactum
        </a>
        <nav className={menuOpen ? 'pl-links is-open' : 'pl-links'} aria-label="Main navigation">
          <a href="#how-it-works" onClick={() => setMenuOpen(false)}>
            How it works
          </a>
          <a href="#built-for" onClick={() => setMenuOpen(false)}>
            Built for you
          </a>
          <button onClick={onOpenDocs}>Developers</button>
          {onOpenDesign && (
            <button
              onClick={() => {
                setMenuOpen(false);
                onOpenDesign();
              }}
            >
              Payment flows
            </button>
          )}
          <a href="#questions" onClick={() => setMenuOpen(false)}>
            FAQs
          </a>
        </nav>
        <button id="hero-launch-btn" className="pl-button pl-dark pl-nav-cta" onClick={onLaunchApp}>
          Launch app <ArrowUpRight size={15} />
        </button>
        <button
          className="pl-menu"
          aria-label="Toggle navigation"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(!menuOpen)}
        >
          {menuOpen ? <X /> : <Menu />}
        </button>
      </header>

      <main>
        <section className="pl-hero">
          <div className="pl-silk" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <div className="pl-hero-content">
            <span className="pl-release">
              <span>ON TESTNET</span> A better way to work together <ArrowUpRight size={12} />
            </span>
            <h1>
              Good work deserves
              <br />a better agreement.
            </h1>
            <p>
              Turn “trust me” into a shared plan.
              <br className="pl-mobile-break" /> Clear terms, connected payments,
              <br className="pl-desktop-break" /> and a history that moves with you.
            </p>
            <div
              className="pl-preview"
              style={{ '--tilt-x': tilt.x + 'deg', '--tilt-y': tilt.y + 'deg' } as CSSProperties}
              onPointerMove={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setTilt({
                  x: -(e.clientY - r.top - r.height / 2) / 35,
                  y: (e.clientX - r.left - r.width / 2) / 50,
                });
              }}
              onPointerLeave={() => setTilt({ x: 0, y: 0 })}
            >
              <div className="pl-preview-top">
                <span>
                  <span className="pl-tiny-mark">✳</span> YOUR NEXT GREAT COLLABORATION
                </span>
                <span className="pl-example">Example pact</span>
              </div>
              <div className="pl-preview-title">A new brand. A clear beginning.</div>
              <div className="pl-preview-meta">
                <span>Website design</span>
                <span>500 USDC</span>
                <span>14 days</span>
              </div>
              <div className="pl-preview-bottom">
                {onOpenDemo && (
                  <div className="pl-role" aria-label="Choose your demo role">
                    <button
                      className={role === 'buyer' ? 'selected' : ''}
                      onClick={() => setRole('buyer')}
                    >
                      I'm a client
                    </button>
                    <button
                      className={role === 'seller' ? 'selected' : ''}
                      onClick={() => setRole('seller')}
                    >
                      I'm a contributor
                    </button>
                  </div>
                )}
                <button
                  className="pl-square"
                  onClick={demo}
                  aria-label={onOpenDemo ? 'Explore the pact demo' : 'Open workspace'}
                >
                  <ArrowRight size={20} />
                </button>
              </div>
            </div>
            <div className="pl-hero-actions">
              <button onClick={demo}>
                {onOpenDemo ? 'Explore a pact' : 'Open workspace'} <ArrowUpRight size={14} />
              </button>
              <span>
                {onOpenDemo
                  ? 'Explore the simulated journey.'
                  : 'Connect a wallet to view your records.'}
              </span>
            </div>
          </div>
          <div className="pl-hero-foot">
            <span>Built for the way people work.</span>
            <span>
              Powered by Stellar <Globe size={13} />
            </span>
          </div>
        </section>

        <section className="pl-foundation">
          <p>Good agreements have good foundations.</p>
          <div>
            <span>
              <Globe /> Stellar
            </span>
            <span>
              <Layers /> Soroban
            </span>
            <span>
              <ShieldCheck /> Clear terms
            </span>
            <span>
              <Fingerprint /> Verifiable history
            </span>
          </div>
        </section>

        <section id="built-for" className="pl-section">
          <div className="pl-section-heading">
            <span className="pl-eyebrow">LESS FRICTION. MORE FORWARD.</span>
            <h2>
              Two sides of the table.
              <br />
              One shared understanding.
            </h2>
            <p>From the first conversation to the final delivery.</p>
          </div>
          <div className="pl-duo">
            <article className="pl-audience pl-peach">
              <div className="pl-art pl-client-art" aria-hidden="true">
                <div className="pl-mini-window">
                  <div className="pl-window-dots">
                    <i />
                    <i />
                    <i />
                  </div>
                  <span>THE NEXT STEP IS CLEAR</span>
                  <strong>
                    Your vision.
                    <br />
                    Put into motion.
                  </strong>
                  <div>
                    <Check size={13} /> Terms agreed <span>01 / 04</span>
                  </div>
                </div>
                <div className="pl-float-label">
                  <ShieldCheck size={16} /> A shared plan from day one
                </div>
              </div>
              <div className="pl-audience-copy">
                <span className="pl-eyebrow">FOR CLIENTS</span>
                <h3>Great outcomes start here.</h3>
                <p>
                  Define the work, follow its progress, and review the delivery. Bring clarity to
                  your next collaboration.
                </p>
                <button
                  className="pl-button pl-light"
                  onClick={() => (onOpenDemo ? onOpenDemo('buyer') : onLaunchApp())}
                >
                  Explore the client flow <ArrowUpRight size={15} />
                </button>
              </div>
            </article>
            <article className="pl-audience pl-lilac">
              <div className="pl-art pl-maker-art" aria-hidden="true">
                <div className="pl-paper">
                  <span>DELIVERY / 001</span>
                  <div className="pl-paper-symbol">✳</div>
                  <strong>
                    Made with care.
                    <br />
                    Ready for review.
                  </strong>
                  <span className="pl-paper-status">
                    <Check size={12} /> Delivery submitted
                  </span>
                </div>
                <div className="pl-receipt">
                  <Fingerprint size={24} />
                  <span>
                    Good work.
                    <br />
                    <strong>A lasting record.</strong>
                  </span>
                </div>
              </div>
              <div className="pl-audience-copy">
                <span className="pl-eyebrow">FOR CONTRIBUTORS</span>
                <h3>Let your work speak.</h3>
                <p>
                  Agree on expectations, share your delivery, and build a verifiable history of
                  completed payment pacts.
                </p>
                <button
                  className="pl-button pl-dark"
                  onClick={() => (onOpenDemo ? onOpenDemo('seller') : onLaunchApp())}
                >
                  Explore the contributor flow <ArrowUpRight size={15} />
                </button>
              </div>
            </article>
          </div>
        </section>

        <section id="how-it-works" className="pl-section pl-flow">
          <div className="pl-flow-art">
            <div className="pl-orbit" aria-hidden="true">
              <div />
              <div />
              <span>✳</span>
            </div>
            <div className="pl-flow-ticket">
              <div>
                <span className="pl-eyebrow">PACT / 001</span>
                <span className="pl-example">Interactive preview</span>
              </div>
              <strong>{current.status}</strong>
              <p>{current.detail}</p>
              <div className="pl-progress">
                {stages.map((s, i) => (
                  <span key={s.name} className={i < current.progress ? 'filled' : ''} />
                ))}
              </div>
            </div>
          </div>
          <div className="pl-flow-copy">
            <span className="pl-eyebrow">A LITTLE STRUCTURE. A LOT OF CLARITY.</span>
            <h2>{current.title}</h2>
            <p>{current.description}</p>
            <div className="pl-steps" aria-label="Explore the pact stages">
              {stages.map((s, i) => (
                <button
                  key={s.name}
                  onClick={() => setStage(i)}
                  aria-pressed={stage === i}
                  className={stage === i ? 'selected' : ''}
                >
                  <span>0{i + 1}</span>
                  {s.name}
                </button>
              ))}
            </div>
            <span className="pl-flow-note">
              Explore the intended journey. Demo actions use simulated data.
            </span>
          </div>
        </section>

        <section className="pl-section pl-principles">
          <div className="pl-section-heading">
            <span className="pl-eyebrow">TRUST, WITH SOMETHING TO SHOW FOR IT.</span>
            <h2>
              More clarity in the moment.
              <br />
              More history for what comes next.
            </h2>
          </div>
          <div className="pl-principle-grid">
            <article>
              <FileText />
              <h3>The details, agreed.</h3>
              <p>
                Keep the scope, amount, and deadline together so everyone knows what they are
                working toward.
              </p>
            </article>
            <article>
              <ShieldCheck />
              <h3>The next step, visible.</h3>
              <p>
                Follow delivery and review. Understand which payment or dispute action comes next.
              </p>
            </article>
            <article>
              <Fingerprint />
              <h3>The outcome, remembered.</h3>
              <p>
                Build recorded settlement history and choose what to share through consented public
                receipts.
              </p>
            </article>
          </div>
        </section>

        <section className="pl-section pl-developer">
          <div>
            <Code2 size={24} />
            <span className="pl-eyebrow">FOR THE BUILDERS BEHIND THE WORK</span>
            <h2>
              Good foundations.
              <br />
              Open possibilities.
            </h2>
            <p>
              Explore the open source code, SDK, and Stellar smart contract workflows behind Pactum.
            </p>
            <button className="pl-button pl-dark" onClick={onOpenDocs}>
              Read the docs <ArrowUpRight size={16} />
            </button>
          </div>
          <div className="pl-code">
            <div>
              <span>pactum / the idea</span>
              <span>↗</span>
            </div>
            <pre>
              <code>
                <span>// A shared plan for good work.</span>
                {'\n'}const pact = {'{'}
                {'\n'} parties: ['client', 'contributor'],{'\n'} terms: 'Clear from the start',
                {'\n'} progress: 'Visible to both sides',{'\n'} outcome: 'A record to build on'
                {'\n'}
                {'}'};
              </code>
            </pre>
            <span className="pl-code-caption">A conceptual view of a pact</span>
          </div>
        </section>

        <section id="questions" className="pl-section pl-faq">
          <div>
            <span className="pl-eyebrow">A FEW THINGS YOU MIGHT BE WONDERING</span>
            <h2>
              Before you
              <br />
              make a pact.
            </h2>
            <button onClick={onOpenDocs}>
              More in the docs <ArrowUpRight size={15} />
            </button>
          </div>
          <div>
            {faqs.map(([q, a]) => (
              <details key={q}>
                <summary>
                  {q}
                  <Plus size={18} />
                </summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="pl-final">
          <div className="pl-final-glow" aria-hidden="true" />
          <span className="pl-eyebrow">THE NEXT CHAPTER STARTS WITH AN AGREEMENT</span>
          <h2>
            Make a promise.
            <br />
            Make a pact.
          </h2>
          <button className="pl-button pl-dark" onClick={onLaunchApp}>
            Find your next beginning <ArrowUpRight size={17} />
          </button>
          <p>Explore on Stellar Testnet. Built in the open.</p>
        </section>
      </main>
      <footer className="pl-footer">
        <div>
          <a className="pl-brand" href="#">
            <span className="pl-brand-mark">✳</span> pactum
          </a>
          <p>Clear agreements. Forward together.</p>
        </div>
        <div>
          <button onClick={onOpenDocs}>
            Documentation <ArrowUpRight size={13} />
          </button>
          <a href="https://github.com/LynxXProtocol/Pactum" target="_blank" rel="noreferrer">
            GitHub <ArrowUpRight size={13} />
          </a>
          <span>© {new Date().getFullYear()} Pactum</span>
        </div>
        <p className="pl-status-note">
          Pactum is in active development. The demo is simulated and non-financial. Payment and
          escrow integrations vary by flow.
        </p>
      </footer>
    </div>
  );
}
