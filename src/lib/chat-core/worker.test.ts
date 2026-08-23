import assert from "node:assert/strict";
import test from "node:test";

import type { ChatTurnQueueMessage } from "./pipeline.ts";
import { executeChatWorker } from "./worker.ts";

const message: ChatTurnQueueMessage = {
  conversationId: "conversation-1",
  observedRevision: 9,
  pipelineVersion: "v5",
  sourceDeployment: "deployment-source",
};

test("worker recovers the outbox before processing a turn", async () => {
  const order: string[] = [];
  const result = await executeChatWorker(message, { messageId: "queue-1", deliveryCount: 1 }, {
    recoverOutbounds: async () => { order.push("recover"); return 1; },
    processTurn: async () => { order.push("process"); return "replied"; },
  });

  assert.equal(result, "replied");
  assert.deepEqual(order, ["recover", "process"]);
});

test("worker acknowledges an obsolete pipeline without touching dependencies", async () => {
  let called = false;
  const result = await executeChatWorker(
    { ...message, pipelineVersion: "v4" },
    { messageId: "queue-old", deliveryCount: 1 },
    {
      recoverOutbounds: async () => { called = true; return 0; },
      processTurn: async () => { called = true; return "replied"; },
    },
  );
  assert.equal(result, "obsolete");
  assert.equal(called, false);
});

test("temporary acquisition states remain retryable", async () => {
  await assert.rejects(
    executeChatWorker(message, { messageId: "queue-busy", deliveryCount: 5 }, {
      recoverOutbounds: async () => 0,
      processTurn: async () => "busy",
      onPermanentFailure: async () => assert.fail("temporary state must not escalate"),
    }),
    (error) => error instanceof Error && error.name === "RetryableTurnStateError",
  );
});

test("a repeated real failure escalates once and is acknowledged", async () => {
  let escalations = 0;
  const result = await executeChatWorker(message, { messageId: "queue-failed", deliveryCount: 2 }, {
    recoverOutbounds: async () => 0,
    processTurn: async () => { throw new Error("provider unavailable"); },
    onPermanentFailure: async () => { escalations += 1; },
  });
  assert.equal(result, "handoff_requested");
  assert.equal(escalations, 1);
});

test("the first real failure is retried", async () => {
  await assert.rejects(
    executeChatWorker(message, { messageId: "queue-first-failure", deliveryCount: 1 }, {
      recoverOutbounds: async () => 0,
      processTurn: async () => { throw new Error("provider unavailable"); },
      onPermanentFailure: async () => assert.fail("first failure must not escalate"),
    }),
    /provider unavailable/,
  );
});
