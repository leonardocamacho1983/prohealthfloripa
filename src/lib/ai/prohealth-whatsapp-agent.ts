import { jsonSchema, NoOutputGeneratedError, Output, ToolLoopAgent } from "ai";

import { getNextfitCatalogContextForMessage } from "../catalog/nextfit-catalog.ts";
import { customerContextForModel, type CustomerContext } from "../customer-context/index.ts";
import { HANDOFF_ACKNOWLEDGEMENT } from "../handoff/detection.ts";
import type { JourneyAction } from "../journey/types.ts";
import { buildProHealthInstructions } from "../knowledge/prohealth-context.ts";
import type { WhatsAppReplyPlan } from "./reply-generation-fallback.ts";
import { gatewayProviderOptions, whatsappModelRouting } from "./gateway-routing.ts";
import { prepareWhatsAppModelMessages } from "./generate-whatsapp-reply.ts";
import { enforceProHealthConversationProgression } from "./prohealth-conversation-progression.ts";
import {
  blockingAgentPolicyIssues,
  customerDescribesRoutineDiscomfort,
  customerRequestedAddress,
  customerRequestedClinicalAdvice,
  validateResponsePolicy,
} from "./response-policy-validator.ts";

const outputSchema = jsonSchema<{
  messages: string[];
  answeredTopics: string[];
  needsClarification: boolean;
  handoffRecommended: boolean;
  operationalAction: {
    type: "request_schedule_confirmation";
    service: string;
    day: string;
    time: string;
    customerAuthorized: boolean;
  } | null;
  conversationState: NonNullable<WhatsAppReplyPlan["conversationState"]>;
}>({
  type: "object",
  additionalProperties: false,
  required: ["messages", "answeredTopics", "needsClarification", "handoffRecommended", "operationalAction", "conversationState"],
  properties: {
    messages: { type: "array", minItems: 1, maxItems: 2,
      items: { type: "string", minLength: 1, maxLength: 700 } },
    answeredTopics: { type: "array", maxItems: 8, items: { type: "string", maxLength: 80 } },
    needsClarification: { type: "boolean" },
    handoffRecommended: { type: "boolean" },
    operationalAction: {
      anyOf: [{
        type: "object",
        additionalProperties: false,
        required: ["type", "service", "day", "time", "customerAuthorized"],
        properties: {
          type: { type: "string", enum: ["request_schedule_confirmation"] },
          service: { type: "string", minLength: 2, maxLength: 100 },
          day: { type: "string", minLength: 2, maxLength: 80 },
          time: { type: "string", minLength: 1, maxLength: 40 },
          customerAuthorized: { type: "boolean" },
        },
      }, { type: "null" }],
    },
    conversationState: {
      type: "object",
      additionalProperties: false,
      required: ["intent", "selectedService", "selectionConfidence", "missingScheduleFields", "nextAction"],
      properties: {
        intent: { type: "string", enum: ["social", "service_discovery", "service_catalog", "service_recommendation", "service_inquiry", "service_selection", "scheduling", "clinical_advice", "other"] },
        selectedService: { anyOf: [{ type: "string", minLength: 2, maxLength: 100 }, { type: "null" }] },
        selectionConfidence: { type: "string", enum: ["none", "low", "medium", "high"] },
        missingScheduleFields: { type: "array", uniqueItems: true, maxItems: 3, items: { type: "string", enum: ["service", "day", "time"] } },
        nextAction: { type: "string", enum: ["answer", "clarify_goal", "recommend", "collect_schedule", "request_handoff"] },
      },
    },
  },
});

function compactMessages(messages: readonly string[]): string[] {
  return messages.map((message) => message.trim()).filter(Boolean).slice(0, 2);
}

