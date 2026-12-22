import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  NotificationPreferencesService,
  type NotificationPreferences,
  type NotificationPreferencesInput,
  type NotificationPreferencesRepository,
} from './preferencesService';

const address = 'G'.padEnd(56, 'A');

class MemoryRepo implements NotificationPreferencesRepository {
  value: NotificationPreferences | null = null;
  hash: string | null = null;

  async get() {
    return this.value;
  }

  async save(
    userAddress: string,
    input: NotificationPreferencesInput,
    hash: string | null,
  ) {
    if (input.emailReminders === true) this.hash = hash;
    if (input.emailReminders === false) this.hash = null;

    const saved: NotificationPreferences = {
      address: userAddress,
      emailReminders:
        input.emailReminders ?? this.value?.emailReminders ?? false,
      timezone: input.timezone ?? this.value?.timezone ?? 'UTC',
      unsubscribedAt:
        input.emailReminders === true
          ? null
          : input.emailReminders === false
            ? new Date().toISOString()
            : this.value?.unsubscribedAt ?? null,
      updatedAt: new Date().toISOString(),
      mandatoryInAppSettlementNotifications: true,
    };
    this.value = saved;
    return saved;
  }

  async unsubscribe(hash: string) {
    if (!this.value || hash !== this.hash || !this.value.emailReminders) return false;
    this.value.emailReminders = false;
    this.hash = null;
    this.value.unsubscribedAt = new Date().toISOString();
    return true;
  }
}

describe('notification preferences', () => {
  it('defaults optional email reminders off while retaining mandatory in-app notifications', async () => {
    const value = await new NotificationPreferencesService(new MemoryRepo()).get(address);
    assert.equal(value.emailReminders, false);
    assert.equal(value.timezone, 'UTC');
    assert.equal(value.mandatoryInAppSettlementNotifications, true);
  });

  it('saves explicit consent and timezone', async () => {
    const value = await new NotificationPreferencesService(new MemoryRepo()).update(address, {
      emailReminders: true,
      timezone: 'Africa/Lagos',
    });
    assert.equal(value.emailReminders, true);
    assert.equal(value.timezone, 'Africa/Lagos');
    assert.ok(value.unsubscribeToken);
  });

  it('rejects malformed preferences and invalid timezone identifiers', async () => {
    const service = new NotificationPreferencesService(new MemoryRepo());
    await assert.rejects(service.update(address, { emailReminders: 'yes' }), {
      code: 'BAD_REQUEST',
    });
    await assert.rejects(service.update(address, { timezone: 'Mars/Olympus' }), {
      code: 'INVALID_TIMEZONE',
    });
    await assert.rejects(service.update(address, { timezone: 'UTC', extra: true }), {
      code: 'BAD_REQUEST',
    });
  });

  it('preserves an active unsubscribe token when only the timezone changes', async () => {
    const repo = new MemoryRepo();
    const service = new NotificationPreferencesService(repo);
    const enabled = await service.update(address, { emailReminders: true });
    const originalHash = repo.hash;

    await service.update(address, { timezone: 'Africa/Lagos' });

    assert.equal(repo.hash, originalHash);
    assert.equal(await service.unsubscribe(enabled.unsubscribeToken!), true);
  });

  it('revokes the unsubscribe token when email reminders are disabled', async () => {
    const repo = new MemoryRepo();
    const service = new NotificationPreferencesService(repo);
    const enabled = await service.update(address, { emailReminders: true });

    await service.update(address, { emailReminders: false });

    assert.equal(repo.hash, null);
    assert.equal(await service.unsubscribe(enabled.unsubscribeToken!), false);
  });

  it('supports one-click unsubscribe and preserves in-app settlement notifications', async () => {
    const repo = new MemoryRepo();
    const service = new NotificationPreferencesService(repo);
    const enabled = await service.update(address, { emailReminders: true });

    assert.equal(await service.unsubscribe(enabled.unsubscribeToken!), true);
    assert.equal(await service.unsubscribe(enabled.unsubscribeToken!), false);

    const current = await service.get(address);
    assert.equal(current.emailReminders, false);
    assert.ok(current.unsubscribedAt);
    assert.equal(current.mandatoryInAppSettlementNotifications, true);
  });
});
