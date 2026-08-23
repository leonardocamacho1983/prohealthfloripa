import assert from "node:assert/strict";
import test from "node:test";

import type { CustomerContext } from "../customer-context/index.ts";
import { generateReliableProHealthReplyPlan } from "./reliable-prohealth-reply.ts";

const context = {
  identity: { relationshipStatus: "unknown" },
  conversation: { recentMessages: [] },
  customer: {},
} satisfies CustomerContext;

test("answers a confirmed price and duration inquiry without calling a model", async () => {
  let primaryCalls = 0;
  let fallbackCalls = 0;
  const result = await generateReliableProHealthReplyPlan({
    message: "Mensagem 1: Oi quanto custa a massagem relaxante e quanto tempo dura?",
    context,
  }, {
    primary: async () => {
      primaryCalls += 1;
      throw new Error("primary should not run");
    },
    fallback: async () => {
      fallbackCalls += 1;
      throw new Error("fallback should not run");
    },
  });

  assert.equal(primaryCalls, 0);
  assert.equal(fallbackCalls, 0);
  assert.deepEqual(result.messages, [
    "Oi! A Massagem Relaxante custa R$ 270 no atendimento avulso e dura 1 hora.",
  ]);
  assert.equal(result.conversationState?.intent, "service_inquiry");
});

test("falls back inside the same delivery when the structured agent produces no output", async () => {
  let fallbackCalls = 0;
  const result = await generateReliableProHealthReplyPlan({
    message: "Estou com torcicolo",
    context,
  }, {
    primary: async () => {
      const error = new Error("No output generated");
      error.name = "AI_NoOutputGeneratedError";
      throw error;
    },
    fallback: async () => {
      fallbackCalls += 1;
      return {
        messages: ["Poxa, isso é bem desconfortável. A Massagem Miofascial costuma fazer mais sentido para uma tensão localizada."],
        answeredTopics: ["routine_discomfort"],
        needsClarification: false,
        handoffRecommended: false,
        generationMode: "deterministic_fallback",
      };
    },
  });

  assert.equal(fallbackCalls, 1);
  assert.equal(result.handoffRecommended, false);
  assert.doesNotMatch(result.messages.join("\n"), /atendimento humano|passando sua conversa/i);
});

test("does not call the fallback when the structured agent succeeds", async () => {
  let fallbackCalls = 0;
  const result = await generateReliableProHealthReplyPlan({ message: "Oi", context }, {
    primary: async () => ({
      messages: ["Oi! Como posso ajudar?"], answeredTopics: ["greeting"],
      needsClarification: true, handoffRecommended: false,
    }),
    fallback: async () => {
      fallbackCalls += 1;
      throw new Error("fallback should not run");
    },
  });

  assert.equal(fallbackCalls, 0);
  assert.deepEqual(result.messages, ["Oi! Como posso ajudar?"]);
});
