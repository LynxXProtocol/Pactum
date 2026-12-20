# Payment Pacts comprehension pilot

Run moderated sessions with consenting buyer and seller participants using synthetic
agreements and public testnet or simulated funds. This study measures usability
and understanding. It cannot establish market fit.

## Session guide

1. Explain the study, obtain consent, and assign a random session ID such as P01.
   Keep contact details and consent records outside this repository.
2. Ask the participant to onboard in their role, complete the payment workflow,
   and locate and explain the dispute process. Observe without coaching.
3. Ask them to explain when funds are held and released, who pays fees and when,
   and what happens during a dispute. Score each explanation against the current
   product behavior. Record null for an unassessed task or concept.
4. Record completion, the reason for any dropout, and anonymized findings.
   Classify a blocker as preventing task completion, major as requiring help,
   and minor as a recoverable friction point. Assign a stable finding code.
5. Review blockers first with product and engineering. Re-test affected tasks
   after fixes and record the new observations separately.

## Evidence and reporting

Use the synthetic fixture as the schema example. Save only anonymized coded
observations in a JSON file with version 1 and source "observed". Do not include
wallet addresses, names, private terms, secrets, or raw interview notes.
The evaluator rejects unknown fields at every level. Remove identifying data
before creating the file; use only coded findings.
Use one record per session. Dropout reasons are confusion, technical, time, or
other. Set each task and comprehension item to true, false, or null.

```bash
node --test docs/product/payment-pacts/pilot/evaluate.test.mjs
node docs/product/payment-pacts/pilot/evaluate.mjs docs/product/payment-pacts/pilot/fixture.synthetic.json
node docs/product/payment-pacts/pilot/evaluate.mjs /path/to/anonymized-observations.json
```

The fixture is synthetic and does not constitute pilot evidence. Report counts
and denominators for each role, note unassessed items and dropouts, and include
prioritized findings. Review the report with the study owner before closing the
issue. No real participant observations have been collected in this repository.

The report includes dropout reasons by role and groups findings by severity,
task and code, ordered by severity and number of affected sessions. A session
marked completed means the session ended, and individual task results describe
whether tasks succeeded. A report remains `insufficient_evidence` until each
role has at least one observation for every task and concept. This coverage
check does not establish sample adequacy or validate that observations are real.
