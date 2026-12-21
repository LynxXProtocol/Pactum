# Manual Testing Guide — Stuck Payment Guidance

This guide provides step-by-step walkthroughs for testing the stuck payment guidance system across all five failure scenarios.

## Test Environment Setup

Before testing, ensure:

1. Frontend dev server is running: `npm run dev`
2. Components are mounted in your view (see INTEGRATION_GUIDE.md)
3. Example data is loaded (use EXAMPLE_COMMITMENTS from CommitmentWithGuidance.example.tsx)
4. Browser DevTools console is available for logging

## Test Fixtures

The system is designed to handle five core failure scenarios, each testable independently:

### Fixture 1: Stuck Payment (Buyer Eligible for Escalation)

**Setup:**
- Commitment status: Pending
- Due date: 1 day ago (passed)
- User role: Buyer
- Escalation eligibility: `eligible`
- Overdue seconds: 86400

**Expected UI:**
1. Status badge shows "Stuck — Escalation available" in red
2. Full card shows "Payment is stuck and eligible for escalation"
3. Body explains escalation options
4. Two action buttons visible: "Request Refund" and "Escalate Dispute"
5. Help link points to `/help/stuck-payment-escalation`

**Manual Walkthrough:**

```
1. Navigate to commitment detail page
2. Verify red warning badge with "Stuck — Escalation available"
3. Read full guidance card:
   - Headline: "Payment is stuck and eligible for escalation"
   - Body explains why (deadline passed, no approval)
4. Click "Request Refund" button
   - Should show remedy selection modal
   - "Full Refund" card should be highlighted
   - Description: "Request an immediate refund..."
   - Implications listed clearly
   - Timeline: "Settles within 24 hours"
   - Continue button enabled
5. Click "Continue"
   - Should transition to confirmation screen
   - Selected remedy summary displayed
   - Key implications shown as checklist
   - Reasoning textarea visible
   - "Confirm Request Refund" button ready
6. Type reasoning: "Seller did not meet delivery deadline"
7. Click "Confirm Request Refund"
   - Should show loading state
   - Form should disable during submission
   - After submission: success message (or error handling)
8. Click "Back" on remedy selection
   - Should return to commitment detail
   - Card still shows same state
9. Click "Escalate Dispute" button
   - Should show dispute option highlighted
   - Implications different (mention arbitration, freeze, timeline)
   - Warning: "Dispute Takes Time" banner
   - States funds remain escrowed during review
10. Click "Continue" then "Confirm Escalate Dispute"
    - Similar submission flow
    - Should submit dispute instead of refund
```

**Verification Checklist:**
- [ ] Red status badge displays correctly
- [ ] Full guidance card shows all text (not color-only status)
- [ ] Both refund and dispute buttons present
- [ ] Remedy selection shows correct details for each option
- [ ] Confirmation screen shows implications checklist
- [ ] Reasoning textarea accepts input and shows character count
- [ ] Dispute warning appears for dispute remedy only
- [ ] Submit button shows loading state
- [ ] Back button returns to previous screen
- [ ] Help link is correct URL

---

### Fixture 2: Dispute Frozen (Escalation Blocked)

**Setup:**
- Commitment status: Pending
- Due date: 1 day ago (passed)
- User role: Buyer
- Escalation eligibility: `frozen`
- Overdue seconds: 86400

**Expected UI:**
1. Status badge shows "Dispute in progress" (purple lock icon)
2. Full card shows "Dispute is in progress"
3. Body explains dispute freeze and resolution process
4. No "Request Refund" or "Escalate Dispute" buttons
5. Only "View dispute status" and help link
6. Help link points to `/help/dispute-resolution`

**Manual Walkthrough:**

```
1. Navigate to commitment detail page
2. Verify purple status badge with "Dispute in progress"
3. Read guidance card:
   - Headline: "Dispute is in progress"
   - Body: mentions frozen pending resolution
   - States: cannot escalate until resolved
4. Verify no refund or dispute buttons present
   - Only "Details" button (or similar)
5. Click help link
   - Should open `/help/dispute-resolution`
   - Should explain dispute workflow and arbitration
6. Verify no way to escalate further
   - User is blocked from additional actions
```

