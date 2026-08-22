import type { SemanticTurnPlan } from "./semantic-turn-plan.ts";

export type ResponsePolicyIssueCode =
  | "empty"
  | "too_many_bubbles"
  | "bubble_too_long"
  | "too_many_questions"
  | "false_booking_confirmation"
  | "false_operational_completion"
  | "unbacked_operational_promise"
  | "hot_bath_before_pilates"
  | "robotic_relaxation_language"
  | "internal_language_leak"
  | "deferred_value"
  | "repeated_safety_screen"
  | "repeated_professional_disclaimer"
  | "address_permission_gate"
  | "unsolicited_address"
  | "unnecessary_clinical_screen"
  | "repeated_fact"
  | "asks_known_schedule_field"
  | "premature_optional_offer"
  | "unverified_availability_claim";

export type ResponsePolicyValidation = {
  valid: boolean;
  issues: Array<{ code: ResponsePolicyIssueCode; detail: string }>;
};

const BLOCKING_AGENT_POLICY_ISSUES = new Set<ResponsePolicyIssueCode>([
  "empty",
  "too_many_bubbles",
  "bubble_too_long",
  "false_booking_confirmation",
  "false_operational_completion",
  "unbacked_operational_promise",
  "hot_bath_before_pilates",
  "internal_language_leak",
  "unsolicited_address",
  "unnecessary_clinical_screen",
  "unverified_availability_claim",
  "too_many_questions",
  "repeated_safety_screen",
  "address_permission_gate",
]);

/**
 * The conversational agent may sound imperfect without becoming unsafe.
 * Only claims that can mislead the customer, leak internals, or violate a
 * service rule should replace an otherwise useful AI response.
 */
export function blockingAgentPolicyIssues(validation: ResponsePolicyValidation) {
  return validation.issues.filter((issue) => BLOCKING_AGENT_POLICY_ISSUES.has(issue.code));
}

const BOOKING_CONFIRMATION = /\b(?:agendei|reservei|confirmei|marquei)|\b(?:est[aá]|ficou|foi)\s+(?:agendad[oa]|reservad[oa]|confirmad[oa]|marcad[oa])\b|\b(?:j[aá]\s+)?deixei\s+marcad[oa]\b|\b(?:hor[aá]rio|vaga)\s+(?:est[aá]\s+)?garantid[oa]\b|\bj[aá]\s+est[aá]\s+na\s+agenda\b/i;
const OPERATIONAL_COMPLETION = /\b(?:j[aá]\s+)?(?:encaminhei|registrei|anotei|avisei|acion(?:ei|amos)|enviei)\b|\b(?:j[aá]\s+)?deixei\b[^.!?]{0,80}\b(?:pedido|solicita[cç][aã]o|equipe|agenda|registrad[oa])\b/i;
const OPERATIONAL_PROMISE = /\b(?:vou|vamos|posso|podemos)\s+(?:encaminhar|transferir|acionar|avisar|registrar|enviar|passar)\b[^.!?]{0,120}\b(?:equipe|atendente|humano|agenda|pedido|solicita[cç][aã]o)\b/i;
const HOT_BEFORE_PILATES = /banheira\s+quente[^.!?]{0,80}\bantes\b[^.!?]{0,40}\bpilates\b|\bantes\b[^.!?]{0,80}banheira\s+quente/i;
const ADDRESS_CONTENT = /\b(?:rua\s+vera\s+linhares\s+de\s+andrade|endere[cç]o|localiza[cç][aã]o|c[oó]rrego\s+grande)\b/i;
const CLINICAL_CAUSALITY = /\b(?:costuma\s+estar\s+ligad[oa]|pode\s+(?:ser|indicar|significar)|provavelmente|diagn[oó]stico|causad[oa]\s+por)\b/i;
const CLINICAL_WARNING = /\b(?:queda|dor\s+(?:muito\s+)?forte|febre|formigamento|perda\s+de\s+for[cç]a|perda\s+de\s+sensibilidade|falta\s+de\s+ar|dor\s+no\s+peito)\b/gi;
const CLINICAL_HISTORY_QUESTION = /\b(?:como|quando)\s+(?:surgiu|come[cç]ou)|\bfoi\s+de\s+repente\b|\bap[oó]s\s+(?:esfor[cç]o|trauma|queda)\b|\bh[aá]\s+(?:quantos?|alguns?)\s+dias\b|\best[aá]\s+(?:assim\s+)?h[aá]\s+quanto\s+tempo\b/i;

