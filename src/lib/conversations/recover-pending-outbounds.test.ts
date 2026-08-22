import assert from "node:assert/strict";
import test from "node:test";

import { recoverPendingOutbounds } from "./recover-pending-outbounds.ts";

test("recovers a persisted handoff acknowledgement without invoking conversation planning", async () => {
  const marked: string[] = [];
  const failed: string[] = [];
  const sent: string[] = [];
  const repository = {
    listPendingOutboundDeliveries: async () => [{
      accountId: "account",
      providerConversationId: "provider-conversation",
      idempotencyKey: "handoff-1",
      content: "Transferência confirmada",
    }],
    markOutboundSent: async ({ idempotencyKey }: { idempotencyKey: string }) => { marked.push(idempotencyKey); },
    markOutboundFailed: async ({ idempotencyKey }: { idempotencyKey: string }) => { failed.push(idempotencyKey); },
  };
  const provider = {
    sendText: async ({ text }: { text: string }) => { sent.push(text); },
  };

  const recovered = await recoverPendingOutbounds({
    conversationId: "conversation",
    revision: 4,
    repository: repository as never,
    provider: provider as never,
  });

  assert.equal(recovered, 1);
  assert.deepEqual(sent, ["Transferência confirmada"]);
  assert.deepEqual(marked, ["handoff-1"]);
  assert.deepEqual(failed, []);
});

test("keeps a failed recovery pending for the next queue retry", async () => {
  const failed: string[] = [];
  const repository = {
    listPendingOutboundDeliveries: async () => [{
      accountId: "account",
      providerConversationId: "provider-conversation",
      idempotencyKey: "reply-2",
      content: "Resposta canônica",
    }],
    markOutboundSent: async () => undefined,
    markOutboundFailed: async ({ idempotencyKey }: { idempotencyKey: string }) => { failed.push(idempotencyKey); },
  };

  await assert.rejects(recoverPendingOutbounds({
    conversationId: "conversation",
    revision: 5,
    repository: repository as never,
    provider: { sendText: async () => { throw new Error("provider unavailable"); } } as never,
  }), /provider unavailable/);
  assert.deepEqual(failed, ["reply-2"]);
});
