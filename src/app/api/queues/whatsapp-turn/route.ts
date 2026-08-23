import { handleCallback } from "@vercel/queue";
import { randomUUID } from "node:crypto";

import { hasAiGatewayCredential } from "@/lib/ai/gateway-auth";
import { generateReliableProHealthReplyPlan } from "@/lib/ai/reliable-prohealth-reply";
import { executeChatWorker } from "@/lib/chat-core/worker";
import { NeonConversationRepository } from "@/lib/conversations/neon-repository";
import {
  EmptyTurnInvariantError,
  processConversationTurn,
  type JourneyTurnObservation,
} from "@/lib/conversations/process-conversation-turn";
import { queueTurnRetryDirective } from "@/lib/conversations/queue-turn-retry";
import { FINAL_BURST_GRACE_MS } from "@/lib/conversations/turn-planning";
import type { WhatsAppTurnQueueMessage } from "@/lib/conversations/turn-queue";
import { recoverPendingOutbounds } from "@/lib/conversations/recover-pending-outbounds";
import { buildHandoffSummary } from "@/lib/handoff/summary";
import { recordOperationalMetric } from "@/lib/metrics/repository";
import { NextfitClient } from "@/lib/nextfit/client";
import { createNextfitEnricher } from "@/lib/nextfit/sync-customer";
import { handoffNotifier } from "@/lib/notifications/handoff-delivery";
import { ZernioWhatsAppProvider } from "@/lib/whatsapp/zernio-provider";

export const runtime = "nodejs";
export const maxDuration = 60;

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
  const apiKey = process.env.ZERNIO_API_KEY;
  if (!apiKey || !process.env.DATABASE_URL || !hasAiGatewayCredential()) {
    throw new Error("Queue worker configuration is incomplete");
  }
  const repository = new NeonConversationRepository();
  const provider = new ZernioWhatsAppProvider(apiKey);
  const notifyHandoff = handoffNotifier(provider);
  const nextfitApiKey = process.env.NEXTFIT_API_KEY;
  await executeChatWorker(message, metadata, {
    recoverOutbounds: async (turn) => recoverPendingOutbounds({
      conversationId: turn.conversationId,
      revision: turn.observedRevision,
      repository,
      provider,
    }),
    processTurn: async (turn) => {
      try {
        return await processConversationTurn({
          conversationId: turn.conversationId,
          observedRevision: turn.observedRevision,
          repository,
          provider,
          generateReply: generateReliableProHealthReplyPlan,
          agentOwnsConversation: true,
          preSendGraceMs: FINAL_BURST_GRACE_MS,
          observeJourney: recordJourneyTurn,
          ...(nextfitApiKey ? {
            enrichCustomer: createNextfitEnricher({
              api: new NextfitClient(nextfitApiKey),
              store: repository,
            }),
          } : {}),
          notifyHandoff,
        });
      } catch (error) {
        await recordTurnFailure(error, turn, metadata.deliveryCount);
        throw error;
      }
    },
    onPermanentFailure: async (turn) => escalatePermanentFailure(turn, repository, provider),
  });
}, {
  visibilityTimeoutSeconds: 90,
  retry: (error, metadata) => queueTurnRetryDirective(error, metadata.deliveryCount),
});
