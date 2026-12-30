-- CreateTable
CREATE TABLE "email_notices" (
    "id" SERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_notices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "email_notices_dedupeKey_key" ON "email_notices"("dedupeKey");

-- CreateIndex
CREATE INDEX "email_notices_sentAt_failedAt_nextAttemptAt_idx" ON "email_notices"("sentAt", "failedAt", "nextAttemptAt");

-- AddForeignKey
ALTER TABLE "email_notices" ADD CONSTRAINT "email_notices_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
