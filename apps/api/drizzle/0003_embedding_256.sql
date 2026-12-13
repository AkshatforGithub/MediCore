DELETE FROM "document_chunks";
--> statement-breakpoint
DROP INDEX IF EXISTS "chunks_embedding_idx";
--> statement-breakpoint
ALTER TABLE "document_chunks" ALTER COLUMN "embedding" TYPE vector(256);
--> statement-breakpoint
CREATE INDEX "chunks_embedding_idx" ON "document_chunks" USING hnsw ("embedding" vector_cosine_ops);
