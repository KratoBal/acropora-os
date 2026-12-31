-- the test site keeps its mails instead of sending them to a human inbox (acrobot 76650, 76657; task teszt-levelgyujto-os)
-- CreateTable
CREATE TABLE "TestMailCapture" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fromAddress" TEXT,
    "to" TEXT[],
    "cc" TEXT[],
    "bcc" TEXT[],
    "subject" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "html" TEXT,
    "attachments" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "TestMailCapture_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TestMailCapture_createdAt_idx" ON "TestMailCapture"("createdAt");
