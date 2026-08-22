import { hasAiGatewayCredential } from "../ai/gateway-auth.ts";
import { generateReliableProHealthReplyPlan } from "../ai/reliable-prohealth-reply.ts";
import { handoffNotifier } from "../notifications/handoff-delivery.ts";
import { logProcessingEvent } from "../observability/safe-log.ts";
import { ZernioWhatsAppProvider } from "../whatsapp/zernio-provider.ts";
import { NeonConversationRepository } from "./neon-repository.ts";
import { processConversationTurn } from "./process-conversation-turn.ts";

/**
 * A deployment-local safety net for a push-queue delivery that never reaches
 * its consumer. acquireTurn() is the arbiter: if the queue already processed
 * or currently owns the revision, this call stays silent.
 */
export async function processWebhookTurnFailover(input: {
  apiKey: string;
  conversationId: string;
  observedRevision: number;
}): Promise<void> {
  if (!process.env.DATABASE_URL || !hasAiGatewayCredential()) {
    throw new Error("Webhook turn failover configuration is incomplete");
  }
  const repository = new NeonConversationRepository();
  const provider = new ZernioWhatsAppProvider(input.apiKey);
  const result = await processConversationTurn({
    conversationId: input.conversationId,
    observedRevision: input.observedRevision,
    repository,
    provider,
    generateReply: generateReliableProHealthReplyPlan,
    agentOwnsConversation: true,
    journeyMode: "off",
    semanticPlannerMode: "off",
    preSendGraceMs: 300,
    notifyHandoff: handoffNotifier(provider),
  });
  logProcessingEvent("info", {
    event: "Webhook turn failover settled",
    conversationId: input.conversationId,
    result,
  });
}
