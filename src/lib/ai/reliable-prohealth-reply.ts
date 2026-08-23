import type { CustomerContext } from "../customer-context/index.ts";
import type { JourneyAction } from "../journey/types.ts";
import type { SemanticTurnPlan } from "./semantic-turn-plan.ts";
import { generateWhatsAppReplyPlan } from "./generate-whatsapp-reply.ts";
import { buildDirectMassageInquiryPlan } from "./prohealth-conversation-progression.ts";
import { generateProHealthAgentReplyPlan } from "./prohealth-whatsapp-agent.ts";
import type { WhatsAppReplyPlan } from "./reply-generation-fallback.ts";

export type ProHealthReplyInput = {
  message: string;
  context: CustomerContext;
  repairRequested?: boolean;
  currentTurnMessageIds?: readonly string[];
  semanticPlan?: SemanticTurnPlan;
  journeyAction?: JourneyAction;
};

type ReplyGenerator = (input: ProHealthReplyInput) => Promise<WhatsAppReplyPlan>;

const PILATES_TRIAL = /\b(?:aula\s+)?experimental\b/i;
const PILATES_NOVICE = /\b(?:nunca\s+(?:fiz|pratiquei)|primeira\s+vez|iniciante|come[cç](?:ando|ar))\b/i;
const SCHEDULE_DETAIL = /\b(?:hoje|amanh[aã]|segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado|domingo|manh[aã]|tarde|noite|\d{1,2}(?::\d{2}|h\d{0,2}))\b/i;

function buildDirectPilatesTrialReply(input: ProHealthReplyInput): WhatsAppReplyPlan | undefined {
  const text = input.message;
  const pilatesContext = /\bpilates\b/i.test(text)
    || input.context.conversation.openIntent === "pilates";
  if (!pilatesContext || !PILATES_TRIAL.test(text) || !PILATES_NOVICE.test(text)
    || SCHEDULE_DETAIL.test(text)) return undefined;

  return {
    messages: [
      "Tem sim! A aula experimental de Pilates é gratuita. Como você nunca fez, ela é uma boa forma de conhecer o método. Qual dia fica melhor para você?",
    ],
    answeredTopics: ["aula experimental de Pilates", "primeira experiência"],
    needsClarification: true,
    handoffRecommended: false,
    conversationState: {
      intent: "scheduling",
      selectedService: "Pilates",
      selectionConfidence: "high",
      missingScheduleFields: ["day", "time"],
      nextAction: "collect_schedule",
    },
  };
}

/**
 * Keeps an empty or malformed structured-agent response inside the same queue
 * delivery. Retrying the durable message is reserved for failures that also
 * defeat the mature conversational generator and its deterministic fallback.
 */
export async function generateReliableProHealthReplyPlan(
  input: ProHealthReplyInput,
  dependencies: { primary?: ReplyGenerator; fallback?: ReplyGenerator } = {},
): Promise<WhatsAppReplyPlan> {
  const directInquiry = buildDirectMassageInquiryPlan(input.message);
  if (directInquiry) {
    return { ...directInquiry, generationMode: "deterministic_fallback" };
  }
  const directPilatesTrial = buildDirectPilatesTrialReply(input);
  if (directPilatesTrial) {
    return { ...directPilatesTrial, generationMode: "deterministic_fallback" };
  }

  const primary = dependencies.primary ?? generateProHealthAgentReplyPlan;
  const fallback = dependencies.fallback ?? generateWhatsAppReplyPlan;

  try {
    return await primary(input);
  } catch (error) {
    console.warn("Structured ProHealth agent failed; using grounded reply fallback", {
      error: error instanceof Error ? error.name : "UnknownError",
    });
    return fallback(input);
  }
}
