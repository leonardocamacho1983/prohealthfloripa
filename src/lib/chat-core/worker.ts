import type { TurnProcessingResult } from "../conversations/process-conversation-turn.ts";
import { isRetryableTurnStateError, requireSettledQueueTurn } from "../conversations/queue-turn-retry.ts";
import type { ChatTurnQueueMessage } from "./pipeline.ts";
import { isCurrentChatTurnMessage } from "./pipeline.ts";
import { logChatStage } from "./telemetry.ts";

export type ChatQueueMetadata = {
  messageId: string;
  deliveryCount: number;
};

export type ChatTurnMessageCandidate = {
  conversationId: string;
  observedRevision: number;
  pipelineVersion?: unknown;
  sourceDeployment?: string;
};

export type ChatWorkerDependencies = {
  recoverOutbounds(message: ChatTurnQueueMessage): Promise<number>;
  processTurn(message: ChatTurnQueueMessage): Promise<TurnProcessingResult>;
  onPermanentFailure?(message: ChatTurnQueueMessage): Promise<void>;
  now?: () => number;
};

export async function executeChatWorker(
  message: ChatTurnMessageCandidate,
  metadata: ChatQueueMetadata,
  dependencies: ChatWorkerDependencies,
): Promise<TurnProcessingResult | "obsolete"> {
  if (!isCurrentChatTurnMessage(message)) {
    logChatStage("info", {
      stage: "obsolete_pipeline",
      messageId: metadata.messageId,
      result: `received:${String(message.pipelineVersion)}`,
    });
    return "obsolete";
  }

  const startedAt = dependencies.now?.() ?? Date.now();
  logChatStage("info", {
    stage: "turn_started",
    messageId: metadata.messageId,
    conversationId: message.conversationId,
    revision: message.observedRevision,
    deliveryCount: metadata.deliveryCount,
    sourceDeployment: message.sourceDeployment,
  });

  try {
    const recovered = await dependencies.recoverOutbounds(message);
    if (recovered > 0) {
      logChatStage("info", {
        stage: "outbox_recovered",
        messageId: metadata.messageId,
        conversationId: message.conversationId,
        revision: message.observedRevision,
        result: String(recovered),
      });
    }
    const result = requireSettledQueueTurn(await dependencies.processTurn(message));
    logChatStage("info", {
      stage: "turn_completed",
      messageId: metadata.messageId,
      conversationId: message.conversationId,
      revision: message.observedRevision,
      deliveryCount: metadata.deliveryCount,
      durationMs: (dependencies.now?.() ?? Date.now()) - startedAt,
      result,
      sourceDeployment: message.sourceDeployment,
    });
    return result;
  } catch (error) {
    const deferred = isRetryableTurnStateError(error);
    logChatStage(deferred ? "info" : "error", {
      stage: deferred ? "turn_deferred" : "turn_failed",
      messageId: metadata.messageId,
      conversationId: message.conversationId,
      revision: message.observedRevision,
      deliveryCount: metadata.deliveryCount,
      durationMs: (dependencies.now?.() ?? Date.now()) - startedAt,
      error: error instanceof Error ? error.name : "UnknownError",
      sourceDeployment: message.sourceDeployment,
    });
    if (!deferred && metadata.deliveryCount >= 2 && dependencies.onPermanentFailure) {
      await dependencies.onPermanentFailure(message);
      return "handoff_requested";
    }
    throw error;
  }
}
