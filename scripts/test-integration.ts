import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { neon } from "@neondatabase/serverless";

import { splitSqlStatements } from "../src/lib/database/split-sql-statements.ts";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl) {
  if (process.env.REQUIRE_TEST_DATABASE_URL === "1") {
    throw new Error("TEST_DATABASE_URL is required for integration verification.");
  }
  console.info("Integration database test skipped: TEST_DATABASE_URL is not configured.");
  process.exit(0);
}

const database = `prohealth_test_${randomBytes(8).toString("hex")}`;
if (!/^prohealth_test_[a-f0-9]{16}$/.test(database)) throw new Error("Unsafe test database name");
if (process.env.DATABASE_URL && process.env.DATABASE_URL === databaseUrl) {
  throw new Error("TEST_DATABASE_URL must not reuse DATABASE_URL.");
}
if (
  process.env.TEST_NEON_PROJECT_ID
  && process.env.DATABASE_NEON_PROJECT_ID
  && process.env.TEST_NEON_PROJECT_ID === process.env.DATABASE_NEON_PROJECT_ID
) {
  throw new Error("TEST_DATABASE_URL must use a Neon project separate from DATABASE_URL.");
}
const adminSql = neon(databaseUrl);
await adminSql.query(`CREATE DATABASE "${database}"`);
const scopedUrl = new URL(databaseUrl);
scopedUrl.pathname = `/${database}`;
const sql = neon(scopedUrl.toString());

