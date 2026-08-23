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
