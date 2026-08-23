import type { ConversationTurnRepository } from "./types.ts";
import { HANDOFF_ACKNOWLEDGEMENT } from "../handoff/detection.ts";
import type { WhatsAppProvider } from "../whatsapp/provider.ts";

function canRecoverPendingOutbound(input: {
  content: string;
  conversationStatus: "active" | "human_requested" | "human_active" | "closed";
}): boolean {
  if (input.content === HANDOFF_ACKNOWLEDGEMENT) {
    return input.conversationStatus === "human_requested" || input.conversationStatus === "human_active";
  }
  return input.conversationStatus === "active";
}

export async function recoverPendingOutbounds(input: {
  conversationId: string;
  revision: number;
  repository: ConversationTurnRepository;
  provider: WhatsAppProvider;
}): Promise<number> {
  if (!input.repository.listPendingOutboundDeliveries) return 0;
  const pendingDeliveries = (await input.repository.listPendingOutboundDeliveries({
    conversationId: input.conversationId,
    revision: input.revision,
  })).filter(canRecoverPendingOutbound);
  for (const pending of pendingDeliveries) {
    try {
      await input.provider.sendText({
        accountId: pending.accountId,
        conversationId: pending.providerConversationId,
        idempotencyKey: pending.idempotencyKey,
        text: pending.content,
      });
      await input.repository.markOutboundSent({ idempotencyKey: pending.idempotencyKey });
    } catch (error) {
      await input.repository.markOutboundFailed({ idempotencyKey: pending.idempotencyKey });
      throw error;
    }
  }
  return pendingDeliveries.length;
}
