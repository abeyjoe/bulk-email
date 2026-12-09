import request from 'supertest';
import { app } from '../src/index';
import jwt from 'jsonwebtoken';
import { config } from '../src/config';
import { Role } from '@prisma/client';
import { prisma } from '../src/db/prisma';
import { providerRegistry } from '../src/providers/provider-registry.service';
import { SmtpAdapter } from '../src/providers/adapters/smtp.adapter';

describe('Provider Management API Routes', () => {
  let adminToken: string;
  let providerId: string;

  beforeAll(async () => {
    // Generate valid admin token
    adminToken = jwt.sign(
      { userId: 'admin-test-id', email: 'admin@bulkemail.cloud', role: Role.ADMIN },
      config.jwt.secret,
      { expiresIn: '1h' }
    );
    const provider = await prisma.providerAccount.create({
      data: { name: 'Provider API test SMTP', providerType: 'SMTP' },
    });
    providerId = provider.id;
  });

  afterAll(async () => {
    if (!providerId) return;
    providerRegistry.evict(providerId);
    await prisma.providerAccount.delete({ where: { id: providerId } });
  });

  it('GET /api/v1/providers should list all configured providers', async () => {
    const res = await request(app)
      .get('/api/v1/providers')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.providers)).toBe(true);
    expect(res.body.providers.length).toBeGreaterThanOrEqual(1);

    const smtp = res.body.providers.find((p: any) => p.id === providerId);
    expect(smtp).toMatchObject({
      providerType: 'SMTP',
      dailyQuota: expect.any(Number),
      perSecondRateLimit: expect.any(Number),
    });
  });

  it('GET /api/v1/providers/:id should return single provider with capacity and limiter', async () => {
    const res = await request(app)
      .get(`/api/v1/providers/${providerId}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.provider).toBeDefined();
    expect(res.body.provider.id).toBe(providerId);
    expect(res.body.provider.capacity).toBeDefined();
    expect(res.body.provider.capacity.dailyRemaining).toBeDefined();
  });

  it('POST /api/v1/providers/:id/test should run health check on adapter', async () => {
    const checkHealth = jest.spyOn(SmtpAdapter.prototype, 'checkHealth').mockResolvedValueOnce({
      status: 'ACTIVE',
      healthStatus: 'HEALTHY',
      isProduction: true,
      consecutiveFailures: 0,
      lastChecked: new Date(),
    });
    try {
      const res = await request(app)
        .post(`/api/v1/providers/${providerId}/test`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.health).toMatchObject({ status: 'ACTIVE', healthStatus: 'HEALTHY' });
      expect(checkHealth).toHaveBeenCalledTimes(1);
    } finally {
      checkHealth.mockRestore();
    }
  });

  it('PATCH /api/v1/providers/:id should update provider settings', async () => {
    const res = await request(app)
      .patch(`/api/v1/providers/${providerId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        perSecondRateLimit: 45.0,
        priority: 5,
      });

    expect(res.status).toBe(200);
    expect(res.body.provider.perSecondRateLimit).toBe(45.0);
    expect(res.body.provider.priority).toBe(5);
  });
});
