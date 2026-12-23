CREATE TABLE "document_favorites" (
	"user_id" text NOT NULL,
	"document_id" text NOT NULL,
	CONSTRAINT "document_favorites_user_id_document_id_pk" PRIMARY KEY("user_id","document_id")
);
--> statement-breakpoint
CREATE TABLE "workspace_sidebar_shortcuts" (
	"user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"shortcut" text NOT NULL,
	CONSTRAINT "workspace_sidebar_shortcuts_user_id_workspace_id_shortcut_pk" PRIMARY KEY("user_id","workspace_id","shortcut")
);
--> statement-breakpoint
ALTER TABLE "document_favorites" ADD CONSTRAINT "document_favorites_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_favorites" ADD CONSTRAINT "document_favorites_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_sidebar_shortcuts" ADD CONSTRAINT "workspace_sidebar_shortcuts_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_sidebar_shortcuts" ADD CONSTRAINT "workspace_sidebar_shortcuts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;