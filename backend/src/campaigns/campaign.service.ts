import { prisma } from '../db/prisma';
import { getQueueService } from '../queue';
import { SuppressionService } from '../compliance/suppression.service';
import { UnsubscribeService } from '../compliance/unsubscribe.service';
import { TemplateEngine } from '../templates/template-engine';
import { globalRateLimiter } from '../limiter/rate-limiter.service';
import { multiRateLimiter } from '../limiter/multi-rate-limiter.service';
import { providerRouter, RoutingStrategy } from '../routing/provider-router.service';
import { providerRegistry } from '../providers/provider-registry.service';
import { quotaManager } from '../quota/quota-manager.service';
import { CampaignStatus, CampaignRecipientStatus, JobStatus, RecipientStatus } from '@prisma/client';
import { config } from '../config';
import crypto from 'crypto';
import { emailFormatIssue } from '../recipients/email-validation';

export interface CreateCampaignInput {
  name: string;
  subject: string;
  senderName: string;
  senderEmail: string;
  replyTo?: string;
  templateId?: string;
  htmlContent: string;
  plainTextContent?: string;
  targetListId?: string;
  scheduledAt?: Date;
  maxSendingRate?: number;
  bounceThreshold?: number;
  complaintThreshold?: number;
  routingMode?: RoutingStrategy;
  providerAllocations?: Record<string, any>;
}

export class CampaignService {
  /**
   * Create a new campaign draft
   */
  static async create(data: CreateCampaignInput) {
    if (!data.name?.trim()) throw new Error('Campaign name is required');
    if (!data.subject?.trim()) throw new Error('Email subject is required');
    if (!data.senderEmail?.trim()) throw new Error('Sender email is required');
    if (emailFormatIssue(data.senderEmail)) throw new Error('Valid sender email is required');
    if (!data.htmlContent?.trim()) throw new Error('Email HTML content is required');
    if (!data.targetListId) throw new Error('Select a recipient list for this campaign');

    return prisma.campaign.create({
      data: {
        name: data.name.trim(),
        subject: data.subject.trim(),
        senderName: data.senderName?.trim() || 'Bulk Email Sender',
        senderEmail: data.senderEmail.toLowerCase().trim(),
        replyTo: data.replyTo?.trim() || null,
        templateId: data.templateId || null,
        htmlContent: data.htmlContent,
        plainTextContent: data.plainTextContent || null,
        targetListId: data.targetListId || null,
        scheduledAt: data.scheduledAt || null,
        maxSendingRate: data.maxSendingRate || 5.0,
        bounceThreshold: data.bounceThreshold || 5.0,
        complaintThreshold: data.complaintThreshold || 0.1,
        routingMode: data.routingMode || 'PRIORITY',
        providerAllocations: data.providerAllocations || {},
        status: data.scheduledAt ? CampaignStatus.SCHEDULED : CampaignStatus.DRAFT,
      },
    });
  }

