-- Mitra AI: conversations, messages, settings and tool/error logs.
-- Additive only: no existing table or column is changed.

CREATE TABLE "AiConversation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT 'Percakapan baru',
    "summary" TEXT,
    "entityRefs" JSONB,
    "model" TEXT,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AiConversation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AiMessage" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "visuals" JSONB,
    "sources" JSONB,
    "toolCalls" JSONB,
    "pageContext" JSONB,
    "entityRefs" JSONB,
    "status" TEXT NOT NULL DEFAULT 'COMPLETE',
    "model" TEXT,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "costMicroUsd" INTEGER NOT NULL DEFAULT 0,
    "latencyMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AiMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AiSetting" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "model" TEXT NOT NULL DEFAULT 'gpt-6.2-sol',
    "allowedRoles" "UserRole"[] DEFAULT ARRAY['OWNER']::"UserRole"[],
    "dailyRequestLimit" INTEGER NOT NULL DEFAULT 200,
    "monthlyRequestLimit" INTEGER NOT NULL DEFAULT 3000,
    "monthlyTokenLimit" INTEGER NOT NULL DEFAULT 5000000,
    "maxOutputTokens" INTEGER NOT NULL DEFAULT 1600,
    "requestTimeoutSec" INTEGER NOT NULL DEFAULT 60,
    "inputPricePerMTokUsd" DOUBLE PRECISION NOT NULL DEFAULT 2,
    "outputPricePerMTokUsd" DOUBLE PRECISION NOT NULL DEFAULT 10,
    "usdToIdr" INTEGER NOT NULL DEFAULT 16500,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AiSetting_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AiToolLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "conversationId" TEXT,
    "messageId" TEXT,
    "kind" TEXT NOT NULL,
    "toolName" TEXT,
    "args" JSONB,
    "resultSummary" TEXT,
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "error" TEXT,
    "durationMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AiToolLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AiConversation_userId_updatedAt_idx" ON "AiConversation"("userId", "updatedAt");
CREATE INDEX "AiMessage_conversationId_createdAt_idx" ON "AiMessage"("conversationId", "createdAt");
CREATE INDEX "AiMessage_createdAt_idx" ON "AiMessage"("createdAt");
CREATE INDEX "AiToolLog_createdAt_idx" ON "AiToolLog"("createdAt");
CREATE INDEX "AiToolLog_userId_idx" ON "AiToolLog"("userId");
CREATE INDEX "AiToolLog_kind_idx" ON "AiToolLog"("kind");

ALTER TABLE "AiConversation" ADD CONSTRAINT "AiConversation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AiMessage" ADD CONSTRAINT "AiMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "AiConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