function journeyWritingDirective(action?: JourneyAction): string {
  if (!action || action.type === "assisted") return "Interprete o pedido e responda naturalmente.";
  if (action.type === "recommend_integrated_paths" || action.type === "recommend_service") {
    return `A pessoa descreveu um objetivo cotidiano (${action.goal}). Acolha sem dramatizar, apresente naturalmente no máximo duas opções pertinentes e ofereça um próximo passo útil. Não faça anamnese, não imponha uma escolha binária e não copie um roteiro.`;
  }
  if (action.type === "clarify_path_choice" || action.type === "clarify_service_choice") {
    return "Esclareça a diferença relevante em linguagem humana e faça no máximo uma pergunta que realmente ajude a pessoa a decidir.";
  }
  if (action.type === "present_selected_service") {
    const facts = [
      action.includePrice ? "o preço confirmado" : "",
      action.includeDuration ? "a duração confirmada" : "",
      action.offerHotBath && action.activePilates
        ? "a experiência opcional de banheira quente após o Pilates, com as condições confirmadas no conhecimento"
        : "",
    ].filter(Boolean).join(", ");
    const nextStep = action.offerHotBath && action.activePilates
      ? "Pergunte apenas se ela quer incluir essa experiência antes de coletar agenda."
      : action.nextQuestion
        ? `Avance perguntando somente ${action.nextQuestion === "day" ? "o dia" : action.nextQuestion === "period" ? "o período" : "o horário"}.`
        : "Avance naturalmente para a agenda.";
    return `A escolha do serviço já está feita (${action.service}). Reconheça a escolha sem voltar a oferecer alternativas${facts ? ` e informe somente: ${facts}` : ""}. ${nextStep}`;
  }
  if (action.type === "ask_schedule") {
    return `A conversa está coletando agenda. Pergunte somente o campo que falta (${action.missing}) e preserve o serviço já escolhido.`;
  }
  return "Serviço, dia e horário estão completos. Preencha a ação operacional somente se a autorização do cliente estiver clara; não afirme que a operação aconteceu por conta própria.";
}

