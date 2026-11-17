CREATE TABLE "esp32_telemetry" (
	"id" text PRIMARY KEY NOT NULL,
	"device_id" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"temperature" double precision NOT NULL,
	"tds" double precision NOT NULL,
	"voltage" double precision NOT NULL,
	"distance" double precision,
	"water_depth" double precision,
	"ai_status" text NOT NULL,
	"net_status" text NOT NULL,
	"temperature_status" text NOT NULL,
	"tds_status" text NOT NULL,
	"distance_status" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pi_device_associations" (
	"pi_device_id" text PRIMARY KEY NOT NULL,
	"camera_device_id" text NOT NULL,
	"safety_net_device_id" text NOT NULL,
	CONSTRAINT "pi_device_associations_camera_device_id_unique" UNIQUE("camera_device_id"),
	CONSTRAINT "pi_device_associations_safety_net_device_id_unique" UNIQUE("safety_net_device_id"),
	CONSTRAINT "pi_device_associations_distinct_devices" CHECK ("pi_device_associations"."pi_device_id" <> "pi_device_associations"."camera_device_id"
      AND "pi_device_associations"."pi_device_id" <> "pi_device_associations"."safety_net_device_id"
      AND "pi_device_associations"."camera_device_id" <> "pi_device_associations"."safety_net_device_id")
);
--> statement-breakpoint
CREATE TABLE "safety_net_activity" (
	"id" text PRIMARY KEY NOT NULL,
	"device_id" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text NOT NULL,
	"responder_id" text NOT NULL,
	"responder" text NOT NULL,
	"category" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_access_grants" (
	"clerk_subject" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"pool_scope" text NOT NULL,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "user_access_grants_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "user_access_grants_pool_scope_check" CHECK ("user_access_grants"."pool_scope" = 'sedad-existing-pool')
);
--> statement-breakpoint
CREATE TABLE "scoped_access_grants" (
	"environment" text NOT NULL,
	"issuer" text NOT NULL,
	"clerk_subject" text NOT NULL,
	"user_id" text NOT NULL,
	"pool_scope" text NOT NULL,
	"approval_reference" text NOT NULL,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "scoped_access_grants_environment_issuer_clerk_subject_pk" PRIMARY KEY("environment","issuer","clerk_subject"),
	CONSTRAINT "scoped_access_grants_environment_issuer_user_unique" UNIQUE("environment","issuer","user_id"),
	CONSTRAINT "scoped_access_grants_environment_check" CHECK ("scoped_access_grants"."environment" IN ('development','production')),
	CONSTRAINT "scoped_access_grants_pool_check" CHECK ("scoped_access_grants"."pool_scope" = 'sedad-existing-pool')
);
--> statement-breakpoint
ALTER TABLE "pool_alerts" ADD COLUMN "safety_net_status" text;--> statement-breakpoint
ALTER TABLE "esp32_telemetry" ADD CONSTRAINT "esp32_telemetry_device_id_pool_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."pool_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pi_device_associations" ADD CONSTRAINT "pi_device_associations_pi_device_id_pool_devices_id_fk" FOREIGN KEY ("pi_device_id") REFERENCES "public"."pool_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pi_device_associations" ADD CONSTRAINT "pi_device_associations_camera_device_id_pool_devices_id_fk" FOREIGN KEY ("camera_device_id") REFERENCES "public"."pool_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pi_device_associations" ADD CONSTRAINT "pi_device_associations_safety_net_device_id_pool_devices_id_fk" FOREIGN KEY ("safety_net_device_id") REFERENCES "public"."pool_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_access_grants" ADD CONSTRAINT "user_access_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scoped_access_grants" ADD CONSTRAINT "scoped_access_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "safety_net_activity_occurred_at_idx" ON "safety_net_activity" USING btree ("occurred_at");