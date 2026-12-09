import { randomUUID } from 'node:crypto';
import { CampaignStatus, JobStatus } from '@prisma/client';
import { prisma } from '../src/db/prisma';
import { MockAdapter } from '../src/providers/adapters/mock.adapter';
import { DbQueueService } from '../src/queue/db-queue.service';
import { EnqueueJobInput } from '../src/queue/queue.interface';

const describeScale = process.env.RUN_200K_TEST === '1' ? describe : describe.skip;
const totalJobs = 200_000;
const batchSize = 1_000;

describeScale('PostgreSQL queue at 200,000 recipients', () => {
  it('persists every job, rejects a replay, and safely processes concurrent claims', async () => {
    const databaseUrl = process.env.DATABASE_URL ?? '';
    if (!URL.canParse(databaseUrl)) {
      throw new Error('Run npm run test:200k from backend to create an isolated local database.');
    }
    const database = new URL(databaseUrl);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(database.hostname) ||
        !/^\/[\w-]+_test(?:_[\w-]+)?$/.test(database.pathname)) {
      throw new Error('Run npm run test:200k from backend. Direct Jest runs require a dedicated local test database such as bulk_email_test.');
    }
    expect(await prisma.emailJob.count()).toBe(0);

    const prefix = `queue-scale-${randomUUID()}-`;
    const sender = 'sender@example.invalid';
    const subject = '200,000-recipient queue test';
    const html = '<p>Test fixture</p>';
    const queue = new DbQueueService();
    const campaign = await prisma.campaign.create({
      data: { name: subject, subject, senderName: 'Test', senderEmail: sender, htmlContent: html },
    });

    try {
      let replayBatch: EnqueueJobInput[] = [];
      let inserted = 0;
      for (let offset = 0; offset < totalJobs; offset += batchSize) {
        const recipients = Array.from({ length: batchSize }, (_, index) => ({
          id: randomUUID(),
          email: `${prefix}${offset + index}@example.invalid`,
        }));
        await prisma.recipient.createMany({ data: recipients });
        const batch = recipients.map(({ id, email }) => ({
          campaignId: campaign.id,
          recipientId: id,
          email,
          idempotencyKey: `${campaign.id}:${id}`,
          payload: { to: email, from: sender, subject, html },
        }));
        inserted += await queue.enqueueBatch(batch);
        if (offset === 0) replayBatch = batch;
      }

      expect(inserted).toBe(totalJobs);
      expect(await queue.enqueueBatch(replayBatch)).toBe(0);
      expect(await new DbQueueService().getStats(campaign.id)).toEqual({
        pending: totalJobs, processing: 0, sent: 0, failed: 0, deadLetter: 0,
      });
      expect(await queue.dequeue(1, 'before-launch')).toEqual([]);

      await prisma.campaign.update({
        where: { id: campaign.id },
        data: { status: CampaignStatus.RUNNING },
      });
      const claims = (await Promise.all(Array.from(
        { length: 8 }, (_, index) => queue.dequeue(50, `scale-worker-${index}`),
      ))).flat();
      expect(claims).toHaveLength(400);
      expect(new Set(claims.map(job => job.id)).size).toBe(claims.length);
      expect(claims.every(job => job.campaignId === campaign.id && job.attempts === 1)).toBe(true);

      const interrupted = claims[0];
      const expiredAt = new Date(0);
      await prisma.emailJob.update({
        where: { id: interrupted.id },
        data: { lockedAt: expiredAt, nextRunAt: expiredAt },
      });
      const recovered = await queue.dequeue(1, 'recovery-worker');
      expect(recovered).toEqual([expect.objectContaining({ id: interrupted.id, attempts: 2 })]);
      expect(await prisma.emailJob.findUnique({
        where: { id: interrupted.id },
        select: { status: true, lockedBy: true },
      })).toEqual({ status: JobStatus.PROCESSING, lockedBy: 'recovery-worker' });

      const adapter = new MockAdapter({ id: 'queue-scale-mock', simulatedDelayMs: 0 });
      const sample = [...recovered, ...claims.slice(1)];
      for (let offset = 0; offset < sample.length; offset += 20) {
        await Promise.all(sample.slice(offset, offset + 20).map(async job => {
          const result = await adapter.send(job.payload);
          expect(result.success).toBe(true);
          await queue.ack(job);
        }));
      }

      expect(await queue.getStats(campaign.id)).toEqual({
        pending: totalJobs - sample.length,
        processing: 0,
        sent: sample.length,
        failed: 0,
        deadLetter: 0,
      });
    } finally {
      if (process.env.BULK_EMAIL_DISPOSABLE_TEST_DB !== database.pathname.slice(1)) {
        await prisma.campaign.delete({ where: { id: campaign.id } });
        // Reclaim the emptied queue before PostgreSQL checks each recipient's foreign keys.
        await prisma.$executeRaw`VACUUM email_jobs`;
        await prisma.recipient.deleteMany({ where: { email: { startsWith: prefix } } });
      }
    }
  }, 600_000);
});
