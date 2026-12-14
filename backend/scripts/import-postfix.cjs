require('dotenv').config();
const { createInterface } = require('node:readline');
const { PrismaClient } = require('@prisma/client');

async function importLogs(lines, db) {
  const queue = new Map();
  let matched = 0, added = 0;
  for await (const line of lines) {
    const row = line.match(/^(\S+) \S+ postfix\/(cleanup|smtp|qmgr)\[\d+\]: ([A-Za-z0-9]+): (.*)$/);
    if (!row) continue;
    const [, time, service, id, body] = row;
    if (service === 'cleanup') {
      const message = body.match(/^message-id=(<[^<>\s]+>)/i);
      queue.delete(id);
      if (message) queue.set(id, message[1]);
      continue;
    }
    if (service === 'qmgr' && body === 'removed') queue.delete(id);
    const providerMessageId = queue.get(id);
    if (service !== 'smtp' || !providerMessageId) continue;
    const sent = body.match(/^to=<([^<>]+)>, (?:orig_to=<[^<>]+>, )?relay=[^,]+, delay=[^,]+, delays=[^,]+, dsn=2\.\d+\.\d+, status=sent \(2\d\d\b/);
    const occurredAt = new Date(time);
    if (!sent || !Number.isFinite(+occurredAt)) continue;
    // Postfix can finish before the worker commits the ACCEPTED event.
    const wait = +occurredAt + 15000 - Date.now();
    if (wait > 0 && wait <= 15000) await new Promise(resolve => setTimeout(resolve, wait));
    const event = await db.emailDeliveryEvent.findFirst({
      where: { providerMessageId, eventType: 'ACCEPTED', providerAccount: { providerType: 'SMTP' },
        email: { equals: sent[1], mode: 'insensitive' } },
    });
    if (!event?.campaignId || !event.recipientId) continue;
    matched++;
    const { campaignId, recipientId, email, providerAccountId } = event;
    added += await db.$transaction(async tx => {
      const result = await tx.campaignRecipient.updateMany({
        where: { campaignId, recipientId, providerMessageId, status: 'ACCEPTED', deliveredAt: null },
        data: { status: 'DELIVERED', deliveredAt: occurredAt },
      });
      if (!result.count) return 0;
      await tx.campaign.update({ where: { id: campaignId }, data: { deliveredCount: { increment: 1 } } });
      await tx.emailDeliveryEvent.create({ data: { campaignId, recipientId, email, providerMessageId,
        providerAccountId, occurredAt, eventType: 'DELIVERED', rawPayload: { postfixQueueId: id } } });
      return 1;
    });
  }
  return { matched, added };
}

module.exports = { importLogs };
if (require.main === module) {
  const db = new PrismaClient();
  importLogs(createInterface({ input: process.stdin }), db)
    .then(console.log)
    .catch(error => { console.error(error); process.exitCode = 1; })
    .finally(() => db.$disconnect());
}
