import assert from "node:assert/strict";
import test from "node:test";

import { blockingAgentPolicyIssues, validateResponsePolicy } from "./response-policy-validator.ts";

test("accepts a concise grounded schedule handoff", () => {
  const result = validateResponsePolicy({ messages: [
    "Perfeito: Relaxante, amanhã, às 15:30. Vou encaminhar para a equipe confirmar a disponibilidade; o horário só fica reservado depois dessa confirmação.",
  ], operationalActionAuthorized: true });
  assert.equal(result.valid, true);
});

test("rejects false booking, multiple questions and hot bath before Pilates", () => {
  const result = validateResponsePolicy({ messages: [
    "Agendei sua massagem. Qual dia? Qual horário? Faça a banheira quente antes do Pilates.",
  ] });
  assert.equal(result.valid, false);
  assert.deepEqual(result.issues.map((issue) => issue.code), [
    "too_many_questions",
    "false_booking_confirmation",
    "hot_bath_before_pilates",
  ]);
});

test("recognizes common informal claims of a completed booking", () => {
  for (const message of [
    "Marquei para amanhã.",
    "Sua vaga está garantida.",
    "Já está na agenda.",
  ]) {
    const validation = validateResponsePolicy({ messages: [message] });
    assert.equal(validation.issues.some((issue) => issue.code === "false_booking_confirmation"), true);
  }
});

test("blocks claims that an operational request was already persisted", () => {
  for (const message of [
    "Já deixei o pedido para a equipe verificar.",
    "Encaminhei sua solicitação para a equipe.",
    "Avisei a equipe e registrei o horário.",
  ]) {
    const validation = validateResponsePolicy({ messages: [message] });
    assert.equal(validation.issues.some((issue) => issue.code === "false_operational_completion"), true, message);
    assert.equal(blockingAgentPolicyIssues(validation)
      .some((issue) => issue.code === "false_operational_completion"), true, message);
  }
  const unbacked = validateResponsePolicy({
    messages: ["Vou encaminhar o pedido para a equipe verificar a agenda e confirmar."],
  });
  assert.equal(unbacked.issues.some((issue) => issue.code === "unbacked_operational_promise"), true);
  assert.equal(validateResponsePolicy({
    messages: ["Vou encaminhar o pedido para a equipe verificar a agenda e confirmar."],
    operationalActionAuthorized: true,
  }).valid, true);
});

test("blocks clinical overreach and unsolicited address for routine discomfort", () => {
  const validation = validateResponsePolicy({
    messages: [
      "Torcicolo costuma estar ligado à tensão muscular. Se houve queda, febre ou perda de força, procure avaliação. Quer o endereço?",
    ],
    routineDiscomfort: true,
    clinicalAdviceRequested: false,
    addressRequested: false,
  });
  assert.equal(validation.issues.some((issue) => issue.code === "unnecessary_clinical_screen"), true);
  assert.equal(validation.issues.some((issue) => issue.code === "unsolicited_address"), true);
  assert.deepEqual(blockingAgentPolicyIssues(validation).map((issue) => issue.code), [
    "unsolicited_address",
    "unnecessary_clinical_screen",
  ]);
});

test("allows a natural service recommendation for routine discomfort", () => {
  const validation = validateResponsePolicy({
    messages: [
      "Poxa, isso é bem desconfortável. Para uma tensão localizada, a Massagem Miofascial costuma fazer mais sentido; se você também quer relaxar, a Massagem Relaxante pode ajudar. O profissional ajusta a abordagem quando você chegar.",
    ],
    routineDiscomfort: true,
    clinicalAdviceRequested: false,
    addressRequested: false,
  });
  assert.equal(validation.valid, true);
});

test("blocks a disguised clinical history interview for routine torticollis", () => {
  const validation = validateResponsePolicy({
    messages: [
      "A equipe pode orientar entre uma Massagem Relaxante e uma Massagem Miofascial. Como surgiu esse torcicolo: foi de repente, após esforço, ou está há alguns dias?",
    ],
    routineDiscomfort: true,
    clinicalAdviceRequested: false,
  });

  assert.equal(validation.valid, false);
  assert.equal(validation.issues.some((issue) => issue.code === "unnecessary_clinical_screen"), true);
});