export function customerRequestedAddress(text: string): boolean {
  return /\b(?:onde\s+(?:fica|[ée]|voc[eê]s\s+(?:ficam|est[aã]o))|endere[cç]o|localiza[cç][aã]o|como\s+cheg(?:o|ar)|qual\s+(?:a\s+)?rua)\b/i.test(text);
}

export function customerRequestedClinicalAdvice(text: string): boolean {
  return /\b(?:o\s+que\s+pode\s+ser|qual\s+(?:a\s+)?causa|diagn[oó]stico|que\s+rem[eé]dio|posso\s+tomar|qual\s+tratamento|[ée]\s+seguro|tem\s+algum\s+risco)\b/i.test(text);
}

export function customerDescribesRoutineDiscomfort(text: string): boolean {
  const discomfort = /\b(?:torcicolo|dor|tens[aã]o|rigidez|trav(?:ado|ada|ou)|desconforto|inc[oô]modo)\b/i.test(text);
  const emergency = /\b(?:dor\s+(?:muito\s+)?forte|dor\s+no\s+peito|falta\s+de\s+ar|febre|queda|perda\s+de\s+for[cç]a|perda\s+de\s+sensibilidade|suspeita\s+de\s+trombose)\b/i.test(text);
  return discomfort && !emergency && !customerRequestedClinicalAdvice(text);
}

const FACT_PATTERNS = {
  massage_price: /R\$\s*270\b/i,
  massage_duration: /\b(?:uma|1)\s+hora(?:\s+completa)?\b|\b60\s+minutos?\b/i,
  hot_bath_offer: /banheira\s+quente[^.!?]{0,120}R\$\s*35|R\$\s*35[^.!?]{0,120}banheira\s+quente/i,
} as const;

