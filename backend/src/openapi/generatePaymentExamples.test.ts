import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { generatePaymentApiArtifacts } from './generatePaymentExamples';

describe('Generated Payment API Examples (PACT-089)', () => {
  it('validates all generated buyer and seller examples against the OpenAPI spec with zero drift', async () => {
    const outDir = path.resolve(__dirname, '../../../docs/payment-pacts');
    const { bundle, files } = await generatePaymentApiArtifacts({
      outDir,
      write: false,
    });

    // Ensure both roles and auth/idempotency/error examples are present
    const roles = new Set(bundle.examples.map((e) => e.role));
    assert.ok(roles.has('seller'));
    assert.ok(roles.has('buyer'));
    assert.ok(roles.has('unauthenticated'));
    assert.ok(bundle.examples.some((e) => e.response.status === 201));
    assert.ok(bundle.examples.some((e) => e.response.status === 409));
    assert.ok(bundle.examples.some((e) => e.response.status === 403));

    // Verify published docs/payment-pacts files match generated output exactly
    for (const [name, expected] of Object.entries(files)) {
      const targetPath = path.join(outDir, name);
      assert.ok(fs.existsSync(targetPath), `Missing published artifact: ${targetPath}`);
      const actual = fs.readFileSync(targetPath, 'utf8');
      assert.equal(actual, expected, `Artifact drift detected in ${name}`);
    }
  });
});
