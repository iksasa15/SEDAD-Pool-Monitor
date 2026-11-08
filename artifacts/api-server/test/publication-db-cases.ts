import { test } from "node:test";
import assert from "node:assert/strict";
import { pool } from "@workspace/db";
import { findPrincipal } from "../src/services/user-access";
import { DatabaseRecordsRepository } from "../src/repositories/database-records-repository";
import { getAlertHistory } from "../src/services/pool-data";

export function registerPublicationTests() {
  test("issuer/environment isolation preserves legacy dev approval without production fallback or revocation bypass", async () => {
    const mode = process.env.NODE_ENV, keyBefore = process.env.CLERK_PUBLISHABLE_KEY;
    const issuer = "https://clerk.fixture.example.org";
    const key = (kind: string) => `pk_${kind}_${Buffer.from("clerk.fixture.example.org$").toString("base64")}`;
    try {
      // Historical baseline lacks this legacy auth table; synthetic test DB only.
      await pool.query(`CREATE TABLE IF NOT EXISTS user_access_grants(
        clerk_subject text PRIMARY KEY, user_id text UNIQUE REFERENCES users(id),
        pool_scope text NOT NULL, revoked_at timestamptz);
        INSERT INTO users(id,name,email,role) VALUES('grant-fixture-owner','Fixture','fixture@example.test','Owner');
        INSERT INTO user_access_grants(clerk_subject,user_id,pool_scope)
          VALUES('user_fixture','grant-fixture-owner','sedad-existing-pool')`);
      process.env.NODE_ENV = "test";
      process.env.CLERK_PUBLISHABLE_KEY = key("test");
      const dev = { subject: "user_fixture", issuer, environment: "development" as const };
      assert.equal((await findPrincipal(dev))?.userId, "grant-fixture-owner");
      assert.equal(await findPrincipal({...dev, issuer:"https://other.example.org"}), null);
      process.env.NODE_ENV = "production";
      process.env.CLERK_PUBLISHABLE_KEY = key("live");
      const prod = {...dev,environment:"production" as const};
      assert.equal(await findPrincipal(prod), null);
      assert.equal(await findPrincipal(dev), null);
      await pool.query(`INSERT INTO scoped_access_grants(environment,issuer,clerk_subject,user_id,pool_scope,approval_reference)
        VALUES('production',$1,'user_prod_fixture','grant-fixture-owner','sedad-existing-pool','isolated fixture approval')`, [issuer]);
      assert.equal((await findPrincipal({...prod,subject:"user_prod_fixture"}))?.userId, "grant-fixture-owner");
      assert.equal(await findPrincipal({...prod,subject:"user_prod_fixture",issuer:"https://other.example.org"}), null);
      await pool.query("UPDATE scoped_access_grants SET revoked_at=now() WHERE clerk_subject='user_prod_fixture'");
      assert.equal(await findPrincipal({...prod,subject:"user_prod_fixture"}), null);
      process.env.NODE_ENV = "test";
      process.env.CLERK_PUBLISHABLE_KEY = key("test");
      await pool.query(`INSERT INTO scoped_access_grants(environment,issuer,clerk_subject,user_id,pool_scope,approval_reference,revoked_at)
        VALUES('development',$1,'user_fixture','grant-fixture-owner','sedad-existing-pool','isolated fixture revocation',now())`, [issuer]);
      assert.equal(await findPrincipal(dev), null);
      assert.equal((await pool.query("SELECT count(*) FROM user_access_grants WHERE clerk_subject='user_fixture'")).rows[0].count, "1");
    } finally {
      process.env.NODE_ENV = mode;
      if (keyBefore === undefined) delete process.env.CLERK_PUBLISHABLE_KEY;
      else process.env.CLERK_PUBLISHABLE_KEY = keyBefore;
    }
  });
  test("production reads never seed mock records or alerts even without seed markers", async () => {
    const mode = process.env.NODE_ENV;
    try {
      // Bring the historical baseline fixture up to the current alert shape.
      // This file is registered only by the guarded throwaway PostgreSQL runner.
      await pool.query("ALTER TABLE pool_alerts ADD COLUMN IF NOT EXISTS safety_net_status text");
      await pool.query("DELETE FROM app_seed_markers");
      process.env.NODE_ENV = "production";
      const query = `SELECT (SELECT count(*) FROM family_members) AS members,
        (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM pool_devices) AS devices,
        (SELECT count(*) FROM pool_sensor_readings) AS readings, (SELECT count(*) FROM pool_alerts) AS alerts,
        (SELECT count(*) FROM app_seed_markers) AS markers`;
      const before = await pool.query(query);
      const repository = new DatabaseRecordsRepository();
      await repository.listFamilyMembers();
      await repository.listEmergencyContacts();
      await repository.listPoolDevices();
      await repository.listPoolSensorReadings();
      await getAlertHistory();
      assert.deepEqual((await pool.query(query)).rows, before.rows);
    } finally { process.env.NODE_ENV = mode; }
  });
}
