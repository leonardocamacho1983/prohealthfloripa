import { send } from "@vercel/queue";

// A versioned topic prevents callbacks retained by a previous deployment from
// competing with the current worker against the same conversation state.
export const WHATSAPP_TURN_TOPIC = "prohealth-whatsapp-turns-v2";

export type WhatsAppTurnQueueMessage = {
  conversationId: string;
  observedRevision: number;
  attempt?: "primary" | "watchdog";
};

export const WHATSAPP_TURN_WATCHDOG_DELAY_SECONDS = 20;

export function whatsappTurnIdempotencyKey(message: WhatsAppTurnQueueMessage): string {
  return `whatsapp-turn-${message.conversationId}-${message.observedRevision}-${message.attempt ?? "primary"}`;
}

export async function enqueueWhatsAppTurn(message: WhatsAppTurnQueueMessage, delaySeconds: number): Promise<void> {
  await send(WHATSAPP_TURN_TOPIC, message, {
    delaySeconds,
    retentionSeconds: 86_400,
    idempotencyKey: whatsappTurnIdempotencyKey(message),
  });
}