**Verification Checklist:**
- [ ] Purple lock icon shows (not color-only)
- [ ] "Dispute in progress" text is clear
- [ ] No escalation buttons present
- [ ] Help link is correct
- [ ] Status is immediately clear without reading color

---

### Fixture 3: Delivery Awaiting Approval (Not Yet Stuck)

**Setup:**
- Commitment status: Pending
- Due date: Tomorrow (not yet passed)
- User role: Buyer
- Escalation eligibility: `not_due`
- Overdue seconds: 0

**Expected UI:**
1. Status badge shows neutral color with "Pending"
2. Full card shows "Payment is on track (due in 1 day)"
3. Body explains delivery is still being awaited/reviewed
4. No escalation buttons (not yet eligible)
5. Only "View details" and help link
6. Help link points to `/help/commitment-timeline`

**Manual Walkthrough:**

```
1. Navigate to commitment detail page
2. Verify neutral status badge (not red or green)
3. Read guidance card:
   - Headline: mentions "on track" and days remaining
   - Body: explains no action needed yet
   - Countdown timer clear
4. Verify no escalation buttons
   - Only informational buttons
5. Verify deadline is approaching message is present
   - Shows "due in 1 day" (or N days)
6. Click help link
   - Should explain deadline and when escalation opens
```

**Verification Checklist:**
- [ ] Neutral status badge (not red warning)
- [ ] Text shows days until deadline
- [ ] No escalation buttons
- [ ] Guidance is informational (not urgent)
- [ ] Help link correct

---

### Fixture 4: Payment Settled (Too Late to Escalate)

**Setup:**
- Commitment status: Fulfilled
- Due date: 3 days ago (past)
- User role: Buyer
- Escalation eligibility: `settled`

**Expected UI:**
1. Status badge shows "Settled" (gray/neutral)
2. Full card shows "Payment is settled"
3. Body explains commitment is closed/refunded/cancelled
4. No escalation buttons
5. Help link points to `/help/settled-commitments`

**Manual Walkthrough:**

```
1. Navigate to commitment detail page
2. Verify gray status badge "Settled"
3. Read guidance card:
   - Headline: "Payment is settled"
   - Body: terminal state, no further escalation
4. Verify no escalation buttons
5. Click help link
   - Should explain settlement outcomes
   - States no further action possible
```

**Verification Checklist:**
- [ ] Status shows "Settled"
- [ ] Text explains terminal state
- [ ] No escalation options
- [ ] Help link correct

---

### Fixture 5: Invalid Deadline (Unrecoverable Error)

**Setup:**
- Commitment status: Pending
- Due date: -1 (invalid timestamp)
- User role: Buyer
- Escalation eligibility: `invalid_due_time`

**Expected UI:**
1. Status badge shows error state
2. Full card shows "Commitment timeline is invalid"
3. Body recommends contacting support
4. No escalation buttons
5. Help link points to `/help/support`

**Manual Walkthrough:**

```
1. Navigate to commitment detail page
2. Verify error status badge
3. Read guidance card:
   - Headline: mentions invalid/corrupted timeline
   - Body: recommends support contact
4. Verify no escalation buttons
5. Click help link
   - Should direct to support contact page
```

**Verification Checklist:**
- [ ] Error state clearly indicated
- [ ] Text is clear about support needed
- [ ] No escalation options
- [ ] Help link to support is correct

---

## Cross-Cutting Test Scenarios

### Test: Responsive Layout (Mobile/Narrow Screen)

**Setup:** Resize browser to mobile width (375px)

**Expected:**
- Guidance card text wraps correctly
- Buttons stack vertically if needed
- Modals scale to screen width
- Touch targets remain at least 44px × 44px
- Text remains readable

