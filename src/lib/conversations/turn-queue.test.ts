import assert from "node:assert/strict";
import test from "node:test";

import {
  WHATSAPP_PIPELINE_VERSION,
  WHATSAPP_TURN_TOPIC,
  currentWhatsAppDeployment,
  whatsappTurnIdempotencyKey,
} from "./turn-queue.ts";

test("one revision uses one canonical durable queue key", () => {
  const key = whatsappTurnIdempotencyKey({ conversationId: "conversation", observedRevision: 51 });
  assert.equal(key, "whatsapp-turn-v5-conversation-51");
  assert.equal(WHATSAPP_PIPELINE_VERSION, "v5");
  assert.equal(WHATSAPP_TURN_TOPIC, "prohealth-whatsapp-turns-v5");
});

test("deployment identity is always present in a queue envelope", () => {
  assert.ok(currentWhatsAppDeployment().length > 0);
});
