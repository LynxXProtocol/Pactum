import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  DAY_SECONDS,
  DISPUTE_WINDOW_SECONDS,
  FIXTURE_BUYER,
  FIXTURE_NOW,
  FIXTURE_PACTS,
  FIXTURE_SELLER,
  FLOW_SCENARIOS,
  FLOW_SCREENS,
  SCREEN_IDS_BY_ROLE,
  applyPactAction,
  buildActionRequest,
  evaluateActionGate,
  isExpired,
  resolveScenario,
  toDiagnosticEvent,
  type FlowScreen,
  type PactActionRequest,
  type PactPayload,
  type ScreenId,
} from '../../src/lib/paymentPactFlow.ts'

const BUYER_CREATE_PAYLOAD: PactPayload = {
  title: 'Fixture design sprint',
  termsSummary: 'Two concepts and one revision round for a fixture logo.',
  amount: '50.00',
  seller: FIXTURE_SELLER,
  deliverBy: FIXTURE_NOW + 5 * DAY_SECONDS,
}

function request(overrides: Partial<PactActionRequest> & Pick<PactActionRequest, 'action' | 'pact'>): PactActionRequest {
  return {
    role: 'buyer',
    now: FIXTURE_NOW,
    walletConnected: true,
    networkAvailable: true,
    ...overrides,
  }
}

describe('payment pact mobile flow — happy path', () => {
  it('walks buyer create -> seller accept -> buyer fund -> seller submit -> buyer approve', () => {
    const created = applyPactAction(
      request({ pact: null, action: 'create', payload: BUYER_CREATE_PAYLOAD }),
    )
    assert.equal(created.ok, true)
    assert.equal(created.code, 'OK')
    assert.equal(created.nextScreen, 'buyer-wait-accept')
    assert.equal(created.pact?.status, 'Created')
    assert.deepEqual(created.pact && {
      title: created.pact.title,
      termsSummary: created.pact.termsSummary,
      amount: created.pact.amount,
      seller: created.pact.seller,
      deliverBy: created.pact.deliverBy,
    }, {
      title: BUYER_CREATE_PAYLOAD.title,
      termsSummary: BUYER_CREATE_PAYLOAD.termsSummary,
      amount: BUYER_CREATE_PAYLOAD.amount,
      seller: BUYER_CREATE_PAYLOAD.seller,
      deliverBy: BUYER_CREATE_PAYLOAD.deliverBy,
    })

    const accepted = applyPactAction(
      request({ pact: FIXTURE_PACTS.created, action: 'accept', role: 'seller' }),
    )
    assert.equal(accepted.ok, true)
    assert.equal(accepted.nextScreen, 'seller-wait-fund')
    assert.equal(accepted.pact?.status, 'Accepted')

    const funded = applyPactAction(request({ pact: FIXTURE_PACTS.accepted, action: 'fund' }))
    assert.equal(funded.ok, true)
    assert.equal(funded.nextScreen, 'buyer-wait-submit')
    assert.equal(funded.pact?.status, 'Funded')

    const submitted = applyPactAction(
      request({
        pact: FIXTURE_PACTS.funded,
        action: 'submit',
        role: 'seller',
        payload: { note: 'Delivered the fixture logo pack.', evidenceRef: 'fixture://delivery/v1' },
      }),
    )
    assert.equal(submitted.ok, true)
    assert.equal(submitted.nextScreen, 'seller-wait-approve')
    assert.equal(submitted.pact?.status, 'Submitted')
    assert.equal(submitted.pact?.submissionNote, 'Delivered the fixture logo pack.')

    const approved = applyPactAction(request({ pact: FIXTURE_PACTS.submitted, action: 'approve' }))
    assert.equal(approved.ok, true)
    assert.equal(approved.nextScreen, 'buyer-approved')
    assert.equal(approved.pact?.status, 'Approved')
  })
})

