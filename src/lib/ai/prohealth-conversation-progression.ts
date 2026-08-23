import { analyzeMassageRequest, buildConfirmedMassageAnswer } from "../knowledge/massage-catalog-semantics.ts";
import type { WhatsAppReplyPlan } from "./reply-generation-fallback.ts";

const MASSAGE_DISCOVERY_REPLY =
  "Temos massagens voltadas para relaxamento, tensões musculares, recuperação esportiva e também algumas técnicas especiais. Você busca mais relaxar, aliviar alguma região específica ou recuperar o corpo depois de atividade física?";

function schedulingQuestion(missingFields: readonly ("service" | "day" | "time")[]): string | undefined {
  const missing = new Set(missingFields);
  if (missing.has("day") && missing.has("time")) return "Qual dia e horário funcionam melhor para você?";
  if (missing.has("day")) return "Qual dia funciona melhor para você?";
  if (missing.has("time")) return "Qual horário funciona melhor para você?";
  return undefined;
}

const PRICE_QUESTION = /\b(?:quanto\s+(?:custa|fica|sai)|pre[cç]o|valor)\b/i;
const DURATION_QUESTION = /\b(?:quanto\s+tempo|dura[cç][aã]o|dura)\b/i;
const EXPLICIT_SERVICE_SELECTION = /\b(?:(?:quero|queria|gostaria)\s+(?!(?:saber|entender|consultar|ver)\b)(?:fazer|marcar|agendar|experimentar|um|uma|a|massagem)\b|prefiro|escolho|fico\s+com|pode\s+ser|vou\s+nessa)\b/i;
const UNHANDLED_INQUIRY_TOPIC = /\b(?:como\s+funciona|benef[ií]cios?|indicad[ao]|categoria|diferen[cç]a|endere[cç]o|onde|localiza[cç][aã]o|hor[aá]rio|disponibilidade|pilates|fisio\w*|recovery|termoterapia|banheira|pagamento|pacote|contrato)\b/i;

export function buildDirectMassageInquiryPlan(currentTurn: string): WhatsAppReplyPlan | undefined {
  const asksPrice = PRICE_QUESTION.test(currentTurn);
  const asksDuration = DURATION_QUESTION.test(currentTurn);
  if ((!asksPrice && !asksDuration)
    || EXPLICIT_SERVICE_SELECTION.test(currentTurn)
    || UNHANDLED_INQUIRY_TOPIC.test(currentTurn)) return undefined;

  const analysis = analyzeMassageRequest(currentTurn);
  if (analysis.mentions.length !== 1 || analysis.needsClarification) return undefined;
  const mention = analysis.mentions[0]!;
  if (asksDuration && !mention.duration) return undefined;

  const qualifiedName = /^massagem\b/i.test(mention.canonicalName)
    ? mention.canonicalName
    : `Massagem ${mention.canonicalName}`;
  const service = `A ${qualifiedName}`;
  const facts = [
    ...(asksPrice ? [`custa ${mention.singlePrice} no atendimento avulso`] : []),
    ...(asksDuration ? [`dura ${mention.duration}`] : []),
  ];
  const answer = facts.length === 2
    ? `${service} ${facts[0]} e ${facts[1]}.`
    : `${service} ${facts[0]}.`;
  const message = /\b(?:oi|ol[aá])\b/i.test(currentTurn) ? `Oi! ${answer}` : answer;
  return {
    messages: [message],
    answeredTopics: [
      ...(asksPrice ? ["preço do serviço"] : []),
      ...(asksDuration ? ["duração do serviço"] : []),
    ],
    needsClarification: false,
    handoffRecommended: false,
    conversationState: {
      intent: "service_inquiry",
      selectedService: null,
      selectionConfidence: "none",
      missingScheduleFields: ["service", "day", "time"],
      nextAction: "answer",
    },
  };
}

/** Intent and selection come from the AI; this layer only prevents UX regressions. */
export function enforceProHealthConversationProgression(
  plan: WhatsAppReplyPlan,
  options: { currentTurn?: string } = {},
): WhatsAppReplyPlan {
  const state = plan.conversationState;
  if (!state) return plan;

  const directInquiry = options.currentTurn
    ? buildDirectMassageInquiryPlan(options.currentTurn)
    : undefined;
  if (directInquiry) {
    return {
      ...plan,
      ...directInquiry,
      answeredTopics: [...new Set([...plan.answeredTopics, ...directInquiry.answeredTopics])],
    };
  }

  if (state.intent === "service_discovery" && state.nextAction === "clarify_goal") {
    return { ...plan, messages: [MASSAGE_DISCOVERY_REPLY], needsClarification: true };
  }

  const confidentSelection = state.intent === "service_selection"
    && state.selectionConfidence === "high"
    && state.selectedService
    && state.nextAction === "collect_schedule";
  if (!confidentSelection) return plan;

  const analysis = analyzeMassageRequest(state.selectedService!);
  const confirmedAnswer = buildConfirmedMassageAnswer(analysis);
  const question = schedulingQuestion(state.missingScheduleFields);
  if (!confirmedAnswer || !question) return plan;

  return {
    ...plan,
    messages: [`Perfeito, seguimos com a ${state.selectedService}. ${confirmedAnswer}${analysis.mentions[0]?.duration ? "" : " O atendimento ocupa 1 hora completa."} ${question}`],
    answeredTopics: [...new Set([...plan.answeredTopics, "serviço escolhido"])],
    needsClarification: true,
  };
}
