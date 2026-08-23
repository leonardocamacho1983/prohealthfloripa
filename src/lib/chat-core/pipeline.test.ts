import assert from "node:assert/strict";
import test from "node:test";

import {
  CHAT_PIPELINE_VERSION,
  CHAT_TURN_TOPIC,
  chatTurnIdempotencyKey,
  createChatTurnEnvelope,
  isCurrentChatTurnMessage,
} from "./pipeline.ts";

test("v5 creates a deployment-scoped durable turn envelope", () => {
  const message = { conversationId: "conversation-1", observedRevision: 7 };
  const envelope = createChatTurnEnvelope(message, { VERCEL_DEPLOYMENT_ID: "deployment-1" });

  assert.deepEqual(envelope, {
    ...message,
    pipelineVersion: "v5",
    sourceDeployment: "deployment-1",
  });
  assert.equal(CHAT_PIPELINE_VERSION, "v5");
  assert.equal(CHAT_TURN_TOPIC, "prohealth-whatsapp-turns-v5");
  assert.equal(chatTurnIdempotencyKey(message), "whatsapp-turn-v5-conversation-1-7");
  assert.equal(isCurrentChatTurnMessage(envelope), true);
  assert.equal(isCurrentChatTurnMessage({ pipelineVersion: "v4" }), false);
});