describe('payment pact mobile flow — reject and refund', () => {
  it('lets the seller decline an offer without moving funds', () => {
    const rejected = applyPactAction(
      request({ pact: FIXTURE_PACTS.created, action: 'reject', role: 'seller' }),
    )
    assert.equal(rejected.ok, true)
    assert.equal(rejected.nextScreen, 'seller-rejected')
    assert.equal(rejected.pact?.status, 'Rejected')

    const fundAfterReject = applyPactAction(
      request({ pact: rejected.pact, action: 'fund', role: 'buyer' }),
    )
    assert.equal(fundAfterReject.ok, false)
    assert.equal(fundAfterReject.code, 'INVALID_STATE')
  })

  it('refunds an overdue funded pact and rejects early refunds', () => {
    const early = applyPactAction(request({ pact: FIXTURE_PACTS.funded, action: 'refund' }))
    assert.equal(early.ok, false)
    assert.equal(early.code, 'REFUND_NOT_ELIGIBLE')

    const refunded = applyPactAction(request({ pact: FIXTURE_PACTS.overdue, action: 'refund' }))
    assert.equal(refunded.ok, true)
    assert.equal(refunded.nextScreen, 'buyer-refunded')
    assert.equal(refunded.pact?.status, 'Refunded')

    const wrongRole = applyPactAction(
      request({ pact: FIXTURE_PACTS.overdue, action: 'refund', role: 'seller' }),
    )
    assert.equal(wrongRole.ok, false)
    assert.equal(wrongRole.code, 'WRONG_ROLE')
  })
})

describe('payment pact mobile flow — disputes', () => {
  it('lets buyer and seller open a dispute from a submitted pact', () => {
    const buyerDispute = applyPactAction(
      request({
        pact: FIXTURE_PACTS.submitted,
        action: 'dispute',
        role: 'buyer',
        payload: { reason: 'The dark logo variant was missing.' },
      }),
    )
    assert.equal(buyerDispute.ok, true)
    assert.equal(buyerDispute.nextScreen, 'buyer-disputed')
    assert.equal(buyerDispute.pact?.status, 'Disputed')
    assert.equal(buyerDispute.pact?.disputeOpenedBy, 'buyer')

    const sellerDispute = applyPactAction(
      request({
        pact: FIXTURE_PACTS.submitted,
        action: 'dispute',
        role: 'seller',
        payload: { reason: 'Buyer stopped responding after delivery.' },
      }),
    )
    assert.equal(sellerDispute.ok, true)
    assert.equal(sellerDispute.nextScreen, 'seller-disputed')
    assert.equal(sellerDispute.pact?.disputeOpenedBy, 'seller')
  })

  it('closes the dispute window after seven days and requires a reason', () => {
    const late = applyPactAction(
      request({
        pact: FIXTURE_PACTS.submitted,
        action: 'dispute',
        now: FIXTURE_PACTS.submitted.deliverBy + DISPUTE_WINDOW_SECONDS + 1,
        payload: { reason: 'Too late to dispute now.' },
      }),
    )
    assert.equal(late.ok, false)
    assert.equal(late.code, 'DISPUTE_WINDOW_CLOSED')

    const missingReason = applyPactAction(
      request({ pact: FIXTURE_PACTS.submitted, action: 'dispute', payload: { reason: '' } }),
    )
    assert.equal(missingReason.ok, false)
    assert.equal(missingReason.code, 'INVALID_INPUT')

    const unfunded = applyPactAction(
      request({ pact: FIXTURE_PACTS.accepted, action: 'dispute', payload: { reason: 'Too early.' } }),
    )
    assert.equal(unfunded.ok, false)
    assert.equal(unfunded.code, 'INVALID_STATE')
  })
})

