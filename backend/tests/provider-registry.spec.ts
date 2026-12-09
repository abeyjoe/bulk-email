import { providerRegistry } from '../src/providers/provider-registry.service';
import { MockAdapter } from '../src/providers/adapters/mock.adapter';
import { BrevoAdapter } from '../src/providers/adapters/brevo.adapter';
import { MailchimpAdapter } from '../src/providers/adapters/mailchimp.adapter';
import { SesAdapter } from '../src/providers/adapters/ses.adapter';
import { prisma } from '../src/db/prisma';

describe('Provider Registry & Adapters', () => {
  it('resolves live adapters for configured provider accounts', async () => {
    type Account = NonNullable<Awaited<ReturnType<typeof prisma.providerAccount.findUnique>>>;
    const ids = ['registry-test-ses', 'registry-test-brevo'];
    const lookup = jest.spyOn(prisma.providerAccount, 'findUnique');
    lookup
      .mockResolvedValueOnce({ id: ids[0], providerType: 'SES', perSecondRateLimit: 1 } as Account)
      .mockResolvedValueOnce({ id: ids[1], providerType: 'BREVO', perSecondRateLimit: 1 } as Account);
    try {
      await expect(providerRegistry.getProvider(ids[0])).resolves.toBeInstanceOf(SesAdapter);
      await expect(providerRegistry.getProvider(ids[1])).resolves.toBeInstanceOf(BrevoAdapter);
    } finally {
      lookup.mockRestore();
      ids.forEach(id => providerRegistry.evict(id));
    }
  });

  it('rejects delivery through a saved simulator account', async () => {
    const lookup = jest.spyOn(prisma.providerAccount, 'findUnique').mockResolvedValueOnce({
      providerType: 'MOCK',
    } as Awaited<ReturnType<typeof prisma.providerAccount.findUnique>>);
    try {
      await expect(providerRegistry.getProvider('default-mock-account')).rejects.toThrow('Simulator delivery is disabled');
    } finally {
      lookup.mockRestore();
    }
  });

  it('fails when no live provider is configured', async () => {
    const lookup = jest.spyOn(prisma.providerAccount, 'findFirst').mockResolvedValue(null);
    try {
      await expect(providerRegistry.getDefaultProvider()).rejects.toThrow('No active email delivery provider');
    } finally {
      lookup.mockRestore();
    }
  });

  it('should simulate successful dispatches with MockAdapter', async () => {
    const mock = new MockAdapter({ id: 'test-mock', name: 'Test Mock', simulatedDelayMs: 0 });
    const result = await mock.send({
      to: 'recipient@example.com',
      from: 'sender@example.com',
      subject: 'Hello Test',
      html: '<p>Test email</p>',
    });

    expect(result.success).toBe(true);
    expect(result.messageId).toMatch(/^mock-msg-/);
    expect(result.providerType).toBe('MOCK');
  });

  it('should detect simulated hard bounce in MockAdapter', async () => {
    const mock = new MockAdapter({ id: 'test-mock', simulatedDelayMs: 0 });
    const result = await mock.send({
      to: 'bounce@simulator.amazonses.com',
      from: 'sender@example.com',
      subject: 'Bounce Test',
      html: '<p>Bounce</p>',
    });

    expect(result.success).toBe(false);
    expect(result.errorCode).toBe('HARD_BOUNCE');
    expect(result.isTransient).toBe(false);
  });

  it('should detect simulated rate limit 429 in MockAdapter', async () => {
    const mock = new MockAdapter({ id: 'test-mock', simulatedDelayMs: 0 });
    const result = await mock.send({
      to: 'trigger-ratelimit-test@example.com',
      from: 'sender@example.com',
      subject: 'Rate Limit Test',
      html: '<p>Rate Limit</p>',
    });

    expect(result.success).toBe(false);
    expect(result.rateLimited).toBe(true);
    expect(result.isTransient).toBe(true);
  });

  it('should parse Brevo webhook payloads', async () => {
    const brevo = new BrevoAdapter({ id: 'test-brevo', apiKey: 'test-key' });
    const res = await brevo.processWebhook({
      event: 'hard_bounce',
      email: 'invalid@recipient.com',
      'message-id': '<brevo-12345>',
      reason: 'Mailbox not found',
    });

    expect(res.handled).toBe(true);
    expect(res.events.length).toBe(1);
    expect(res.events[0].eventType).toBe('HARD_BOUNCE');
    expect(res.events[0].email).toBe('invalid@recipient.com');
  });

  it('should parse Mailchimp webhook cleaned payloads', async () => {
    const mc = new MailchimpAdapter({ id: 'test-mc', apiKey: 'test-key-us1' });
    const res = await mc.processWebhook({
      type: 'cleaned',
      data: {
        email: 'cleaned-user@example.com',
        reason: 'hard',
      },
    });

    expect(res.handled).toBe(true);
    expect(res.events[0].eventType).toBe('HARD_BOUNCE');
    expect(res.events[0].email).toBe('cleaned-user@example.com');
  });
});
