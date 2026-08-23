export const CHAT_PIPELINE_VERSION = "v5" as const;
export const CHAT_TURN_TOPIC = "prohealth-whatsapp-turns-v5";

export type ChatTurnQueueMessage = {
  conversationId: string;
  observedRevision: number;
  pipelineVersion: typeof CHAT_PIPELINE_VERSION;
  sourceDeployment: string;
};

export type EnqueueChatTurnMessage = Pick<ChatTurnQueueMessage,
  "conversationId" | "observedRevision">;

export function currentChatDeployment(
  environment: Record<string, string | undefined> = process.env,
): string {
  return environment.VERCEL_DEPLOYMENT_ID
    ?? environment.VERCEL_GIT_COMMIT_SHA
    ?? environment.VERCEL_URL
    ?? "local";
}

export function chatTurnIdempotencyKey(message: EnqueueChatTurnMessage): string {
  return `whatsapp-turn-v5-${message.conversationId}-${message.observedRevision}`;
}

export function createChatTurnEnvelope(
  message: EnqueueChatTurnMessage,
  environment: Record<string, string | undefined> = process.env,
): ChatTurnQueueMessage {
  return {
    ...message,
    pipelineVersion: CHAT_PIPELINE_VERSION,
    sourceDeployment: currentChatDeployment(environment),
  };
}

export function isCurrentChatTurnMessage(
  message: { pipelineVersion?: unknown },
): message is ChatTurnQueueMessage {
  return message.pipelineVersion === CHAT_PIPELINE_VERSION;
}
