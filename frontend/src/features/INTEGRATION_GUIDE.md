# Stuck Payment Guidance — Integration Guide

This guide explains how to integrate the stuck payment guidance components into the Reputation Dashboard and other commitment views.

## Overview

The stuck payment guidance system consists of three layers:

1. **StuckPaymentGuidance** — Displays contextual status and recovery options for a single commitment
2. **EscalationRemedy** — Guides the user through selecting and confirming a remedy (refund or dispute)
3. **helpContext** — Maps settlement errors to actionable help content and recovery steps

## Components

### StuckPaymentGuidance

Displays the payment status and available actions for a commitment.

```tsx
import { StuckPaymentGuidance, type CommitmentWithAssessment } from '@/features';

const commitment: CommitmentWithAssessment = {
  id: 'pact-001',
  issuer: 'GSELLER123',
  counterparty: 'GBUYER456',
  dueAt: Math.floor(Date.now() / 1000) - 86400, // 1 day ago
  status: 'Pending',
  userRole: 'buyer',
  escalationEligibility: 'eligible',
  overdueSeconds: 86400,
};

export function CommitmentRow({ commitment }) {
  const [showEscalation, setShowEscalation] = useState(false);

  return (
    <>
      <StuckPaymentGuidance
        commitment={commitment}
        onEscalateRefund={() => setShowEscalation(true)}
        onEscalateDispute={() => setShowEscalation(true)}
        onViewDetails={() => navigate(`/commitments/${commitment.id}`)}
        compact={true} // Use compact badge mode in lists
      />
      
      {showEscalation && (
        <EscalationModal commitment={commitment} onClose={() => setShowEscalation(false)} />
      )}
    </>
  );
}
```

**Props:**
- `commitment: CommitmentWithAssessment` — The commitment to display (see types below)
- `onEscalateRefund?: () => void` — Called when user clicks "Request Refund"
- `onEscalateDispute?: () => void` — Called when user clicks "Escalate Dispute"
- `onViewDetails?: () => void` — Called when user clicks "Details"
- `compact?: boolean` — Render as inline badge (default: false, renders full card)

**Escalation Eligibility States:**
- `eligible` — Deadline passed, no approval; buyer can refund or dispute
- `not_due` — Deadline hasn't passed yet
- `delivered` — Buyer approved the latest delivery
- `not_funded` — Escrow not yet funded
- `settled` — Commitment is closed/refunded/cancelled
- `frozen` — Dispute in progress
- `invalid_due_time` — Deadline calculation error

### EscalationRemedy

Two-screen modal for selecting a remedy and providing reasoning.

```tsx
import { EscalationRemedy } from '@/features';

export function EscalationModal({ commitment, onClose }) {
  const handleSelectRemedy = async (remedy: 'refund' | 'dispute', reasoning: string) => {
    // Call your API to submit the escalation
    await api.escalate(commitment.id, remedy, reasoning);
    
    // Show success message, refresh data, close modal
    onClose();
  };

  return (
    <div style={{ fixed: 'position', inset: 0, background: 'rgba(0,0,0,0.5)' }}>
      <EscalationRemedy
        pactId={commitment.id}
        onSelectRemedy={handleSelectRemedy}
        onCancel={onClose}
        availableRemedies={['refund', 'dispute']} // Both available
      />
    </div>
  );
}
```

**Props:**
- `pactId: string` — Commitment ID (for context)
- `onSelectRemedy: (remedy, reasoning) => void` — Called when user confirms selection
- `onCancel: () => void` — Called when user cancels
- `availableRemedies?: ('refund' | 'dispute')[]` — Filter which remedies to show (default: both)

### helpContext

Maps errors and states to actionable help content.

```tsx
import { getErrorHelp, getEscalationHelp, type SettlementErrorCode } from '@/features';

// Get help for a settlement error
const errorCode: SettlementErrorCode = 'DEADLINE_NOT_ELAPSED';
const help = getErrorHelp(errorCode);

console.log(help.headline);  // "Deadline has not passed yet"
console.log(help.problem);   // Explanation of what went wrong
console.log(help.steps);     // Array of recovery steps
console.log(help.docUrl);    // Link to documentation

// Get help for an escalation state
const help = getEscalationHelp('eligible');
console.log(help.headline);  // "You are eligible to escalate..."
```

## Integration Patterns

### Pattern 1: Display in Commitment List

Add status badge to each commitment row showing whether escalation is available:

```tsx
commitments.map((commitment) => (
  <div key={commitment.id}>
    <div>Commitment #{commitment.id}</div>
    <div>
      <StuckPaymentGuidance
        commitment={commitment}
        compact={true}
        onEscalateRefund={() => handleEscalate(commitment, 'refund')}
        onEscalateDispute={() => handleEscalate(commitment, 'dispute')}
      />
    </div>
  </div>
))
```

### Pattern 2: Display in Commitment Detail View

Show full guidance card when viewing a commitment detail:

```tsx
export function CommitmentDetail({ id }) {
  const [commitment, setCommitment] = useState<CommitmentWithAssessment | null>(null);

  return (
    <>
      <StuckPaymentGuidance
        commitment={commitment}
        onEscalateRefund={() => setShowRemedy(true)}
        onEscalateDispute={() => setShowRemedy(true)}
        onViewDetails={() => {}} // Already viewing details
      />

      {showRemedy && (
        <EscalationRemedy
          pactId={commitment.id}
          onSelectRemedy={(remedy, reasoning) => submitEscalation(remedy, reasoning)}
          onCancel={() => setShowRemedy(false)}
        />
      )}
    </>
  );
}
```

### Pattern 3: Error Recovery UI

Display help when an operation fails:

```tsx
async function submitEscalation(remedy, reasoning) {
  try {
    await api.escalate(commitment.id, remedy, reasoning);
  } catch (error) {
    // Map error code to help
    const help = getErrorHelp(error.code);
    
    setErrorMessage(help.headline);
    setSuggestions(help.steps);
    setDocLink(help.docUrl);
  }
}
```

## Data Types

### CommitmentWithAssessment

```typescript
interface CommitmentWithAssessment {
  // Core commitment fields
  id: string;
  issuer: string;
  counterparty: string;
  dueAt: number; // Unix seconds
  status: 'Pending' | 'Fulfilled' | 'Late' | 'Breached' | 'Disputed';
  
  // Settlement-specific fields
  now?: number; // Current time in seconds (for testing)
  userRole?: 'buyer' | 'seller' | 'other';
  escalationEligibility?: EscalationEligibility;
  overdueSeconds?: number; // 0 if not yet due
  escalationDeadlineAt?: number; // dueAt + grace period
}
```

### EscalationEligibility

```typescript
type EscalationEligibility =
  | 'not_due'           // Deadline hasn't passed
  | 'eligible'          // Can refund or dispute now
  | 'delivered'         // Buyer approved latest delivery
  | 'not_funded'        // Escrow not funded
  | 'settled'           // Terminal state
  | 'frozen'            // Dispute in progress
  | 'invalid_due_time'; // Deadline error
```

### HelpContext

```typescript
interface HelpContext {
  headline: string;        // User-facing title
  problem: string;         // What went wrong
  steps: string[];         // Recovery steps
  docUrl: string;          // Documentation link
  suggestedAction?: string; // Next action
  actionUrl?: string;      // Link for suggested action
}
```

## Testing

All components include comprehensive test fixtures demonstrating the 5 failure scenarios:

1. **Stuck payment** — Deadline passed, no approval; buyer eligible for refund/dispute
2. **Dispute frozen** — Escalation blocked; dispute in progress
3. **Awaiting approval** — Not yet stuck; deadline approaching
4. **Payment settled** — Too late to escalate; already resolved
5. **Invalid deadline** — Unrecoverable error; requires support

Run tests with:

```bash
npm run test -- StuckPaymentGuidance.test.tsx
npm run test -- EscalationRemedy.test.tsx
npm run test -- helpContext.test.ts
```

## Migration Path

Existing dashboard code does not need changes. These components are:
- Opt-in (use where needed)
- Backward compatible (don't modify existing types)
- Self-contained (no global state)
- Testable (all deps injectable)

To add to your component:

1. Import from `@/features`
2. Pass `CommitmentWithAssessment` data (or convert from your existing types)
3. Wire up `onEscalateRefund`, `onEscalateDispute` callbacks
4. Mount `EscalationRemedy` modal when user selects an option
5. Call your API with the remedy and reasoning

## Documentation URLs

Help contexts link to these documentation pages (create as needed):

- `/help/stuck-payment-escalation` — Guide for stuck payments
- `/help/escalation-eligibility` — What makes a payment eligible
- `/help/deadline-escalation` — How deadline grace periods work
- `/help/delivery-approval` — How to approve/reject deliveries
- `/help/dispute-resolution` — Dispute workflow and timelines
- `/help/escrow-funding` — Escrow funding status and delays
- `/help/settled-commitments` — Closed and refunded commitments
- `/help/commitment-timeline` — How commitment deadlines work
- `/help/commitment-approved` — What happens after approval
- `/help/stale-revisions` — What happens when evidence changes
- `/help/revision-limits` — Delivery revision limits
- `/help/commitment-not-found` — Commitment lookup errors
- `/help/policy-mismatch` — Policy version conflicts
- `/help/supported-assets` — Which tokens are supported
- `/help/support` — Contact support

Each page should explain the situation, implications, and next steps.

## Accessibility

All components:
- Use semantic HTML (`button`, `a`, form elements)
- Include ARIA labels and roles where needed
- Support keyboard navigation
- Don't rely on color alone for status (always include text)
- Support high contrast mode

## Performance

Components are designed for performance:
- Memoized derivations (useMemo for derived state)
- No unnecessary re-renders
- Lightweight dependencies (no heavy libraries)
- Inline styles avoid CSS overhead
- No external images or fonts

## Browser Support

Tested on:
- Chrome 90+
- Firefox 88+
- Safari 14+
- Edge 90+

No polyfills required.