describe('payment pact mobile flow — expired states', () => {
  it('blocks accept, fund and submit after their deadlines', () => {
    const accept = applyPactAction(
      request({
        pact: FIXTURE_PACTS.created,
        action: 'accept',
        role: 'seller',
        now: FIXTURE_PACTS.created.acceptBy + 1,
      }),
    )
    assert.equal(accept.ok, false)
    assert.equal(accept.code, 'EXPIRED')

    const fund = applyPactAction(
      request({
        pact: FIXTURE_PACTS.accepted,
        action: 'fund',
        now: FIXTURE_PACTS.accepted.fundBy + 1,
      }),
    )
    assert.equal(fund.ok, false)
    assert.equal(fund.code, 'EXPIRED')

    const submit = applyPactAction(
      request({
        pact: FIXTURE_PACTS.funded,
        action: 'submit',
        role: 'seller',
        now: FIXTURE_PACTS.funded.deliverBy + 1,
        payload: { note: 'Submitted after the deadline.' },
      }),
    )
    assert.equal(submit.ok, false)
    assert.equal(submit.code, 'EXPIRED')
  })

  it('reports expiry for each open lifecycle status', () => {
    assert.equal(isExpired(FIXTURE_PACTS.created, FIXTURE_NOW), false)
    assert.equal(isExpired(FIXTURE_PACTS.created, FIXTURE_PACTS.created.acceptBy + 1), true)
    assert.equal(isExpired(FIXTURE_PACTS.accepted, FIXTURE_PACTS.accepted.fundBy + 1), true)
    assert.equal(isExpired(FIXTURE_PACTS.funded, FIXTURE_PACTS.funded.deliverBy + 1), true)
    assert.equal(
      isExpired(FIXTURE_PACTS.submitted, FIXTURE_PACTS.submitted.deliverBy + DISPUTE_WINDOW_SECONDS + 1),
      true,
    )
    assert.equal(isExpired(FIXTURE_PACTS.approved, FIXTURE_NOW + 365 * DAY_SECONDS), false)
  })
})

describe('payment pact mobile flow — explicit failure gates', () => {
  const base = request({ pact: FIXTURE_PACTS.created, action: 'accept', role: 'seller' })

  it('blocks when the wallet is disconnected or service is unavailable', () => {
    assert.equal(evaluateActionGate({ ...base, walletConnected: false }).code, 'WALLET_REQUIRED')
    assert.equal(evaluateActionGate({ ...base, networkAvailable: false }).code, 'NETWORK_UNAVAILABLE')
  })

  it('locks actions while pending and exposes rejected requests', () => {
    assert.equal(evaluateActionGate({ ...base, pending: true }).code, 'ACTION_PENDING')
    assert.equal(evaluateActionGate({ ...base, forceRejected: true }).code, 'REQUEST_REJECTED')
  })

  it('blocks wrong roles and invalid lifecycle states', () => {
    assert.equal(
      evaluateActionGate(request({ pact: FIXTURE_PACTS.created, action: 'accept', role: 'buyer' })).code,
      'WRONG_ROLE',
    )
    assert.equal(
      evaluateActionGate(request({ pact: FIXTURE_PACTS.funded, action: 'fund' })).code,
      'INVALID_STATE',
    )
    assert.equal(
      evaluateActionGate(request({ pact: FIXTURE_PACTS.created, action: 'create' })).code,
      'INVALID_STATE',
    )
  })

  it('validates form payloads for create, submit and dispute', () => {
    const cases: Array<{ payload: PactPayload; action: PactActionRequest['action'] }> = [
      { action: 'create', payload: { ...BUYER_CREATE_PAYLOAD, title: ' ' } },
      { action: 'create', payload: { ...BUYER_CREATE_PAYLOAD, termsSummary: 'short' } },
      { action: 'create', payload: { ...BUYER_CREATE_PAYLOAD, amount: '0' } },
      { action: 'create', payload: { ...BUYER_CREATE_PAYLOAD, amount: '12.123456789' } },
      { action: 'create', payload: { ...BUYER_CREATE_PAYLOAD, amount: 'abc' } },
      { action: 'create', payload: { ...BUYER_CREATE_PAYLOAD, seller: '' } },
      { action: 'create', payload: { ...BUYER_CREATE_PAYLOAD, deliverBy: FIXTURE_NOW - 1 } },
      { action: 'submit', payload: { note: 'short' } },
      { action: 'dispute', payload: { reason: 'no' } },
    ]

    for (const item of cases) {
      const result = applyPactAction(
        request({
          pact:
            item.action === 'create'
              ? null
              : item.action === 'submit'
                ? FIXTURE_PACTS.funded
                : FIXTURE_PACTS.submitted,
          action: item.action,
          role: item.action === 'submit' ? 'seller' : 'buyer',
          payload: item.payload,
        }),
      )
      assert.equal(result.ok, false, `expected ${item.action} payload to be rejected`)
      assert.equal(result.code, 'INVALID_INPUT')
      assert.equal(result.nextScreen, null)
    }
  })
})

