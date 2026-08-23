import { logProcessingEvent } from "../observability/safe-log.ts";
import { CHAT_PIPELINE_VERSION, currentChatDeployment } from "./pipeline.ts";

export type ChatProcessingStage =
  | "webhook_received"
  | "inbound_persisted"
  | "turn_queued"
  | "turn_started"
  | "outbox_recovered"
  | "turn_completed"
  | "turn_deferred"
  | "turn_failed"
  | "obsolete_pipeline";

export function logChatStage(
  level: "info" | "warn" | "error",
  input: {
    stage: ChatProcessingStage;
    conversationId?: string;
    eventId?: string;
    messageId?: string;
    revision?: number;
    deliveryCount?: number;
    durationMs?: number;
    result?: string;
    error?: string;
    sourceDeployment?: string;
  },
): void {
  logProcessingEvent(level, {
    event: `chat_core.${input.stage}`,
    stage: input.stage,
    pipelineVersion: CHAT_PIPELINE_VERSION,
    deployment: currentChatDeployment(),
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    ...(input.eventId ? { eventId: input.eventId } : {}),
    ...(input.messageId ? { messageId: input.messageId } : {}),
    ...(input.revision !== undefined ? { revision: input.revision } : {}),
    ...(input.deliveryCount !== undefined ? { deliveryCount: input.deliveryCount } : {}),
    ...(input.durationMs !== undefined ? { durationMs: input.durationMs } : {}),
    ...(input.result ? { result: input.result } : {}),
    ...(input.error ? { error: input.error } : {}),
    ...(input.sourceDeployment ? { sourceDeployment: input.sourceDeployment } : {}),
  });
}