**Walkthrough:**
1. Open commitment detail on mobile size
2. Verify text is readable (no overflow)
3. Verify buttons are touchable
4. Verify modal fits on screen
5. Test on tablet size (768px)

**Verification:**
- [ ] No horizontal scroll
- [ ] Touch targets adequate
- [ ] Text readable
- [ ] Modal not truncated

---

### Test: Empty/Loading States

**Setup:** Simulate data loading

**Expected:**
- Skeleton placeholders appear while loading
- Once data loads, guidance card appears
- No flash of wrong content

**Walkthrough:**
1. Add `isLoading={true}` to component
2. Verify skeleton shows
3. Wait for data
4. Verify content appears

---

### Test: Seller Role (No Escalation Actions)

**Setup:** Set `userRole: 'seller'`

**Expected:**
- Status badge still shows
- Guidance text still visible
- Refund and Dispute buttons NOT present
- Only informational buttons

**Walkthrough:**
1. Set commitment `userRole` to `'seller'`
2. Verify guidance card shows
3. Verify no escalation buttons
4. Verify text is still readable

---

### Test: Narrow Screen Modal

**Setup:** Show remedy selection modal on narrow screen

**Expected:**
- Modal fits on screen
- Text wraps properly
- Buttons stack vertically if needed
- Scroll available if needed

**Walkthrough:**
1. Click "Request Refund" on mobile width
2. Modal appears
3. Verify text readable
4. Verify buttons accessible
5. Try scrolling to see all content

---

## Test: Help Links and Documentation

**Setup:** Test all help URL mappings

**Expected:**
- Each help link goes to correct documentation path
- Documentation pages exist (or will exist)
- Links are not color-only (should be `<a>` tags)

**Walkthrough:**
1. For each guidance card shown:
   - Verify "Learn more" link is present
   - Verify link URL is correct
   - Verify link is keyboard accessible (Tab key)

**URLs to verify:**
- Stuck payment: `/help/stuck-payment-escalation`
- Not due: `/help/commitment-timeline`
- Delivered: `/help/commitment-approved`
- Not funded: `/help/escrow-funding`
- Settled: `/help/settled-commitments`
- Frozen: `/help/dispute-resolution`
- Invalid: `/help/support`

---

## Test: Keyboard Navigation

**Setup:** Use only keyboard (Tab, Enter, Arrow keys)

**Expected:**
- All buttons focusable via Tab
- All links focusable
- Enter/Space activates buttons
- Modals can be closed with Escape
- Focus visible on all interactive elements

**Walkthrough:**
1. Tab through guidance card
2. Verify Tab order is logical
3. Press Enter on "Request Refund" button
4. Modal appears
5. Tab through modal buttons
6. Press Enter on "Continue"
7. Tab through confirmation
8. Press Escape to close
9. Verify focus returns to button

**Verification:**
- [ ] Tab order logical
- [ ] All elements focusable
- [ ] Enter activates buttons
- [ ] Escape closes modal
- [ ] Focus visible

---

## Test: Compact Mode vs Full Card

**Setup:** Test both `compact={true}` and `compact={false}`

**Expected Compact (`compact={true}`):**
- Inline badge display
- Status label + icon only
- No action buttons
- Used in lists

**Expected Full (`compact={false}`):**
- Full card with padding
- Headline, body, implications
- Action buttons visible
- Used in detail views

**Walkthrough:**
1. In list view, verify compact badge
2. Click to open detail view
3. Verify full card shown
4. Compare layouts

---

## Test: Status Colors Are Not Alone

**Requirement:** Color is never the only way to communicate status (WCAG requirement)

**Walkthrough:**
1. For each guidance card:
   - Verify status text is present (not just icon/color)
   - Verify headline describes state
   - Verify body explains reason
2. Verify "Stuck — Escalation available" text shown (not just red)
3. Verify "Dispute in progress" text shown (not just purple)

**Verification:**
- [ ] No color-only indicators
- [ ] All status has text label
- [ ] Text readable without color

---

## Browser Compatibility

Test on:
- Chrome 90+
- Firefox 88+
- Safari 14+
- Edge 90+

