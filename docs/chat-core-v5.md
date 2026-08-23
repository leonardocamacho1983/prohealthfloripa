# Chat core v5

O chat v5 mantém a infraestrutura existente, mas reduz o caminho automático de texto a um único fluxo:

`webhook autenticado -> inbound durável -> Queue v5 -> lease da revisão -> plano persistido -> outbox -> envio -> conclusão`

## Invariantes

- A Nextfit continua sendo a fonte operacional; o Neon armazena somente identidade, memória própria, dados derivados, revisões e outbox.
- O webhook valida e persiste antes de responder HTTP 200. Ele não gera respostas e não executa um processador alternativo.
- Cada revisão usa uma chave de fila canônica: `whatsapp-turn-v5-{conversationId}-{revision}`.
- Somente o worker do tópico `prohealth-whatsapp-turns-v5` pode gerar a resposta automática.
- Mensagens de outra versão são reconhecidas e descartadas sem interpretação.
- Uma resposta é planejada e persistida antes do envio. O outbox é recuperado antes de uma nova tentativa.
- Uma revisão obsoleta nunca envia. Estados `busy` e `not_due` sempre retornam para retry.
- Depois de uma falha real repetida, o atendimento é encaminhado internamente e o agente não inventa sucesso.
- Durante posse humana, o agente permanece em silêncio. A retomada exige uma mensagem explícita para recomeçar.
- Logs contêm somente identificadores com fingerprint e metadados operacionais; nunca conteúdo, telefone ou credenciais.

## Responsabilidades

- `src/lib/chat-core/ingest-text.ts`: persistência, decisão de posse humana e publicação da revisão.
- `src/lib/chat-core/worker.ts`: versão, recuperação do outbox, processamento, retry e falha permanente.
- `src/lib/conversations/process-conversation-turn.ts`: interpretação e geração do turno já adquirido.
- `src/lib/conversations/neon-repository.ts`: revisão, lease, plano, outbox e conclusão duráveis.
- `src/app/api/webhooks/zernio/route.ts`: borda Zernio e roteamento de treinamento, pesquisa, mídia ou texto.
- `src/app/api/queues/whatsapp-turn/route.ts`: composição das dependências reais do worker.

## QA e critérios de promoção

Antes de promover uma versão:

1. `npm run lint`
2. `npm test`
3. `npm run test:evaluation`
4. `REQUIRE_TEST_DATABASE_URL=1 npm run test:integration`
5. `npm run build`
6. Deploy de Preview e validação de `GET /api/health`, que deve informar `chatPipeline: "v5"`.
7. Teste na sandbox Zernio com um telefone exclusivo: mensagem simples, rajada de mensagens, duplicata, retry de provedor e handoff humano.
8. Conferir logs `chat_core.*`: uma revisão deve ter uma cadeia coerente e no máximo uma conclusão.

O `TEST_DATABASE_URL` deve apontar para um recurso Neon exclusivo de teste. O script cria e remove um banco efêmero por execução e se recusa a ser considerado válido no CI quando a variável não existe ou reutiliza `DATABASE_URL`.

## Deploy e rollback

O tópico da fila é versionado porque consumidores da Vercel Queue são particionados por deployment. O Preview deve ser validado antes da promoção. Em rollback, promova o deployment estável anterior; não altere manualmente mensagens v5 nem conecte consumidores antigos ao tópico novo. A retenção curta limita trabalho envenenado, e o payload versionado faz consumidores incompatíveis falharem fechados.
