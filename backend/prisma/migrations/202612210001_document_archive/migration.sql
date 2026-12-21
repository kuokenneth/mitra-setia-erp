-- Arsip Dokumen (additive only: four new tables, no change to existing data)

CREATE TABLE "ArchiveFolder" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ArchiveFolder_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ArchiveDocument" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'LAINNYA',
    "number" TEXT,
    "documentDate" TIMESTAMP(3),
    "notes" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "folderId" TEXT,
    "customerId" TEXT,
    "invoiceId" TEXT,
    "createdById" TEXT,
    "deletedAt" TIMESTAMP(3),
    "deletedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ArchiveDocument_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ArchiveDocumentFile" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "storedFileId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ArchiveDocumentFile_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ArchiveDocumentEmail" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "recipients" TEXT[],
    "subject" TEXT NOT NULL,
    "sentById" TEXT,
    "sentByName" TEXT,
    "providerId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ArchiveDocumentEmail_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ArchiveFolder_name_key" ON "ArchiveFolder"("name");
CREATE INDEX "ArchiveDocument_deletedAt_documentDate_idx" ON "ArchiveDocument"("deletedAt", "documentDate");
CREATE INDEX "ArchiveDocument_folderId_idx" ON "ArchiveDocument"("folderId");
CREATE INDEX "ArchiveDocument_customerId_idx" ON "ArchiveDocument"("customerId");
CREATE INDEX "ArchiveDocument_invoiceId_idx" ON "ArchiveDocument"("invoiceId");
CREATE INDEX "ArchiveDocumentFile_documentId_sortOrder_idx" ON "ArchiveDocumentFile"("documentId", "sortOrder");
CREATE INDEX "ArchiveDocumentEmail_documentId_createdAt_idx" ON "ArchiveDocumentEmail"("documentId", "createdAt");

ALTER TABLE "ArchiveDocument" ADD CONSTRAINT "ArchiveDocument_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "ArchiveFolder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ArchiveDocument" ADD CONSTRAINT "ArchiveDocument_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ArchiveDocument" ADD CONSTRAINT "ArchiveDocument_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ArchiveDocument" ADD CONSTRAINT "ArchiveDocument_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ArchiveDocumentFile" ADD CONSTRAINT "ArchiveDocumentFile_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "ArchiveDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ArchiveDocumentFile" ADD CONSTRAINT "ArchiveDocumentFile_storedFileId_fkey" FOREIGN KEY ("storedFileId") REFERENCES "StoredFile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ArchiveDocumentEmail" ADD CONSTRAINT "ArchiveDocumentEmail_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "ArchiveDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;