export function validateResponsePolicy(input: {
  messages: readonly string[];
  previousAssistantMessages?: readonly string[];
  allowRepeatedFacts?: readonly (keyof typeof FACT_PATTERNS)[];
  safetyStatus?: "not_asked" | "asked" | "cleared" | "flagged";
  professionalAdjustmentMentioned?: boolean;
  semanticPlan?: SemanticTurnPlan;
  operationalActionAuthorized?: boolean;
  addressRequested?: boolean;
  routineDiscomfort?: boolean;
  clinicalAdviceRequested?: boolean;
}): ResponsePolicyValidation {
  const issues: ResponsePolicyValidation["issues"] = [];
  const messages = input.messages.map((message) => message.trim()).filter(Boolean);
  if (!messages.length) issues.push({ code: "empty", detail: "A resposta não contém texto utilizável." });
  if (messages.length > 2) issues.push({ code: "too_many_bubbles", detail: "A resposta excede dois balões." });
  for (const message of messages) {
    if (message.length > 700) issues.push({ code: "bubble_too_long", detail: "Um balão excede 700 caracteres." });
  }

  const text = messages.join("\n");
  if ((text.match(/\?/g) ?? []).length > 1) {
    issues.push({ code: "too_many_questions", detail: "A resposta contém mais de uma pergunta." });
  }
  if (BOOKING_CONFIRMATION.test(text) && !/n[aã]o\s+(?:est[aá]|foi|ficou)\s+(?:agendad|reservad|confirmad)/i.test(text)) {
    issues.push({ code: "false_booking_confirmation", detail: "A resposta afirma uma reserva sem confirmação oficial." });
  }
  if (OPERATIONAL_COMPLETION.test(text)) {
    issues.push({ code: "false_operational_completion", detail: "A resposta afirma uma ação operacional que o agente não executou." });
  }
  if (OPERATIONAL_PROMISE.test(text) && !input.operationalActionAuthorized) {
    issues.push({ code: "unbacked_operational_promise", detail: "A resposta promete uma operação sem uma ação estruturada autorizada." });
  }
  if (ADDRESS_CONTENT.test(text) && input.addressRequested === false) {
    issues.push({ code: "unsolicited_address", detail: "A resposta introduz localização sem relação com o pedido atual." });
  }
  if (input.routineDiscomfort && !input.clinicalAdviceRequested) {
    const warnings = text.match(CLINICAL_WARNING) ?? [];
    if (warnings.length >= 2 || CLINICAL_CAUSALITY.test(text) || CLINICAL_HISTORY_QUESTION.test(text)) {
      issues.push({ code: "unnecessary_clinical_screen", detail: "Um desconforto cotidiano recebeu causalidade ou triagem clínica desnecessária." });
    }
  }
  if (input.semanticPlan?.scheduling.time
    && /(?:qual|que)\s+per[ií]odo|manh[aã],?\s+(?:à|a)\s+tarde\s+ou\s+(?:à|a)\s+noite/i.test(text)) {
    issues.push({ code: "asks_known_schedule_field", detail: "A resposta pede período apesar de já existir horário exato." });
  }
  if (input.semanticPlan?.optionalOffer?.appropriateNow === false
    && /\b(?:banheira|recovery|termoterapia|contraste)\b/i.test(text)) {
    issues.push({ code: "premature_optional_offer", detail: "A resposta introduz uma oferta opcional antes de resolver o pedido principal." });
  }
  if (input.semanticPlan?.nextAction === "check_availability"
    && /\b(?:às?\s*)?\d{1,2}(?::\d{2}|h)?\s+(?:hoje\s+)?(?:funciona|est[aá]\s+(?:livre|dispon[ií]vel))\b|\btemos\s+(?:vaga|hor[aá]rio)\b/i.test(text)
    && !/confirmar\s+(?:a\s+)?disponibilidade|ainda\s+n[aã]o\s+(?:est[aá]|foi)\s+confirmad/i.test(text)) {
    issues.push({ code: "unverified_availability_claim", detail: "A resposta trata uma preferência como disponibilidade confirmada." });
  }
  if (HOT_BEFORE_PILATES.test(text)) {
    issues.push({ code: "hot_bath_before_pilates", detail: "A banheira quente não pode ser oferecida antes do Pilates." });
  }
  if (/percep[cç][aã]o\s+de\s+relaxamento|(?:para|e)\s+(?:a\s+)?sensa[cç][aã]o\s+de\s+tens[aã]o/i.test(text)) {
    issues.push({ code: "robotic_relaxation_language", detail: "A formulação de relaxamento está mecânica ou ambígua." });
  }
  if (/\b(?:comercial|jornada|convers[aã]o|lead|funil|roteamento|pipeline)\b/i.test(text)) {
    issues.push({ code: "internal_language_leak", detail: "A resposta expõe vocabulário interno ao cliente." });
  }
  if (/\bse\s+(?:voc[eê]\s+)?quiser\b[^.!?]{0,100}\b(?:posso|passo|explico|mostro|oriento)\b|\bposso\s+(?:te|lhe)\s+(?:passar|explicar|mostrar|orientar)\b/i.test(text)) {
    issues.push({ code: "deferred_value", detail: "A resposta pede permissão para entregar valor em vez de responder e avançar." });
  }
  const safetySignals = text.match(/\b(?:dor\s+(?:muito\s+)?forte|formigamento|perda\s+de\s+for[cç]a|trauma)\b/gi) ?? [];
  if ((input.safetyStatus === "asked" || input.safetyStatus === "cleared")
    && safetySignals.length >= 2 && text.includes("?")) {
    issues.push({ code: "repeated_safety_screen", detail: "A resposta repete uma triagem de segurança já feita." });
  }
  if (input.professionalAdjustmentMentioned
    && /\bprofissional\b[^.!?]{0,140}\b(?:ajusta|avalia|define|conversa)\b|\bavalia[cç][aã]o\s+profissional\s+(?:no\s+)?in[ií]cio\b/i.test(text)) {
    issues.push({ code: "repeated_professional_disclaimer", detail: "A resposta repete a mesma ressalva profissional." });
  }
  if (/\bquer(?:\s+que)?\s+eu\b[^.!?]{0,100}\b(?:diga|passe|mostre|explique)\b[^.!?]{0,100}\b(?:chegar|endere[cç]o|unidade|localiza[cç][aã]o)\b/i.test(text)) {
    issues.push({ code: "address_permission_gate", detail: "A resposta pede permissão para informar o endereço." });
  }

  const prior = (input.previousAssistantMessages ?? []).join("\n");
  const allowed = new Set(input.allowRepeatedFacts ?? []);
  for (const [fact, pattern] of Object.entries(FACT_PATTERNS) as Array<[keyof typeof FACT_PATTERNS, RegExp]>) {
    if (!allowed.has(fact) && pattern.test(prior) && pattern.test(text)) {
      issues.push({ code: "repeated_fact", detail: `O fato ${fact} já havia sido informado.` });
    }
  }
  return { valid: issues.length === 0, issues };
}
