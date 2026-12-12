-- oxy:deploy-phase=pre
-- What an imported post said about a link it carries (schema/index.ts
-- documentObservations): read only by id, never a crawled document. A new,
-- empty table that nothing reads yet, so it lands before the code that writes it.
CREATE TABLE "clarity_document_observations" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_account_id" text NOT NULL,
	"application_id" text NOT NULL,
	"source" text NOT NULL,
	"subject" text NOT NULL,
	"url" text NOT NULL,
	"canonical_url" text NOT NULL,
	"observation_key" text NOT NULL,
	"title" text,
	"description" text,
	"image_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clarity_document_observations_key_unique" UNIQUE("owner_account_id","application_id","observation_key"),
	CONSTRAINT "clarity_document_observations_source_check" CHECK ("clarity_document_observations"."source" in ('activitypub', 'atproto')),
	CONSTRAINT "clarity_document_observations_text_check" CHECK ("clarity_document_observations"."title" is not null or "clarity_document_observations"."description" is not null)
);