describe('payment pact mobile flow — screen graph', () => {
  const actionScreens = Object.values(FLOW_SCREENS).filter((screen) => screen.action)

  it('links every in-scope action for both buyer and seller', () => {
    const actions = new Set(actionScreens.map((screen) => screen.action))
    for (const action of ['create', 'accept', 'fund', 'submit', 'approve', 'refund', 'dispute'] as const) {
      assert.equal(actions.has(action), true, `missing linked screen for ${action}`)
    }
    assert.equal(actionScreens.some((screen) => screen.action === 'dispute' && screen.role === 'buyer'), true)
    assert.equal(actionScreens.some((screen) => screen.action === 'dispute' && screen.role === 'seller'), true)
  })

  it('keeps every screen link, success target and role map valid', () => {
    const ids = Object.keys(FLOW_SCREENS) as ScreenId[]
    for (const id of ids) {
      const screen: FlowScreen = FLOW_SCREENS[id]
      assert.equal(screen.id, id)
      assert.equal(SCREEN_IDS_BY_ROLE[screen.role].includes(id), true, `${id} missing from role map`)
      for (const link of screen.links) {
        assert.ok(link in FLOW_SCREENS, `${id} links to unknown screen ${link}`)
      }
      if (screen.next) {
        assert.ok(screen.next in FLOW_SCREENS, `${id} advances to unknown screen ${screen.next}`)
      }
    }
    for (const role of ['buyer', 'seller'] as const) {
      for (const id of SCREEN_IDS_BY_ROLE[role]) {
        assert.equal(FLOW_SCREENS[id].role, role)
      }
    }
  })

  it('offers form screens where the keyboard state applies', () => {
    const formScreens = Object.values(FLOW_SCREENS).filter((screen) => screen.hasForm)
    assert.deepEqual(
      formScreens.map((screen) => screen.id).sort(),
      ['buyer-create', 'buyer-dispute', 'buyer-refund', 'seller-dispute', 'seller-submit'],
    )
  })
})

