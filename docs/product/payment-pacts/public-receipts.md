# Public completion receipts

An authenticated subject can publish one selected paid or late settlement using
`POST /pacts/public-receipts` with `{ "pactId": "...", "consentVersion":
"pact-public-receipt.v1", "publish": true }`. The response returns an unguessable
token. Read `GET /pacts/public-receipts/:token` without authentication, or revoke
with an authenticated `DELETE` to the same URL. Only the original subject can
revoke. A revoked link never becomes active again.

The public payload contains the version, network, contract ID, outcome and
transaction hash only. It omits the pact ID, parties, amounts and terms.
The linked chain transaction is public and may reveal additional information.
Revocation removes app access; it cannot erase chain data or copies.

The trusted settlement projector must supply verified evidence, network,
contract ID and a transaction hash. Older records without this provenance,
corrected records and non-payment outcomes cannot be published. This endpoint
does not establish work quality. A deployment must connect its trusted
settlement ingester to the projector before receipts can be issued.