**Walkthrough for each browser:**
1. Open commitment detail
2. Verify guidance card renders
3. Click remedy buttons
4. Try modal flow
5. Test keyboard navigation

---

## Performance Testing

**Setup:** Open DevTools > Performance tab

**Expected:**
- Component renders in <100ms
- Modal transition smooth (60fps)
- No layout shifts
- No console warnings

**Walkthrough:**
1. Record performance while opening commitment detail
2. Verify no long tasks
3. Click remedy button and record transition
4. Verify modal appears without jank
5. Check console for errors/warnings

---

## Test Data

Use the example commitments provided in CommitmentWithGuidance.example.tsx:

```typescript
const EXAMPLE_COMMITMENTS: CommitmentWithAssessment[] = [
  // pact-eligible: stuck, eligible for escalation
  // pact-frozen: dispute in progress
  // pact-on-track: not yet due
  // pact-approved: already delivered
  // pact-settled: terminal state
];
```

Or create custom fixtures by modifying:
- `dueAt` (unix timestamp in seconds)
- `escalationEligibility` (one of the 7 states)
- `userRole` ('buyer', 'seller', or 'other')
- `status` ('Pending', 'Fulfilled', 'Late', 'Breached', 'Disputed')

---

## Common Issues to Check

1. **Status not visible at narrow screen?**
   - Check responsive layout
   - Verify no overflow
   - Test on actual mobile device

2. **Help links 404?**
   - Verify documentation pages are created
   - Check URL paths in helpContext.ts
   - Update paths if documentation location differs

3. **Modal doesn't close?**
   - Verify onCancel callback wired
   - Check if Escape handler present
   - Test close button (×)

4. **Buttons not clickable on mobile?**
   - Check touch target size (44px min)
   - Verify no pointer-events: none
   - Test on actual device

5. **Text too small to read?**
   - Check font sizes
   - Test on retina display
   - Verify zoom still readable

---

## Test Checklist Summary

- [ ] Fixture 1 (Stuck) tested and working
- [ ] Fixture 2 (Frozen) tested and working
- [ ] Fixture 3 (Not due) tested and working
- [ ] Fixture 4 (Settled) tested and working
- [ ] Fixture 5 (Invalid) tested and working
- [ ] Responsive layout works
- [ ] Keyboard navigation works
- [ ] Help links correct
- [ ] No color-only indicators
- [ ] Browser compatibility verified
- [ ] Performance acceptable
- [ ] No console errors
- [ ] Touch targets adequate
- [ ] Text readable
- [ ] Modals work
- [ ] Loading states handled
- [ ] Error cases handled

---

## Reporting Issues

When reporting test failures, include:

1. **Fixture:** Which of the 5 scenarios (stuck, frozen, etc.)
2. **Browser/Device:** Chrome, Safari, mobile, etc.
3. **Steps to reproduce:** Exact clicks/actions
4. **Expected vs actual:** What should happen vs what did
5. **Screenshots/video:** Visual evidence if possible
6. **Console errors:** Any JavaScript errors

Example:
```
Fixture: Stuck Payment
Browser: Chrome 95 on macOS 12
Steps:
  1. Open commitment detail for pact-eligible
  2. Click "Request Refund" button
  3. Click "Continue" on remedy selection
Expected: Transition to confirmation screen
Actual: Modal closes and nothing happens
Console: Uncaught TypeError: onSelectRemedy is not a function
```

---

## Success Criteria

Testing is complete when:

1. ✅ All 5 fixtures render without errors
2. ✅ Guidance text is clear and accurate
3. ✅ Buttons are functional
4. ✅ Modals open/close properly
5. ✅ Remedy selection flow works end-to-end
6. ✅ Help links are correct
7. ✅ No color-only status indicators
8. ✅ Responsive on mobile and desktop
9. ✅ Keyboard accessible
10. ✅ No console errors
11. ✅ Performance acceptable (<100ms render)
12. ✅ Works in target browsers