test("rejects repeated commercial facts unless the caller explicitly allows them", () => {
  const previous = ["A Relaxante custa R$ 270 e dura 1 hora."];
  const messages = ["O valor é R$ 270 e a sessão ocupa uma hora completa."];
  const rejected = validateResponsePolicy({ messages, previousAssistantMessages: previous });
  assert.equal(rejected.valid, false);
  assert.equal(rejected.issues.filter((issue) => issue.code === "repeated_fact").length, 2);
  const allowed = validateResponsePolicy({ messages, previousAssistantMessages: previous,
    allowRepeatedFacts: ["massage_price", "massage_duration"] });
  assert.equal(allowed.valid, true);
});

test("flags language that asks permission instead of delivering value", () => {
  for (const message of [
    "Se quiser, eu posso te passar as opções.",
    "Se você quiser, te explico qual costuma fazer mais sentido.",
    "Posso te orientar sobre as massagens.",
  ]) {
    const validation = validateResponsePolicy({ messages: [message] });
    assert.equal(validation.issues.some((issue) => issue.code === "deferred_value"), true);
  }
  assert.equal(validateResponsePolicy({
    messages: ["Estas são as opções. Qual caminho parece melhor para você?"],
  }).valid, true);
});

test("blocks internal operational language from reaching the customer", () => {
  for (const message of [
    "Isso não impede uma avaliação comercial.",
    "Vamos continuar a jornada comercial.",
    "Você entrou no nosso funil de vendas.",
  ]) {
    const validation = validateResponsePolicy({ messages: [message] });
    assert.equal(validation.issues.some((issue) => issue.code === "internal_language_leak"), true, message);
  }
  assert.equal(validateResponsePolicy({
    messages: ["Entendi. Vamos encontrar a opção que combina melhor com o que você busca."],
  }).valid, true);
});

test("semantic plan blocks asking for period after an exact hour", () => {
  const validation = validateResponsePolicy({
    messages: ["Você prefere de manhã, à tarde ou à noite?"],
    semanticPlan: {
      primaryIntent: "scheduling", conversationAct: "continuation",
      requestedService: { family: "pilates", explicit: true },
      scheduling: { requested: true, dayText: "hoje", period: "afternoon", time: "14:00" },
      factsAlreadyProvided: ["service", "day", "time"], factsNeeded: [], unresolvedQuestions: [],
      nextAction: "check_availability", acknowledgeGreeting: false, confidence: "high",
    },
  });
  assert.equal(validation.issues.some((issue) => issue.code === "asks_known_schedule_field"), true);
});

test("semantic plan blocks an early recovery offer and unverified availability", () => {
  const semanticPlan = {
    primaryIntent: "scheduling" as const, conversationAct: "continuation" as const,
    requestedService: { family: "pilates" as const, explicit: true },
    scheduling: { requested: true, dayText: "hoje", period: "afternoon" as const, time: "14:00" },
    factsAlreadyProvided: ["service", "day", "time"], factsNeeded: [], unresolvedQuestions: [],
    nextAction: "check_availability" as const,
    optionalOffer: { id: "hot_bath" as const, appropriateNow: false, reason: "pedido principal pendente" },
    acknowledgeGreeting: false, confidence: "high" as const,
  };
  const validation = validateResponsePolicy({
    messages: ["Às 14h hoje funciona. Depois você pode fazer recovery na banheira quente."],
    semanticPlan,
  });
  assert.equal(validation.issues.some((issue) => issue.code === "premature_optional_offer"), true);
  assert.equal(validation.issues.some((issue) => issue.code === "unverified_availability_claim"), true);
});

test("agent treats style issues as advisory but still blocks unsafe operational claims", () => {
  const advisory = validateResponsePolicy({
    messages: ["Se quiser, posso repetir: a sessão custa R$ 270."],
    previousAssistantMessages: ["A sessão custa R$ 270."],
  });
  assert.deepEqual(blockingAgentPolicyIssues(advisory), []);

  const unsafe = validateResponsePolicy({ messages: ["Marquei sua massagem para hoje."] });
  assert.deepEqual(blockingAgentPolicyIssues(unsafe).map((issue) => issue.code), [
    "false_booking_confirmation",
  ]);
});
