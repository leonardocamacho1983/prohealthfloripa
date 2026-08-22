import { handleCallback } from "@vercel/queue";
import { randomUUID } from "node:crypto";

import { hasAiGatewayCredential } from "@/lib/ai/gateway-auth";
import { generateReliableProHealthReplyPlan } from "@/lib/ai/reliable-prohealth-reply";
import { NeonConversationRepository } from "@/lib/conversations/neon-repository";
import {
  EmptyTurnInvariantError,
  processConversationTurn,
  type JourneyTurnObservation,
} from "@/lib/conversations/process-conversation-turn";
import { isRetryableTurnStateError, queueTurnRetryDirective,
  requireSettledQueueTurn } from "@/lib/conversations/queue-turn-retry";
import { WHATSAPP_PIPELINE_VERSION, currentWhatsAppDeployment,
  type WhatsAppTurnQueueMessage } from "@/lib/conversations/turn-queue";
import { recoverPendingOutbounds } from "@/lib/conversations/recover-pending-outbounds";
import { buildHandoffSummary } from "@/lib/handoff/summary";
import { recordOperationalMetric } from "@/lib/metrics/repository";
import { NextfitClient } from "@/lib/nextfit/client";
import { createNextfitEnricher } from "@/lib/nextfit/sync-customer";
import { handoffNotifier, sendShiftStartDigests } from "@/lib/notifications/handoff-delivery";
import { logProcessingEvent } from "@/lib/observability/safe-log";
import { ZernioWhatsAppProvider } from "@/lib/whatsapp/zernio-provider";

export const runtime = "nodejs";
export const maxDuration = 60;
const PERMANENT_FAILURE_ESCALATION_DELIVERY = 2;

async function escalatePermanentFailure(message: WhatsAppTurnQueueMessage, repository: NeonConversationRepository,
  provider: ZernioWhatsAppProvider) {
  const token = randomUUID();
  const acquisition = await repository.acquireTurn({ conversationId: message.conversationId,
    observedRevision: message.observedRevision, token, leaseSeconds: 60 });
  if (acquisition.kind !== "acquired") return;
  const { turn } = acquisition;
  const reason = "O atendimento automático encontrou uma falha persistente.";
  const history = await repository.getRecentMessages(turn.conversationId, 12);
  const summary = buildHandoffSummary(history, reason);
  try {
    // A technical failure is not customer consent. Route it internally for
    // recovery, but never reuse the customer-authorized transfer message or
    // pretend that the conversation itself called for a handoff.
    await repository.requestHandoff({ conversationId: turn.conversationId,
      providerAccountId: turn.accountId, providerConversationId: turn.providerConversationId,
      reason, source: "system_failure", summary });
  } catch (error) {
    await repository.releaseTurn({ conversationId: turn.conversationId, token, state: "failed" });
    throw error;
  }
  try {
    const notify = handoffNotifier(provider);
    await notify({ conversationId: turn.conversationId, firstName: turn.identity.firstName,
      reason, summary, idempotencyKey: `handoff-failure-notification-${turn.conversationId}-${turn.revision}`,
      accountId: turn.accountId });
  } catch (error) {
    console.warn("Permanent failure handoff notification failed", {
      error: error instanceof Error ? error.name : "UnknownError",
    });
  }
}

async function recordTurnFailure(error: unknown, message: WhatsAppTurnQueueMessage, deliveryCount: number) {
  if (!(error instanceof EmptyTurnInvariantError)) return;
  try {
    await recordOperationalMetric({
      eventName: "empty_turn_invariant",
      outcome: "failure",
      conversationId: error.conversationId,
      metadata: {
        revision: error.revision,
        processedRevision: error.processedRevision,
        observedRevision: message.observedRevision,
        deliveryCount,
      },
      dedupeKey: `empty-turn-${error.conversationId}-${error.revision}-${deliveryCount}`,
    });
  } catch (metricError) {
    console.warn("Turn failure metric could not be recorded", {
      error: metricError instanceof Error ? metricError.name : "UnknownError",
    });
  }
}