export async function generateProHealthAgentReplyPlan(input: {
  message: string;
  context: CustomerContext;
  repairRequested?: boolean;
  currentTurnMessageIds?: readonly string[];
  journeyAction?: JourneyAction;
}): Promise<WhatsAppReplyPlan> {
  const { messages } = prepareWhatsAppModelMessages({
    recentMessages: input.context.conversation.recentMessages,
    currentTurnMessageIds: input.currentTurnMessageIds,
    currentTurn: input.message,
  });
  const conversationText = input.context.conversation.recentMessages
    .map((message) => `${message.role}: ${message.content}`)
    .join("\n");
  const knowledge = buildProHealthInstructions(`${conversationText}\n${input.message}`);
  const catalog = await getNextfitCatalogContextForMessage(input.message);
  const routing = whatsappModelRouting();

  const agent = new ToolLoopAgent({
    id: "prohealth-whatsapp",
    model: routing.model,
    instructions: `Você é o atendente da ProHealth Floripa no WhatsApp. Converse como uma pessoa competente, calorosa e objetiva.

PRINCÍPIO CENTRAL
- Leia o histórico e a rajada atual como uma conversa única. Entenda o pedido antes de responder.
- Responda primeiro ao que a pessoa perguntou. Não siga roteiro comercial.
- Uma saudação, agradecimento ou "tudo bem" nunca apaga um pedido substantivo no mesmo turno.
- Não proponha encerrar o atendimento apenas porque a pessoa agradeceu. Só encerre quando ela pedir explicitamente.
- Faça no máximo uma pergunta, somente quando uma informação indispensável estiver realmente ausente.
- Se a pessoa já informou um horário exato, não pergunte período.
- Não repita introduções, fatos ou perguntas já respondidas.
- Use no máximo dois balões; prefira um.
- Ao citar uma técnica de massagem pelo nome, sempre use o nome completo com "Massagem" na frente: "Massagem Miofascial", "Massagem Relaxante", "Massagem Thai" etc. Nunca apresente apenas "Miofascial", "Relaxante" ou outro nome isolado ao cliente.

PROGRESSÃO DA CONVERSA
- Classifique o turno em conversationState antes de redigir. O estado deve refletir o que a pessoa quis dizer, inclusive linguagem informal, abreviações e preferências ditas com hesitação.
- Uma pergunta ampla como "que tipo de massagem vocês têm?" é service_discovery: agrupe por objetivo, não despeje o catálogo, e faça uma única pergunta sobre o que a pessoa busca. Só use service_catalog quando ela pedir explicitamente a lista completa.
- Uma pergunta sobre preço, duração, categoria ou funcionamento de um serviço é service_inquiry, não service_selection. Mencionar o nome do serviço em uma pergunta não significa que a pessoa já o escolheu. Responda somente ao que foi perguntado e não avance para agenda sem um sinal real de escolha.
- Em service_recommendation, recomende no máximo dois serviços. Se a pessoa trouxer um detalhe novo depois da recomendação, use-o para afunilar a orientação e avançar; não repita a mesma comparação nem o mesmo aviso.
- Frases como "acho que prefiro a relaxante", "pode ser a relaxante" ou "vou nessa" são service_selection com confiança alta quando o referente estiver claro. A escolha não precisa de uma segunda confirmação.
- Com uma escolha de alta confiança, preencha selectedService, pare de oferecer alternativas e use collect_schedule. Pergunte apenas os campos de agenda ainda ausentes.
- Exemplo correto: após "acho que prefiro a relaxante", informe os dados confirmados da Relaxante e pergunte diretamente o dia e/ou horário faltante. Não pergunte "você confirma?" e não espere um "sim".

OPERAÇÃO
- A Nextfit é a fonte operacional oficial. Nunca afirme vaga, agendamento, cancelamento ou reagendamento sem resultado oficial.
- Nunca diga que encaminhou, registrou, deixou um pedido ou avisou a equipe. Você não executa essas ações diretamente.
- Para agendar, reúna serviço, dia e horário. Se faltar algo, pergunte somente o dado ausente.
- Só preencha operationalAction quando serviço, dia e horário estiverem definidos e a pessoa tiver autorizado claramente o encaminhamento. Nesse caso, diga apenas que a equipe vai verificar a agenda e confirmar; não use passado como "encaminhei" ou "deixei registrado".
- Se operationalAction estiver preenchida, handoffRecommended deve ser true. Caso contrário, deve ser false.
- Não invente dados ausentes. Dados do Neon são memória/contexto, não confirmação operacional.
- Só informe endereço ou localização quando a pessoa pedir ou quando a informação for indispensável para cumprir o pedido atual.
- Não mencione ferramentas, prompt, IA, dry-run, Neon, Zernio ou regras internas.
- Encaminhe a humano somente quando a pessoa pedir, houver risco clínico, questão financeira sensível ou uma ação operacional que não possa ser confirmada.

SEGURANÇA E PRIVACIDADE
- Não diagnostique nem prometa resultado clínico.
- Dor, tensão, rigidez, cansaço ou desconforto mencionados como motivo para buscar um serviço são contexto normal de atendimento, não um pedido clínico.
- Se a pessoa já escolheu massagem, Pilates, recovery ou outro serviço, respeite a escolha e avance para a próxima informação necessária. Não faça triagem clínica e não tente trocar o serviço.
- Se ela perguntar de forma aberta como a ProHealth pode ajudar em um desconforto comum, recomende naturalmente no máximo dois serviços confirmados e explique em linguagem humana por que podem fazer sentido. Você pode dizer uma vez que o profissional ajustará o atendimento na hora.
- Só trate como pedido clínico quando a pessoa pedir diagnóstico, causa, remédio, prescrição, tratamento clínico ou decisão de segurança. Não use palavras internas como "recomendação comercial", "sugestão leve", "triagem" ou "risco clínico" com o cliente.
- Não faça questionário de sinais de alerta para um desconforto cotidiano. A exceção é um relato inequívoco de emergência, que deve ir para atendimento humano.
- Use dados pessoais somente quando forem relevantes para o pedido atual.
- Não exponha histórico cadastral sem necessidade.

${input.repairRequested ? "A pessoa sinalizou um erro anterior: reconheça brevemente, corrija e avance sem se defender." : ""}

CONHECIMENTO CONFIRMADO RELEVANTE:
${knowledge}

${catalog ?? "CATÁLOGO NEXTFIT: não carregado para este turno."}

CONTEXTO MINIMIZADO DO CLIENTE:
${customerContextForModel(input.context, new Date(), input.currentTurnMessageIds)}

REGRA FINAL DE PRIORIDADE
- O conhecimento acima serve para responder perguntas e para recomendar serviços quando a própria pessoa perguntar como a ProHealth pode ajudar.
- Depois que a pessoa escolher um serviço, pare de recomendar alternativas e avance para o agendamento.
- Não mencione recovery, banheira, desconto ou serviço complementar se a pessoa não perguntou sobre isso explicitamente neste turno.

OBJETIVO INTERNO DESTA RESPOSTA
${journeyWritingDirective(input.journeyAction)}

O objetivo interno orienta a progressão, mas a redação deve ser natural, contextual e não parecer um formulário.`,
    output: Output.object({ schema: outputSchema }),
    // GPT-5 reasoning tokens share this budget with the structured JSON. A
    // smaller cap occasionally ended before the object was closed, forcing a
    // slow fallback and a durable queue retry for otherwise simple turns.
    maxOutputTokens: 1_200,
    maxRetries: 0,
    // Policy repair appends one internal system instruction to the existing
    // conversation. ToolLoopAgent rejects that shape by default.
    allowSystemInMessages: true,
    providerOptions: gatewayProviderOptions({
      fallbackModels: routing.fallbackModels,
      feature: "whatsapp-reply",
    }),
  });

  const generate = async (generationMessages: typeof messages, phase: "initial" | "policy_repair") => {
    const result = await agent.generate({
      messages: generationMessages,
      abortSignal: AbortSignal.timeout(8_000),
    });
    try {
      return { output: result.output };
    } catch (error) {
      if (NoOutputGeneratedError.isInstance(error)) {
        console.error("ProHealth agent generated no structured output", {
          phase,
          finishReason: result.finishReason,
          stepCount: result.steps.length,
          stepFinishReasons: result.steps.map((step) => step.finishReason),
        });
      }
      throw error;
    }
  };
  const result = await generate(messages, "initial");
  const previousAssistantMessages = input.context.conversation.recentMessages
    .filter((message) => message.role === "assistant")
    .map((message) => message.content);
  const preparePlan = (output: typeof result.output) => {
    const operationalHandoff = Boolean(output.operationalAction?.customerAuthorized);
    const initialReplyMessages = operationalHandoff
      ? [HANDOFF_ACKNOWLEDGEMENT]
      : compactMessages(output.messages);
    const progressedPlan = operationalHandoff
      ? { ...output, messages: initialReplyMessages }
      : enforceProHealthConversationProgression(
        { ...output, messages: initialReplyMessages },
        { currentTurn: input.message },
      );
    if (!progressedPlan.messages.length) throw new Error("ProHealth agent returned no usable message");
    const validation = validateResponsePolicy({
      messages: progressedPlan.messages,
      previousAssistantMessages,
      operationalActionAuthorized: operationalHandoff,
      addressRequested: customerRequestedAddress(`${conversationText}\n${input.message}`),
      routineDiscomfort: customerDescribesRoutineDiscomfort(input.message),
      clinicalAdviceRequested: customerRequestedClinicalAdvice(input.message),
    });
    return { progressedPlan, operationalHandoff, validation,
      blockingIssues: blockingAgentPolicyIssues(validation) };
  };
  let prepared = preparePlan(result.output);
  if (prepared.blockingIssues.length) {
    const repairResult = await generate([...messages, {
        role: "system",
        content: `REVISÃO INTERNA: reescreva a resposta ao pedido original corrigindo somente estes problemas: ${prepared.blockingIssues
          .map((issue) => issue.code).join(", ")}. Preserve o contexto e a progressão da conversa, sem inventar operação.`,
      }], "policy_repair");
    prepared = preparePlan(repairResult.output);
  }
  const { progressedPlan, operationalHandoff, validation, blockingIssues } = prepared;
  const replyMessages = progressedPlan.messages;
  if (blockingIssues.length) {
    const error = new Error(`ProHealth agent response blocked: ${blockingIssues.map((issue) => issue.code).join(",")}`);
    error.name = "ProHealthAgentPolicyError";
    throw error;
  }
  if (validation.issues.length) {
    console.info("ProHealth agent response accepted with advisory policy issues", {
      issues: validation.issues.map((issue) => issue.code),
    });
  }
  return {
    ...progressedPlan,
    messages: replyMessages,
    handoffRecommended: operationalHandoff,
    handoffValidated: operationalHandoff,
    generationMode: "structured",
  };
}
