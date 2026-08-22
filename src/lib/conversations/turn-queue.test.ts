import assert from "node:assert/strict";
import test from "node:test";

import {
  WHATSAPP_TURN_WATCHDOG_DELAY_SECONDS,
  whatsappTurnIdempotencyKey,
} from "./turn-queue.ts";

test("primary and watchdog queue events use independent durable keys", () => {
  const base = { conversationId: "conversation", observedRevision: 51 };
  const primary = whatsappTurnIdempotencyKey({ ...base, attempt: "primary" });
  const watchdog = whatsappTurnIdempotencyKey({ ...base, attempt: "watchdog" });

  assert.notEqual(primary, watchdog);
  assert.equal(primary, "whatsapp-turn-conversation-51-primary");
  assert.equal(watchdog, "whatsapp-turn-conversation-51-watchdog");
  assert.equal(WHATSAPP_TURN_WATCHDOG_DELAY_SECONDS, 20);
});
