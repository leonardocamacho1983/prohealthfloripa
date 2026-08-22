import assert from "node:assert/strict";
import test from "node:test";

import {
  WEBHOOK_TURN_FAILOVER_GRACE_MS,
  webhookTurnFailoverDelayMs,
} from "./webhook-turn-failover-delay.ts";

test("webhook failover waits for the batching delay and gives the queue a short head start", () => {
  assert.equal(webhookTurnFailoverDelayMs(0), WEBHOOK_TURN_FAILOVER_GRACE_MS);
  assert.equal(webhookTurnFailoverDelayMs(3), 3_000 + WEBHOOK_TURN_FAILOVER_GRACE_MS);
  assert.equal(webhookTurnFailoverDelayMs(4), 4_000 + WEBHOOK_TURN_FAILOVER_GRACE_MS);
});

test("webhook failover never schedules a negative delay", () => {
  assert.equal(webhookTurnFailoverDelayMs(-2), WEBHOOK_TURN_FAILOVER_GRACE_MS);
});
