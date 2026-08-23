import assert from "node:assert/strict";
import test from "node:test";

import { HANDOFF_ACKNOWLEDGEMENT } from "../handoff/detection.ts";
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
      content: HANDOFF_ACKNOWLEDGEMENT,
      conversationStatus: "human_requested" as const,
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
  assert.deepEqual(sent, [HANDOFF_ACKNOWLEDGEMENT]);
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
      conversationStatus: "active" as const,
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

test("never recovers a handoff acknowledgement while agent ownership is still active", async () => {
  let sent = false;
  let marked = false;
  const repository = {
    listPendingOutboundDeliveries: async () => [{
      accountId: "account",
      providerConversationId: "provider-conversation",
      idempotencyKey: "handoff-without-ownership",
      content: HANDOFF_ACKNOWLEDGEMENT,
      conversationStatus: "active" as const,
    }],
    markOutboundSent: async () => { marked = true; },
    markOutboundFailed: async () => undefined,
  };

  const recovered = await recoverPendingOutbounds({
    conversationId: "conversation",
    revision: 6,
    repository: repository as never,
    provider: { sendText: async () => { sent = true; } } as never,
  });

  assert.equal(recovered, 0);
  assert.equal(sent, false);
  assert.equal(marked, false);
});

test("never recovers an ordinary agent reply after human ownership starts", async () => {
  let sent = false;
  const repository = {
    listPendingOutboundDeliveries: async () => [{
      accountId: "account",
      providerConversationId: "provider-conversation",
      idempotencyKey: "stale-agent-reply",
      content: "Resposta que perdeu a corrida para o handoff",
      conversationStatus: "human_active" as const,
    }],
    markOutboundSent: async () => undefined,
    markOutboundFailed: async () => undefined,
  };

  const recovered = await recoverPendingOutbounds({
    conversationId: "conversation",
    revision: 7,
    repository: repository as never,
    provider: { sendText: async () => { sent = true; } } as never,
  });

  assert.equal(recovered, 0);
  assert.equal(sent, false);
});
