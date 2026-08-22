import { send } from "@vercel/queue";

// Vercel push queues are partitioned by deployment. A new generation keeps new
// traffic away from retained v3 consumers while the old deployment partition
// drains. Keep the version in both the topic and payload so an accidentally
// misconfigured consumer fails closed instead of interpreting another schema.
export const WHATSAPP_PIPELINE_VERSION = "v4" as const;
export const WHATSAPP_TURN_TOPIC = "prohealth-whatsapp-turns-v4";

export type WhatsAppTurnQueueMessage = {
  conversationId: string;
  observedRevision: number;
  pipelineVersion: typeof WHATSAPP_PIPELINE_VERSION;
  sourceDeployment: string;
};

export type EnqueueWhatsAppTurnMessage = Pick<WhatsAppTurnQueueMessage,
  "conversationId" | "observedRevision">;

export function currentWhatsAppDeployment(): string {
  return process.env.VERCEL_DEPLOYMENT_ID
    ?? process.env.VERCEL_GIT_COMMIT_SHA
    ?? process.env.VERCEL_URL
    ?? "local";
}

export function whatsappTurnIdempotencyKey(message: EnqueueWhatsAppTurnMessage): string {
  return `whatsapp-turn-v4-${message.conversationId}-${message.observedRevision}`;
}

export async function enqueueWhatsAppTurn(message: EnqueueWhatsAppTurnMessage,
  delaySeconds: number): Promise<void> {
  const payload: WhatsAppTurnQueueMessage = {
    ...message,
    pipelineVersion: WHATSAPP_PIPELINE_VERSION,
    sourceDeployment: currentWhatsAppDeployment(),
  };
  await send(WHATSAPP_TURN_TOPIC, payload, {
    delaySeconds,
    // A WhatsApp turn is useful for minutes, not for a day. Keeping poisoned
    // work for 24 hours allowed obsolete deployments to speak much later.
    retentionSeconds: 600,
    idempotencyKey: whatsappTurnIdempotencyKey(message),
  });
}
