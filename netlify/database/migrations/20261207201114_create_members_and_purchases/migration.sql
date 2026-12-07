CREATE TABLE "members" (
	"id" serial PRIMARY KEY,
	"name" text NOT NULL,
	"email" text NOT NULL UNIQUE,
	"password" text NOT NULL,
	"purchase_date" timestamp DEFAULT now(),
	"reset_token" text,
	"reset_token_expires" text,
	"requires_password_change" boolean DEFAULT false NOT NULL,
	"is_moderator" boolean DEFAULT false NOT NULL,
	"forum_username" text,
	"forum_password" text
);
--> statement-breakpoint
CREATE TABLE "purchases" (
	"id" serial PRIMARY KEY,
	"stripe_session_id" text NOT NULL UNIQUE,
	"member_id" integer,
	"email" text NOT NULL,
	"amount_total" integer,
	"currency" text,
	"created_at" timestamp DEFAULT now()
);
--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_member_id_members_id_fkey" FOREIGN KEY ("member_id") REFERENCES "members"("id");