-- CreateTable
CREATE TABLE "TeleprompterScript" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeleprompterScript_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TeleprompterScript_userId_updatedAt_idx" ON "TeleprompterScript"("userId", "updatedAt");

-- AddForeignKey
ALTER TABLE "TeleprompterScript" ADD CONSTRAINT "TeleprompterScript_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
