import { send } from "@vercel/queue";

import {
  CHAT_PIPELINE_VERSION,
  CHAT_TURN_TOPIC,
  chatTurnIdempotencyKey,
  createChatTurnEnvelope,
  currentChatDeployment,
  type ChatTurnQueueMessage,
  type EnqueueChatTurnMessage,
} from "../chat-core/pipeline.ts";

// Vercel push queues are partitioned by deployment. A new generation keeps new
// traffic away from retained v3 consumers while the old deployment partition
// drains. Keep the version in both the topic and payload so an accidentally
// misconfigured consumer fails closed instead of interpreting another schema.
export const WHATSAPP_PIPELINE_VERSION = CHAT_PIPELINE_VERSION;
export const WHATSAPP_TURN_TOPIC = CHAT_TURN_TOPIC;

export type WhatsAppTurnQueueMessage = ChatTurnQueueMessage;

export type EnqueueWhatsAppTurnMessage = EnqueueChatTurnMessage;

export function currentWhatsAppDeployment(): string {
  return currentChatDeployment();
}

export function whatsappTurnIdempotencyKey(message: EnqueueWhatsAppTurnMessage): string {
  return chatTurnIdempotencyKey(message);
}

export async function enqueueWhatsAppTurn(message: EnqueueWhatsAppTurnMessage,
  delaySeconds: number): Promise<void> {
  const payload = createChatTurnEnvelope(message);
  await send(WHATSAPP_TURN_TOPIC, payload, {
    delaySeconds,
    // A WhatsApp turn is useful for minutes, not for a day. Keeping poisoned
    // work for 24 hours allowed obsolete deployments to speak much later.
    retentionSeconds: 600,
    idempotencyKey: whatsappTurnIdempotencyKey(message),
  });
}
