import assert from "node:assert/strict";
import test from "node:test";

import type { ChatTurnQueueMessage } from "./pipeline.ts";
import { createChatTurnEnvelope } from "./pipeline.ts";
import { ingestChatText } from "./ingest-text.ts";
import { executeChatWorker } from "./worker.ts";

test("one inbound revision crosses ingestion and worker exactly once", async () => {
  let envelope: ChatTurnQueueMessage | undefined;
  let processed = 0;
  await ingestChatText({
    message: {
      kind: "text",
      accountId: "account-1",
      conversationId: "provider-conversation-1",
      eventId: "event-system",
      messageId: "message-system",
      sender: { id: "5548999999999" },
      text: "Quero saber sobre o plano",
    },
    repository: {
      async recordInbound() {
        return {
          identity: { contactId: "contact-1", conversationId: "conversation-1", relationshipStatus: "lead" },
          inserted: true,
          revision: 12,
          conversationStatus: "active",
          processAt: new Date(0),
        };
      },
      async resumePendingHandoff() { return false; },
    },
    enqueueTurn: async (turn) => {
      envelope = createChatTurnEnvelope(turn, { VERCEL_DEPLOYMENT_ID: "deployment-system" });
    },
    now: () => new Date(0),
  });

  assert.ok(envelope);
  const result = await executeChatWorker(envelope, { messageId: "queue-system", deliveryCount: 1 }, {
    recoverOutbounds: async () => 0,
    processTurn: async (turn) => {
      processed += 1;
      assert.equal(turn.conversationId, "conversation-1");
      assert.equal(turn.observedRevision, 12);
      return "replied";
    },
  });

  assert.equal(result, "replied");
  assert.equal(processed, 1);
});