try {
  const migrations = Array.from({ length: 22 }, (_, index) => String(index + 1).padStart(4, "0"));
  const directory = fileURLToPath(new URL("../migrations/", import.meta.url));
  const names = [
    "customer_context", "handoffs", "conversation_orchestration", "nextfit_catalog_cache", "auth_audit",
    "inbox_productivity", "metrics_notifications", "conversation_revision_integrity", "training_mode",
    "conversation_journey_state", "conversation_journey_dialogue", "attendant_availability",
    "reliable_handoff_operations", "training_governance", "conversation_workflow",
    "notification_delivery_observability", "sla_engine", "outcomes_surveys_promises",
    "knowledge_governance", "evaluation_and_workforce", "conversation_burst_batching",
    "handoff_return_to_agent",
  ];
  for (let index = 0; index < migrations.length; index += 1) {
    const file = `${migrations[index]}_${names[index]}.sql`;
    const statements = splitSqlStatements(await readFile(`${directory}${file}`, "utf8"));
    await sql.transaction(statements.map((statement) => sql.query(statement)));
  }
  // Reapply the additive release to prove migration idempotency.
  for (let index = 14; index < migrations.length; index += 1) {
    const file = `${migrations[index]}_${names[index]}.sql`;
    const statements = splitSqlStatements(await readFile(`${directory}${file}`, "utf8"));
    await sql.transaction(statements.map((statement) => sql.query(statement)));
  }
  const rows = await sql`SELECT
    to_regclass('conversation_events') IS NOT NULL events,
    to_regclass('notification_delivery_attempts') IS NOT NULL deliveries,
    to_regclass('conversation_sla') IS NOT NULL sla,
    to_regclass('conversation_outcomes') IS NOT NULL outcomes,
    to_regclass('conversation_promises') IS NOT NULL promises,
    to_regclass('knowledge_versions') IS NOT NULL knowledge,
    to_regclass('evaluation_runs') IS NOT NULL evaluations,
    to_regclass('attendant_presence') IS NOT NULL workforce` as Array<Record<string, boolean>>;
  if (!rows[0] || Object.values(rows[0]).some((value) => value !== true)) {
    throw new Error("Integration schema validation failed");
  }
  process.env.DATABASE_URL = scopedUrl.toString();
  const { NeonConversationRepository } = await import("../src/lib/conversations/neon-repository.ts");
  const repository = new NeonConversationRepository();
  const contacts = await sql`INSERT INTO contacts (phone_number) VALUES ('+15550000001') RETURNING id` as Array<{ id: string }>;
  const conversations = await sql`INSERT INTO conversations (contact_id, status, provider_account_id,
      provider_conversation_id, handoff_reason, handoff_source, handoff_reason_id, handoff_requested_at,
      assigned_attendant_user_id, assignment_version)
    VALUES (${contacts[0].id}, 'human_requested', 'account-test', 'provider-test', 'Teste', 'customer',
      'customer_requested_human', now(), 'attendant-test', 4) RETURNING id` as Array<{ id: string }>;
  const conversationId = conversations[0].id;
  await repository.takeHandoff(conversationId, { userId: "attendant-test", label: "Atendente teste" });
  await sql`INSERT INTO messages (conversation_id, direction, role, content, input_revision)
    VALUES (${conversationId}, 'inbound', 'user', 'Pergunta pendente', 1)`;
  await sql`UPDATE conversations SET inbound_revision=1, processed_revision=0, last_message_at=now()
    WHERE id=${conversationId}`;
  const returned = await repository.returnToAgent({ conversationId, actorUserId: "attendant-test",
    actorLabel: "Atendente teste", actorCanForce: false, expectedAssignmentVersion: 5,
    idempotencyKey: `integration-return:${conversationId}:5` });
  if (!returned.shouldQueue || returned.observedRevision !== 1) {
    throw new Error("Return-to-agent did not preserve the pending customer message");
  }
  const repeatedReturn = await repository.returnToAgent({ conversationId, actorUserId: "attendant-test",
    actorLabel: "Atendente teste", actorCanForce: false, expectedAssignmentVersion: 5,
    idempotencyKey: `integration-return:${conversationId}:5` });
  if (!repeatedReturn.shouldQueue || repeatedReturn.observedRevision !== 1) {
    throw new Error("Return-to-agent is not idempotent");
  }
  const states = await sql`SELECT status, inbound_revision, processed_revision, next_process_at
    FROM conversations WHERE id=${conversationId}` as Array<{
      status: string; inbound_revision: string | number; processed_revision: string | number; next_process_at: Date | null }>;
  if (states[0]?.status !== "active" || Number(states[0].processed_revision) !== 0 || !states[0].next_process_at) {
    throw new Error("Returned conversation state is inconsistent");
  }
  const closeContacts = await sql`INSERT INTO contacts (phone_number) VALUES ('+15550000002') RETURNING id` as Array<{ id: string }>;
  const closeConversations = await sql`INSERT INTO conversations (contact_id, status, provider_account_id,
      provider_conversation_id, assigned_attendant_user_id, assignment_version, inbound_revision, processed_revision)
    VALUES (${closeContacts[0].id}, 'human_active', 'account-test', 'provider-close-test',
      'attendant-test', 2, 1, 0) RETURNING id` as Array<{ id: string }>;
  const closureReasons = await sql`SELECT id, label FROM conversation_reason_catalog
    WHERE category='human_closure' AND active=true ORDER BY sort_order LIMIT 1` as Array<{ id: string; label: string }>;
  let staleCloseRejected = false;
  try {
    await repository.closeHandoff({ conversationId: closeConversations[0].id,
      actorUserId: "attendant-test", actorLabel: "Atendente teste", expectedAssignmentVersion: 2,
      expectedInboundRevision: 0, reasonId: closureReasons[0].id, reasonLabel: closureReasons[0].label });
  } catch {
    staleCloseRejected = true;
  }
  if (!staleCloseRejected) throw new Error("Stale close accepted an unseen customer message");

  const coreInbound = await repository.recordInbound({
    phoneNumber: "+15550000003",
    providerMessageId: `integration-core-inbound:${database}`,
    content: "Quero saber sobre o plano",
    providerAccountId: "account-core-test",
    providerConversationId: "provider-core-test",
    settleAt: new Date(0),
  });
  if (!coreInbound.inserted || coreInbound.revision !== 1) {
    throw new Error("Chat core did not persist the initial inbound revision");
  }
  const duplicateInbound = await repository.recordInbound({
    phoneNumber: "+15550000003",
    providerMessageId: `integration-core-inbound:${database}`,
    content: "Quero saber sobre o plano",
    providerAccountId: "account-core-test",
    providerConversationId: "provider-core-test",
    settleAt: new Date(0),
  });
  if (duplicateInbound.inserted || duplicateInbound.revision !== 1
    || duplicateInbound.identity.conversationId !== coreInbound.identity.conversationId) {
    throw new Error("Chat core inbound idempotency failed");
  }

  const token = `integration-core-token:${database}`;
  const acquired = await repository.acquireTurn({
    conversationId: coreInbound.identity.conversationId,
    observedRevision: coreInbound.revision,
    token,
    leaseSeconds: 60,
  });
  if (acquired.kind !== "acquired" || acquired.turn.messages.length !== 1) {
    throw new Error("Chat core could not acquire the durable inbound revision");
  }
  const responsePlan = { bubbles: [{ text: "Posso explicar o plano." }] };
  const persisted = await repository.persistResponsePlan({
    conversationId: acquired.turn.conversationId,
    revision: acquired.turn.revision,
    token,
    responsePlan,
  });
  if (persisted.kind !== "persisted") throw new Error("Chat core response plan was not persisted");

  const outboundKey = `zernio-turn-${acquired.turn.conversationId}-${acquired.turn.revision}-0`;
  const reservation = await repository.reserveOutbound({
    conversationId: acquired.turn.conversationId,
    revision: acquired.turn.revision,
    token,
    bubbleIndex: 0,
    content: "Posso explicar o plano.",
    idempotencyKey: outboundKey,
  });
  if (reservation !== "reserved") throw new Error("Chat core outbox reservation failed");
  const pending = await repository.listPendingOutboundDeliveries({
    conversationId: acquired.turn.conversationId,
    revision: acquired.turn.revision,
  });
  if (pending.length !== 1 || pending[0].idempotencyKey !== outboundKey) {
    throw new Error("Chat core pending outbox could not be recovered");
  }
  await repository.markOutboundSent({ idempotencyKey: outboundKey });
  if ((await repository.listPendingOutboundDeliveries({
    conversationId: acquired.turn.conversationId,
    revision: acquired.turn.revision,
  })).length !== 0) {
    throw new Error("Chat core sent outbox remained pending");
  }
  if (!await repository.completeTurn({
    conversationId: acquired.turn.conversationId,
    revision: acquired.turn.revision,
    token,
    state: "replied",
    responsePlan,
  })) {
    throw new Error("Chat core turn completion failed");
  }
  const coreState = await sql`SELECT inbound_revision, processed_revision, processing_token
    FROM conversations WHERE id=${acquired.turn.conversationId}` as Array<{
      inbound_revision: string | number;
      processed_revision: string | number;
      processing_token: string | null;
    }>;
  const coreMessages = await sql`SELECT direction, delivery_status, count(*)::int count
    FROM messages WHERE conversation_id=${acquired.turn.conversationId}
    GROUP BY direction, delivery_status ORDER BY direction` as Array<{
      direction: string;
      delivery_status: string | null;
      count: number;
    }>;
  if (Number(coreState[0]?.inbound_revision) !== 1
    || Number(coreState[0]?.processed_revision) !== 1
    || coreState[0]?.processing_token !== null
    || coreMessages.reduce((total, row) => total + Number(row.count), 0) !== 2
    || !coreMessages.some((row) => row.direction === "outbound" && row.delivery_status === "sent")) {
    throw new Error("Chat core final durable state is inconsistent");
  }
  console.info("Integration migrations and chat core passed in an isolated database.");
} finally {
  await adminSql.query(`DROP DATABASE "${database}" WITH (FORCE)`);
}
