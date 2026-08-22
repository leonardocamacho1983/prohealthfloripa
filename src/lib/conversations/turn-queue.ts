import { send } from "@vercel/queue";

// A versioned topic prevents callbacks retained by a previous deployment from
// competing with the current worker against the same conversation state.
export const WHATSAPP_TURN_TOPIC = "prohealth-whatsapp-turns-v3";

export type WhatsAppTurnQueueMessage = {
  conversationId: string;
  observedRevision: number;
};

export function whatsappTurnIdempotencyKey(message: WhatsAppTurnQueueMessage): string {
  return `whatsapp-turn-v3-${message.conversationId}-${message.observedRevision}`;
}

export async function enqueueWhatsAppTurn(message: WhatsAppTurnQueueMessage, delaySeconds: number): Promise<void> {
  await send(WHATSAPP_TURN_TOPIC, message, {
    delaySeconds,
    retentionSeconds: 86_400,
    idempotencyKey: whatsappTurnIdempotencyKey(message),
  });
}
