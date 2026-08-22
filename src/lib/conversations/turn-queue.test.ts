import assert from "node:assert/strict";
import test from "node:test";

import {
  WHATSAPP_TURN_TOPIC,
  whatsappTurnIdempotencyKey,
} from "./turn-queue.ts";

test("one revision uses one canonical durable queue key", () => {
  const key = whatsappTurnIdempotencyKey({ conversationId: "conversation", observedRevision: 51 });
  assert.equal(key, "whatsapp-turn-v3-conversation-51");
  assert.equal(WHATSAPP_TURN_TOPIC, "prohealth-whatsapp-turns-v3");
});
