-- Additive development migration. No existing rows/IDs/grants are rewritten.
-- Intentionally no INSERT/backfill: associations require explicit confirmation.
CREATE TABLE "pi_device_associations" (
  "pi_device_id" text PRIMARY KEY,
  "camera_device_id" text NOT NULL,
  "safety_net_device_id" text NOT NULL,
  CONSTRAINT "pi_device_associations_camera_device_id_unique" UNIQUE ("camera_device_id"),
  CONSTRAINT "pi_device_associations_safety_net_device_id_unique" UNIQUE ("safety_net_device_id"),
  CONSTRAINT "pi_device_associations_pi_device_id_pool_devices_id_fk"
    FOREIGN KEY ("pi_device_id") REFERENCES "pool_devices"("id"),
  CONSTRAINT "pi_device_associations_camera_device_id_pool_devices_id_fk"
    FOREIGN KEY ("camera_device_id") REFERENCES "pool_devices"("id"),
  CONSTRAINT "pi_device_associations_safety_net_device_id_pool_devices_id_fk"
    FOREIGN KEY ("safety_net_device_id") REFERENCES "pool_devices"("id"),
  CONSTRAINT "pi_device_associations_distinct_devices" CHECK (
    "pi_device_id" <> "camera_device_id"
    AND "pi_device_id" <> "safety_net_device_id"
    AND "camera_device_id" <> "safety_net_device_id"
  )
);