async function recordJourneyTurn(observation: JourneyTurnObservation) {
  await recordOperationalMetric({
    eventName: "journey_turn",
    outcome: observation.result === "stale" ? "info" : "success",
    conversationId: observation.conversationId,
    durationMs: observation.totalMs,
    metadata: {
      revision: observation.revision,
      mode: observation.mode,
      candidateAction: observation.candidateAction,
      deliveredAction: observation.deliveredAction,
      replySource: observation.replySource,
      validationIssues: observation.validationIssues.join(","),
      planningMs: observation.planningMs,
      result: observation.result,
    },
    dedupeKey: `journey-turn-${observation.conversationId}-${observation.revision}-${observation.mode}`,
  });
}

export const POST = handleCallback<WhatsAppTurnQueueMessage>(async (message, metadata) => {
  if (message.pipelineVersion !== WHATSAPP_PIPELINE_VERSION) {
    logProcessingEvent("info", {
      event: "Obsolete WhatsApp pipeline message acknowledged",
      eventId: metadata.messageId,
      messageId: metadata.messageId,
      result: `received:${String(message.pipelineVersion)};expected:${WHATSAPP_PIPELINE_VERSION}`,
    });
    return;
  }
  const apiKey = process.env.ZERNIO_API_KEY;
  if (!apiKey || !process.env.DATABASE_URL || !hasAiGatewayCredential()) {
    throw new Error("Queue worker configuration is incomplete");
  }
  const repository = new NeonConversationRepository();
  const provider = new ZernioWhatsAppProvider(apiKey);
  const notifyHandoff = handoffNotifier(provider);
  try {
    await sendShiftStartDigests({ provider });
  } catch (error) {
    console.warn("Shift digest opportunistic check deferred", {
      error: error instanceof Error ? error.name : "UnknownError",
    });
  }
  try {
    const nextfitApiKey = process.env.NEXTFIT_API_KEY;
    await recoverPendingOutbounds({
      conversationId: message.conversationId,
      revision: message.observedRevision,
      repository,
      provider,
    });
    const result = requireSettledQueueTurn(await processConversationTurn({ conversationId: message.conversationId,
      observedRevision: message.observedRevision, repository, provider,
      generateReply: generateReliableProHealthReplyPlan,
      agentOwnsConversation: true,
      journeyMode: "off" as const,
      semanticPlannerMode: "off" as const,
      preSendGraceMs: 300,
      observeJourney: recordJourneyTurn,
      ...(nextfitApiKey ? { enrichCustomer: createNextfitEnricher({ api: new NextfitClient(nextfitApiKey),
        store: repository }) } : {}),
      notifyHandoff }));
    logProcessingEvent("info", { event: "WhatsApp turn processing completed",
      eventId: metadata.messageId, messageId: metadata.messageId,
      result: `${result};pipeline:${WHATSAPP_PIPELINE_VERSION};source:${message.sourceDeployment};worker:${currentWhatsAppDeployment()}` });
  } catch (error) {
    if (isRetryableTurnStateError(error)) {
      logProcessingEvent("info", { event: "WhatsApp turn processing deferred",
        eventId: metadata.messageId, messageId: metadata.messageId, result: error.state });
      throw error;
    }
    await recordTurnFailure(error, message, metadata.deliveryCount);
    logProcessingEvent("error", { event: "WhatsApp turn processing failed",
      eventId: metadata.messageId, messageId: metadata.messageId,
      error: error instanceof Error ? error.name : "UnknownError" });
    if (metadata.deliveryCount >= PERMANENT_FAILURE_ESCALATION_DELIVERY) {
      await escalatePermanentFailure(message, repository, provider);
      return;
    }
    throw error;
  }
}, {
  visibilityTimeoutSeconds: 90,
  retry: (error, metadata) => queueTurnRetryDirective(error, metadata.deliveryCount),
});
