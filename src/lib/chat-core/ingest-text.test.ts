import assert from "node:assert/strict";
import test from "node:test";

import type { ConversationStatus } from "../conversations/types.ts";
import type { ZernioTextMessage } from "../whatsapp/zernio-webhook.ts";
import { ingestChatText } from "./ingest-text.ts";

const message: ZernioTextMessage = {
  kind: "text",
  accountId: "account-1",
  conversationId: "provider-conversation-1",
  eventId: "event-1",
  messageId: "message-1",
  sender: { id: "5548999999999" },
  text: "Oi",
};

function repository(input: {
  inserted?: boolean;
  status?: ConversationStatus;
  processAt?: Date;
  resumed?: boolean;
} = {}) {
  const recordCalls: unknown[] = [];
  const resumeCalls: string[] = [];
  return {
    recordCalls,
    resumeCalls,
    implementation: {
      async recordInbound(record: unknown) {
        recordCalls.push(record);
        return {
          identity: {
            contactId: "contact-1",
            conversationId: "conversation-1",
            relationshipStatus: "unknown" as const,
          },
          inserted: input.inserted ?? true,
          revision: 3,
          conversationStatus: input.status ?? "active",
          ...(input.processAt ? { processAt: input.processAt } : {}),
        };
      },
      async resumePendingHandoff(conversationId: string) {
        resumeCalls.push(conversationId);
        return input.resumed ?? false;
      },
    },
  };
}

test("text ingestion persists once and queues the exact durable revision", async () => {
  const now = new Date("2026-08-22T18:00:00.000Z");
  const fake = repository({ processAt: new Date(now.getTime() + 4_000) });
  const queued: unknown[] = [];

  const result = await ingestChatText({
    message,
    repository: fake.implementation,
    enqueueTurn: async (turn, delaySeconds) => { queued.push({ turn, delaySeconds }); },
    now: () => now,
  });

  assert.equal(fake.recordCalls.length, 1);
  assert.deepEqual(queued, [{
    turn: { conversationId: "conversation-1", observedRevision: 3 },
    delaySeconds: 4,
  }]);
  assert.deepEqual(result, {
    outcome: "queued",
    conversationId: "conversation-1",
    revision: 3,
    inserted: true,
    shouldSignalTyping: true,
  });
});

test("duplicate delivery requeues the same revision without a typing signal", async () => {
  const fake = repository({ inserted: false });
  const queued: unknown[] = [];
  const result = await ingestChatText({
    message,
    repository: fake.implementation,
    enqueueTurn: async (turn) => { queued.push(turn); },
  });

  assert.equal(result.outcome, "duplicate_requeued");
  assert.equal(result.shouldSignalTyping, false);
  assert.deepEqual(queued, [{ conversationId: "conversation-1", observedRevision: 3 }]);
});

test("human ownership remains silent unless the customer explicitly resets", async () => {
  const human = repository({ status: "human_active" });
  let queueCount = 0;
  const silent = await ingestChatText({
    message,
    repository: human.implementation,
    enqueueTurn: async () => { queueCount += 1; },
  });
  assert.equal(silent.outcome, "human_silent");
  assert.equal(queueCount, 0);

  const pending = repository({ status: "human_requested", resumed: true });
  const reset = await ingestChatText({
    message: { ...message, text: "Quero recomeçar do zero" },
    repository: pending.implementation,
    enqueueTurn: async () => { queueCount += 1; },
  });
  assert.equal(reset.outcome, "handoff_cancelled_and_queued");
  assert.deepEqual(pending.resumeCalls, ["conversation-1"]);
  assert.equal(queueCount, 1);
});
