CREATE TABLE "WhatsappAiEvent" (
  "id" SERIAL PRIMARY KEY,
  "messageId" TEXT NOT NULL UNIQUE,
  "scope" TEXT NOT NULL,
  "state" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "quotedId" TEXT,
  "conversationId" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "WhatsappAiEvent_scope_state_id_idx" ON "WhatsappAiEvent"("scope","state","id");
CREATE INDEX "WhatsappAiEvent_state_createdAt_idx" ON "WhatsappAiEvent"("state","createdAt");