  /**
   * Pre-campaign validation & review:
   * Counts eligible vs excluded (suppressed/unsubscribed/bounced) recipients
   * BEFORE launching the campaign.
   */
  static async getPreflightReview(campaignId: string) {
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      include: { targetList: true },
    });

    if (!campaign) throw new Error('Campaign not found');

    const recipientFilter = campaign.targetListId
      ? { listMembers: { some: { listId: campaign.targetListId } } }
      : { id: { in: [] } };

    const [totalInTarget, suppressedCount, unsubscribedCount, bouncedCount, eligibleCount] = await Promise.all([
      prisma.recipient.count({ where: recipientFilter }),
      prisma.recipient.count({ where: { ...recipientFilter, status: RecipientStatus.SUPPRESSED } }),
      prisma.recipient.count({ where: { ...recipientFilter, status: RecipientStatus.UNSUBSCRIBED } }),
      prisma.recipient.count({ where: { ...recipientFilter, status: RecipientStatus.BOUNCED } }),
      prisma.recipient.count({ where: { ...recipientFilter, status: RecipientStatus.SUBSCRIBED } }),
    ]);

    const excludedCount = totalInTarget - eligibleCount;

    const providers = await prisma.providerAccount.findMany({
      where: { isEnabled: true, status: 'ACTIVE', providerType: { not: 'MOCK' } },
      select: {
        id: true,
        name: true,
        providerType: true,
        dailyQuota: true,
        dailyUsed: true,
        costPerThousand: true,
        perSecondRateLimit: true,
        healthStatus: true,
      },
    });

    const totalAvailableDailyCapacity = providers.reduce(
      (acc, p) => acc + Math.max(0, p.dailyQuota - p.dailyUsed),
      0
    );

    const estCost = providers[0]?.costPerThousand || 0.10;
    const estimatedCostUsd = Math.round(((eligibleCount / 1000) * estCost) * 100) / 100;

    return {
      campaignId: campaign.id,
      campaignName: campaign.name,
      sender: `${campaign.senderName} <${campaign.senderEmail}>`,
      subject: campaign.subject,
      targetList: campaign.targetList?.name || 'No audience selected',
      totalRecipients: totalInTarget,
      eligibleRecipients: eligibleCount,
      excludedRecipients: excludedCount,
      excludedBreakdown: {
        suppressed: suppressedCount,
        unsubscribed: unsubscribedCount,
        bounced: bouncedCount,
      },
      routingMode: campaign.routingMode,
      providers: providers.map((p) => ({
        id: p.id,
        name: p.name,
        type: p.providerType,
        dailyRemaining: Math.max(0, p.dailyQuota - p.dailyUsed),
        healthStatus: p.healthStatus,
        costPerThousand: p.costPerThousand,
      })),
      totalAvailableDailyCapacity,
      capacitySufficient: totalAvailableDailyCapacity >= eligibleCount,
      estimatedCostUsd,
      maxSendingRate: campaign.maxSendingRate,
      bounceThreshold: campaign.bounceThreshold,
      complaintThreshold: campaign.complaintThreshold,
    };
  }

  /**
   * Launch Campaign:
   * Asynchronously generates recipient jobs and pushes them to persistent queue in batches.
   * Completely decoupled from frontend request cycle.
   */
  static async launchCampaign(campaignId: string): Promise<{ success: boolean; message: string }> {
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
    });

    if (!campaign) throw new Error('Campaign not found');
    if (!campaign.targetListId) throw new Error('Select a recipient list before launching this campaign');
    if (campaign.status === CampaignStatus.RUNNING || campaign.status === CampaignStatus.QUEUING) {
      throw new Error('Campaign is already active or in queue');
    }
    await providerRegistry.getDefaultProvider();

    // Set status to QUEUING
    const claimed = await prisma.campaign.updateMany({
      where: { id: campaignId, status: { in: [CampaignStatus.DRAFT, CampaignStatus.SCHEDULED] } },
      data: {
        status: CampaignStatus.QUEUING,
        startedAt: new Date(),
        safetyPausedReason: null,
      },
    });
    if (!claimed.count) throw new Error('Only a draft or scheduled campaign can be launched');

    // Update global rate limiter to match campaign setting
    if (campaign.maxSendingRate) {
      globalRateLimiter.setRate(campaign.maxSendingRate);
    }

    // Run enqueueing in background worker/promise so API returns immediately!
    setImmediate(async () => {
      try {
        await this.enqueueCampaignRecipients(campaignId);
      } catch (err) {
        console.error(`[Campaign Launch] Failed to enqueue campaign ${campaignId}:`, err);
        await prisma.campaign.update({
          where: { id: campaignId },
          data: { status: CampaignStatus.PAUSED, safetyPausedReason: 'Enqueueing failed' },
        });
      }
    });

    return {
      success: true,
      message: `Campaign '${campaign.name}' queued successfully. Background distribution engine is dispatching jobs to workers.`,
    };
  }

  /**
   * Stream recipients in database chunks (1,000 at a time),
   * personalize content, and publish to the queue without memory overload.
   */
  private static async enqueueCampaignRecipients(campaignId: string): Promise<void> {
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
    });
    if (!campaign) return;
    if (!campaign.targetListId) throw new Error('Campaign recipient list is missing');

    const queue = getQueueService();
    const recipientFilter = { listMembers: { some: { listId: campaign.targetListId } } };

    const totalInList = await prisma.recipient.count({ where: recipientFilter });

    // Plan multi-provider quota leases and distribution before queueing
    const distributionPlan = await providerRouter.planDistribution(
      campaignId,
      totalInList,
      (campaign.routingMode as RoutingStrategy) || 'PRIORITY',
      {
        manual: (campaign.providerAllocations as any)?.manual,
        hybrid: (campaign.providerAllocations as any)?.hybrid,
      }
    );

    const allocationBuckets = distributionPlan.allocations.map((a) => ({
      providerId: a.providerId,
      reservationId: a.reservationId,
      remaining: a.allocatedCount,
    }));

    let eligibleCount = 0;
    let excludedCount = 0;
    let queuedCount = 0;

    const CHUNK_SIZE = 1000;
    let cursor: string | undefined = undefined;

    while (true) {
      const recipients: any[] = await prisma.recipient.findMany({
        where: recipientFilter,
        take: CHUNK_SIZE,
        skip: cursor ? 1 : 0,
        cursor: cursor ? { id: cursor } : undefined,
        orderBy: { id: 'asc' },
      });

      if (recipients.length === 0) break;
      cursor = recipients[recipients.length - 1].id;

      // Extract emails and bulk check suppression
      const emails = recipients.map((r) => r.email.toLowerCase().trim());
      const suppressedSet = await SuppressionService.getSuppressedEmailSet(emails);

      const queueJobs: any[] = [];
      const campaignRecipientEntries: any[] = [];

      for (const recipient of recipients) {
        const email = recipient.email.toLowerCase().trim();
        const invalidAddress = emailFormatIssue(email);

        // Exclude if suppressed or unsubscribed or bounced
        if (
          invalidAddress || suppressedSet.has(email) || recipient.status !== RecipientStatus.SUBSCRIBED
        ) {
          excludedCount++;
          campaignRecipientEntries.push({
            campaignId,
            recipientId: recipient.id,
            email,
            status: CampaignRecipientStatus.SUPPRESSED,
            error: invalidAddress || 'Recipient is suppressed or ineligible',
          });
          continue;
        }

        eligibleCount++;

        // Select assigned provider lease from allocated buckets
        let assignedProviderId: string | undefined;
        let reservationId: string | undefined;

        const availableBucket = allocationBuckets.find((b) => b.remaining > 0);
        if (availableBucket) {
          assignedProviderId = availableBucket.providerId;
          reservationId = availableBucket.reservationId;
          availableBucket.remaining--;
        }

        // Personalization
        const unsubscribeUrl = UnsubscribeService.generateUnsubscribeUrl(email, recipient.id, campaignId);
        const unsubscribeHeaders = UnsubscribeService.generateHeaders(email, recipient.id, campaignId);

        const context = {
          email,
          recipientId: recipient.id,
          campaignId,
          firstName: recipient.firstName,
          lastName: recipient.lastName,
          organisation: recipient.organisation,
          customFields: recipient.customFields,
          unsubscribeUrl,
        };

        const personalizedHtml = TemplateEngine.ensureComplianceFooter(campaign.htmlContent, context);
        const personalizedSubject = TemplateEngine.render(campaign.subject, context);
        const personalizedText = campaign.plainTextContent
          ? TemplateEngine.render(campaign.plainTextContent, context)
          : undefined;

        // Idempotency key prevents duplicate sends even if worker crashes or restarts
        const idempotencyKey = crypto
          .createHash('sha256')
          .update(`${campaignId}:${recipient.id}:attempt-1`)
          .digest('hex');

        queueJobs.push({
          campaignId,
          recipientId: recipient.id,
          email,
          payload: {
            to: email,
            from: `${campaign.senderName} <${campaign.senderEmail}>`,
            replyTo: campaign.replyTo || undefined,
            subject: personalizedSubject,
            html: personalizedHtml,
            text: personalizedText,
            headers: unsubscribeHeaders,
            assignedProviderId,
            reservationId,
          },
          idempotencyKey,
        });

        campaignRecipientEntries.push({
          campaignId,
          recipientId: recipient.id,
          email,
          status: CampaignRecipientStatus.QUEUED,
        });
      }

      // Record CampaignRecipient tracking rows
      if (campaignRecipientEntries.length > 0) {
        await prisma.campaignRecipient.createMany({
          data: campaignRecipientEntries,
          skipDuplicates: true,
        });
      }

      // Enqueue to persistent queue
      if (queueJobs.length > 0) {
        const enqueued = await queue.enqueueBatch(queueJobs);
        queuedCount += enqueued;
      }
    }

    // Transition campaign status to RUNNING
    await prisma.campaign.updateMany({
      where: { id: campaignId, status: CampaignStatus.QUEUING },
      data: {
        status: queuedCount ? CampaignStatus.RUNNING : CampaignStatus.COMPLETED,
        completedAt: queuedCount ? null : new Date(),
        totalRecipients: totalInList,
        eligibleRecipients: eligibleCount,
        excludedRecipients: excludedCount,
        queuedCount,
      },
    });

    console.log(
      `[Campaign Engine] Enqueued ${queuedCount} jobs for campaign '${campaign.name}' (Eligible: ${eligibleCount}, Excluded: ${excludedCount}).`
    );
  }

  /**
   * Pause an active campaign
   */
  static async pauseCampaign(campaignId: string, reason?: string) {
    return prisma.campaign.update({
      where: { id: campaignId },
      data: {
        status: CampaignStatus.PAUSED,
        safetyPausedReason: reason || 'Manually paused by administrator',
      },
    });
  }

  /**
   * Resume a paused campaign
   */
  static async resumeCampaign(campaignId: string) {
    const campaign = await prisma.campaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new Error('Campaign not found');

    if (campaign.maxSendingRate) {
      globalRateLimiter.setRate(campaign.maxSendingRate);
    }

    // Recover any false-positive bounces caused by sender SMTP suspension
    const suspendedRejections = await prisma.campaignRecipient.findMany({
      where: {
        campaignId,
        status: CampaignRecipientStatus.REJECTED,
        error: { contains: 'has been suspended' },
      },
      select: { email: true, recipientId: true },
    });

    if (suspendedRejections.length > 0) {
      const affectedEmails = suspendedRejections.map((r) => r.email);
      await prisma.suppressionRecord.deleteMany({
        where: { email: { in: affectedEmails }, source: 'PROVIDER_REJECTION' },
      });
      await prisma.recipient.updateMany({
        where: { email: { in: affectedEmails }, status: RecipientStatus.SUPPRESSED },
        data: { status: RecipientStatus.SUBSCRIBED },
      });
      await prisma.campaignRecipient.updateMany({
        where: { campaignId, email: { in: affectedEmails } },
        data: { status: CampaignRecipientStatus.QUEUED, error: null },
      });
    }

    const updatedBouncedCount = Math.max(0, campaign.bouncedCount - suspendedRejections.length);
    let newBounceThreshold = campaign.bounceThreshold;
    if (campaign.acceptedCount > 0) {
      const currentBounceRate = (updatedBouncedCount / campaign.acceptedCount) * 100;
      if (currentBounceRate >= campaign.bounceThreshold) {
        newBounceThreshold = Math.ceil(currentBounceRate + 5);
      }
    }

    return prisma.campaign.update({
      where: { id: campaignId },
      data: {
        status: CampaignStatus.RUNNING,
        safetyPausedReason: null,
        bouncedCount: updatedBouncedCount,
        bounceThreshold: newBounceThreshold,
      },
    });
  }

  /**
   * Cancel an active or paused campaign (purges pending jobs)
   */
  static async cancelCampaign(campaignId: string) {
    const campaign = await prisma.campaign.update({
      where: { id: campaignId, status: { not: CampaignStatus.QUEUING } },
      data: {
        status: CampaignStatus.CANCELLED,
        completedAt: new Date(),
        safetyPausedReason: 'Campaign cancelled by administrator',
      },
    });
    await getQueueService().purge?.(campaignId);
    return campaign;
  }

  static async deleteCampaign(campaignId: string) {
    if (config.queue.driver === 'sqs' && config.queue.sqsQueueUrl) return 'unsupported';

    const lockExpiry = new Date(Date.now() - config.worker.jobLockDurationSeconds * 1000);
    // The campaign foreign key cascades to every job status in a single delete.
    const deleted = await prisma.campaign.deleteMany({
      where: {
        id: campaignId,
        status: { notIn: [CampaignStatus.RUNNING, CampaignStatus.QUEUING] },
        emailJobs: { none: { status: JobStatus.PROCESSING, lockedAt: { gt: lockExpiry } } },
      },
    });
    if (deleted.count) return 'deleted';

    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: { id: true },
    });
    return campaign ? 'active' : 'missing';
  }

  /**
   * Send a test email to a designated address for verification
   */
  static async sendTestEmail(campaignId: string, testEmail: string, preferredProviderId?: string) {
    const campaign = await prisma.campaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new Error('Campaign not found');

    const providerId = preferredProviderId || campaign.assignedProviderId;
    const providerAccount = await prisma.providerAccount.findFirst({
      where: {
        id: providerId || undefined,
        isEnabled: true,
        status: 'ACTIVE',
        providerType: { not: 'MOCK' },
      },
      orderBy: [{ isDefault: 'desc' }, { priority: 'asc' }],
    });
    if (!providerAccount) throw new Error('Select an active email delivery provider under Providers');

    const existingRecipient = await prisma.recipient.findFirst({
      where: { email: testEmail.toLowerCase().trim() },
    });

    const recipientIdForToken = existingRecipient?.id || 'test-recipient-id';
    const context = {
      email: testEmail,
      recipientId: recipientIdForToken,
      campaignId: campaign.id,
      firstName: existingRecipient?.firstName || 'Friend',
      lastName: existingRecipient?.lastName || '',
      organisation: existingRecipient?.organisation || '250 Assembly of Technocrats',
      unsubscribeUrl: UnsubscribeService.generateUnsubscribeUrl(testEmail, recipientIdForToken, campaign.id),
    };

    const renderedSubject = TemplateEngine.render(campaign.subject, context);
    const renderedHtml = TemplateEngine.ensureComplianceFooter(campaign.htmlContent, context);
    const cleanSenderName =
      !campaign.senderName || campaign.senderName === 'Bulk Email Operations'
        ? '250 Assembly of Technocrats'
        : campaign.senderName;

    const message = {
      to: testEmail,
      from: `${cleanSenderName} <${campaign.senderEmail}>`,
      replyTo: campaign.replyTo || undefined,
      subject: renderedSubject,
      html: renderedHtml,
      text: campaign.plainTextContent ? TemplateEngine.render(campaign.plainTextContent, context) : undefined,
    };

    const provider = await providerRegistry.getProvider(providerAccount.id);
    try {
      const result = await provider.send(message);
      return {
        ...result,
        providerName: providerAccount.name,
        providerType: providerAccount.providerType,
      };
    } catch (err: any) {
      return {
        success: false,
        error: err.message,
        providerName: providerAccount.name,
        providerType: providerAccount.providerType,
      };
    }
  }
}
