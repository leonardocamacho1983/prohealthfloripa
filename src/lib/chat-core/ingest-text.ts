import type { ConversationRepository } from "../conversations/types.ts";
import { normalizeBrazilianPhoneNumber } from "../conversations/phone.ts";
import { adaptiveBatchDelaySeconds, shouldResumePendingHandoff } from "../conversations/turn-planning.ts";
import type { EnqueueChatTurnMessage } from "./pipeline.ts";
import { logChatStage } from "./telemetry.ts";
import type { ZernioTextMessage } from "../whatsapp/zernio-webhook.ts";

type IngestRepository = Pick<ConversationRepository, "recordInbound"> & {
  resumePendingHandoff(conversationId: string): Promise<boolean>;
};

export type ChatTextIngestionResult = {
  outcome: "queued" | "duplicate_requeued" | "human_silent" | "handoff_cancelled_and_queued";
  conversationId: string;
  revision: number;
  inserted: boolean;
  shouldSignalTyping: boolean;
};

export async function ingestChatText(input: {
  message: ZernioTextMessage;
  repository: IngestRepository;
  enqueueTurn: (message: EnqueueChatTurnMessage, delaySeconds: number) => Promise<void>;
  now?: () => Date;
}): Promise<ChatTextIngestionResult> {
  const now = input.now?.() ?? new Date();
  const delaySeconds = adaptiveBatchDelaySeconds(input.message.text);
  const phoneNumber = normalizeBrazilianPhoneNumber(
    input.message.sender.phoneNumber ?? input.message.sender.id,
  );
  const inbound = await input.repository.recordInbound({
    phoneNumber,
    providerMessageId: input.message.messageId,
    content: input.message.text,
    providerAccountId: input.message.accountId,
    providerConversationId: input.message.conversationId,
    settleAt: new Date(now.getTime() + delaySeconds * 1_000),
  });

  logChatStage("info", {
    stage: "inbound_persisted",
    eventId: input.message.eventId,
    messageId: input.message.messageId,
    conversationId: inbound.identity.conversationId,
    revision: inbound.revision,
    result: inbound.inserted ? "inserted" : "duplicate",
  });

  const resumedPendingHandoff = shouldResumePendingHandoff(
    inbound.conversationStatus,
    input.message.text,
  )
    ? await input.repository.resumePendingHandoff(inbound.identity.conversationId)
    : false;
  const shouldQueue = resumedPendingHandoff
    || (inbound.conversationStatus !== "human_requested"
      && inbound.conversationStatus !== "human_active");

  if (!shouldQueue) {
    return {
      outcome: "human_silent",
      conversationId: inbound.identity.conversationId,
      revision: inbound.revision,
      inserted: inbound.inserted,
      shouldSignalTyping: false,
    };
  }

  const processAt = inbound.processAt instanceof Date
    ? inbound.processAt
    : new Date(now.getTime() + delaySeconds * 1_000);
  const persistedDelaySeconds = Math.max(
    0,
    Math.ceil((processAt.getTime() - now.getTime()) / 1_000),
  );
  await input.enqueueTurn({
    conversationId: inbound.identity.conversationId,
    observedRevision: inbound.revision,
  }, persistedDelaySeconds);

  const outcome = resumedPendingHandoff
    ? "handoff_cancelled_and_queued" as const
    : inbound.inserted
      ? "queued" as const
      : "duplicate_requeued" as const;
  logChatStage("info", {
    stage: "turn_queued",
    eventId: input.message.eventId,
    messageId: input.message.messageId,
    conversationId: inbound.identity.conversationId,
    revision: inbound.revision,
    result: outcome,
  });
  return {
    outcome,
    conversationId: inbound.identity.conversationId,
    revision: inbound.revision,
    inserted: inbound.inserted,
    shouldSignalTyping: inbound.inserted,
  };
}
