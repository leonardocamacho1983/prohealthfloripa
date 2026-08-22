import type { ConversationTurnRepository } from "./types.ts";
import type { WhatsAppProvider } from "../whatsapp/provider.ts";

export async function recoverPendingOutbounds(input: {
  conversationId: string;
  revision: number;
  repository: ConversationTurnRepository;
  provider: WhatsAppProvider;
}): Promise<number> {
  if (!input.repository.listPendingOutboundDeliveries) return 0;
  const pendingDeliveries = await input.repository.listPendingOutboundDeliveries({
    conversationId: input.conversationId,
    revision: input.revision,
  });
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