describe('payment pact mobile flow — deterministic UI states', () => {
  it('covers ready, pending, expired, rejected, unavailable and keyboard states', () => {
    const ids = FLOW_SCENARIOS.map((item) => item.id)
    for (const state of ['ready', 'pending', 'expired', 'rejected', 'unavailable', 'keyboard']) {
      assert.equal(ids.includes(state as (typeof ids)[number]), true, `missing scenario ${state}`)
    }
  })

  it('resolves scenario flags deterministically per screen', () => {
    const createScreen = FLOW_SCREENS['buyer-create']
    const keyboard = resolveScenario(createScreen, 'keyboard')
    assert.equal(keyboard.keyboardOpen, true)
    assert.equal(keyboard.keyboardApplicable, true)

    const waitScreen = FLOW_SCREENS['buyer-wait-accept']
    const noKeyboard = resolveScenario(waitScreen, 'keyboard')
    assert.equal(noKeyboard.keyboardOpen, false)
    assert.equal(noKeyboard.keyboardApplicable, false)

    const pending = resolveScenario(createScreen, 'pending')
    assert.equal(pending.pending, true)
    assert.equal(evaluateActionGate(buildActionRequest(createScreen, pending)).code, 'ACTION_PENDING')

    const unavailable = resolveScenario(createScreen, 'unavailable')
    assert.equal(unavailable.networkAvailable, false)
    assert.equal(evaluateActionGate(buildActionRequest(createScreen, unavailable)).code, 'NETWORK_UNAVAILABLE')

    const rejected = resolveScenario(createScreen, 'rejected')
    assert.equal(rejected.forceRejected, true)
    assert.equal(evaluateActionGate(buildActionRequest(createScreen, rejected)).code, 'REQUEST_REJECTED')

    const acceptExpired = resolveScenario(FLOW_SCREENS['seller-accept'], 'expired')
    assert.equal(acceptExpired.expired, true)
    assert.equal(acceptExpired.now, FIXTURE_PACTS.created.acceptBy + 1)
    assert.equal(
      evaluateActionGate(buildActionRequest(FLOW_SCREENS['seller-accept'], acceptExpired)).code,
      'EXPIRED',
    )

    const refundReady = resolveScenario(FLOW_SCREENS['buyer-refund'], 'ready')
    assert.equal(refundReady.expired, false)
    assert.equal(
      evaluateActionGate(buildActionRequest(FLOW_SCREENS['buyer-refund'], refundReady)).code,
      'REFUND_NOT_ELIGIBLE',
    )

    const refundOverdue = resolveScenario(FLOW_SCREENS['buyer-refund'], 'expired')
    assert.equal(refundOverdue.expired, true)
    assert.equal(evaluateActionGate(buildActionRequest(FLOW_SCREENS['buyer-refund'], refundOverdue)).allowed, true)
  })

  it('marks a disconnected wallet as blocked on every action screen', () => {
    const disconnected = resolveScenario(FLOW_SCREENS['buyer-fund'], 'ready', { walletConnected: false })
    assert.equal(disconnected.walletConnected, false)
    const gate = evaluateActionGate(buildActionRequest(FLOW_SCREENS['buyer-fund'], disconnected))
    assert.equal(gate.allowed, false)
    assert.equal(gate.code, 'WALLET_REQUIRED')
  })
})

describe('payment pact mobile flow — privacy and diagnostics', () => {
  it('keeps fixtures free of secret material and private keys', () => {
    const serialized = JSON.stringify(FIXTURE_PACTS)
    assert.equal(/S[A-Z2-7]{55}/.test(serialized), false, 'fixture looks like a secret key')
    for (const marker of ['seed phrase', 'private key', 'mnemonic', 'password', 'secret']) {
      assert.equal(serialized.toLowerCase().includes(marker), false, `fixture contains ${marker}`)
    }
    assert.equal(FIXTURE_BUYER.startsWith('G'), true)
    assert.equal(FIXTURE_SELLER.startsWith('G'), true)
  })

  it('emits diagnostic events without addresses, amounts or terms', () => {
    const result = applyPactAction(
      request({ pact: FIXTURE_PACTS.submitted, action: 'approve', role: 'buyer' }),
    )
    const event = toDiagnosticEvent('approve', 'buyer', result)
    assert.deepEqual(Object.keys(event).sort(), [
      'action',
      'code',
      'ok',
      'pactId',
      'role',
      'source',
      'status',
    ])
    const serialized = JSON.stringify(event)
    assert.equal(serialized.includes(FIXTURE_BUYER), false)
    assert.equal(serialized.includes(FIXTURE_SELLER), false)
    assert.equal(serialized.includes('125.00'), false)
    assert.equal(serialized.includes(FIXTURE_PACTS.submitted.termsSummary), false)
    assert.equal(event.status, 'Approved')
  })
})
