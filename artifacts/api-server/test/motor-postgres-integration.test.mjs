import { test, before, beforeEach, afterEach, after } from "node:test";
import assert from "node:assert/strict";
import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import pg from "../../../lib/db/node_modules/pg/lib/index.js";
import { PostgresMotorRepository } from "../src/repositories/motors/postgres-motor-repository.ts";
import { safeBigint, validateState } from "../src/repositories/motors/motor-row-mappers.ts";
import { validateOptions } from "../src/repositories/motors/motor-postgres-options.ts";
import { SimulatedMotorCommandService } from "../src/services/motors/simulated-backend/command-service.ts";
import { InMemoryMotorRepository } from "../src/services/motors/simulated-backend/memory-repository.ts";
import { canonical } from "../src/services/motors/simulated-backend/types.ts";
import { isCounter } from "../src/services/motors/simulation/model.ts";
import { registerSafetyNetCommandApiTests } from "./safety-net-command-api.test.mjs";
import { registerMotorRuntimeTests } from "./motor-runtime-api.test.mjs";

globalThis.fetch = () => { throw Error("External transport forbidden"); };
const file = process.env.SEDAD_MOTOR_TEST_TARGET;
assert.match(file ?? "", /^\/tmp\/sedad-motor-repo-[^/]+\/target.json$/);
assert.equal(await realpath(file), file);
for (const p of [file, dirname(file)]) {
  const s = await stat(p); assert.equal(s.uid, process.getuid()); assert.equal(s.mode & 0o077, 0);
}
const config = JSON.parse(await readFile(file, "utf8"));
assert.equal(config.marker, "sedad-motor-private-v1");
assert.equal(config.root, dirname(file)); assert.equal(config.host, join(config.root, "socket"));
assert.equal(config.database, "sedad_motor_disposable"); assert.equal(config.port, 5432);
assert.match(config.token, /^[a-f0-9]{32}$/);
assert.equal(Object.keys(process.env).some(k => /^(PG|DATABASE_URL|CLERK|SEDAD_DEVICE)/.test(k)), false);
const connect = user => ({ host: config.host, port: 5432, user, database: config.database,
  max: 8, connectionTimeoutMillis: 2000, statement_timeout: 3000 });
const scope = { environment: "synthetic", poolScope: "pool-test" };
const target = { ...scope, safetyNetDeviceId: "net-a" };
const limits = { sessionMs: 100, heartbeatMs: 20, grantMs: 10, maxRecords: 500 };
const options = epoch => ({ simulationOnly: true, scope, runtimeEpoch: epoch, isolationToken: config.token,
  limits: { connectMs: 2000, lockMs: 1000, statementMs: 3000, idleMs: 5000,
    operationMs: 6000, maxRows: 2000, maxJournalSteps: 4000, maxJsonBytes: 524288 } });
let admin, writer, reader;
const repositories = [], extraPools = [];
registerSafetyNetCommandApiTests({
  writer: () => writer, admin: () => admin, options,
  registerRepository: repository => repositories.push(repository),
});
registerMotorRuntimeTests({
  writer: () => writer, admin: () => admin, config,
  registerRepository: repository => repositories.push(repository),
});
let epoch = 0;
before(async () => {
  const bootstrap = new pg.Pool({ ...connect(config.user), database: "postgres" });
  await bootstrap.query("CREATE DATABASE sedad_motor_disposable");
  await bootstrap.end();
  admin = new pg.Pool(connect(config.user));
  await admin.query(`COMMENT ON DATABASE sedad_motor_disposable IS 'sedad-motor-disposable-v1:${config.token}'`);
  await admin.query(await readFile(join(config.root, "motor-fixture.sql"), "utf8"));
  await admin.query(`INSERT INTO pool_devices(id,name,type,status,last_seen) VALUES
    ('pi-a','Pi A','Raspberry Pi','Online',now()),('net-a','Net A','Safety Net','Online',now()),
    ('camera-a','Camera A','Camera','Offline',now()),('pi-b','Pi B','Raspberry Pi','Online',now()),
    ('net-b','Net B','Safety Net','Online',now()),('camera-b','Camera B','Camera','Offline',now());
    INSERT INTO users(id,name,email,role) VALUES
      ('owner-a','Synthetic Owner A','a@example.invalid','Owner'),
      ('owner-b','Synthetic Owner B','b@example.invalid','Owner');
    INSERT INTO pi_device_associations VALUES('pi-a','camera-a','net-a'),('pi-b','camera-b','net-b');`);
  writer = new pg.Pool(connect("sedad_motor_writer"));
  reader = new pg.Pool(connect("sedad_motor_reader"));
});
beforeEach(async () => {
  await admin.query(`ALTER TABLE motor_command_events DISABLE TRIGGER USER;
    TRUNCATE motor_command_events,motor_commands,motor_control_sessions,motor_control_states;
    ALTER TABLE motor_command_events ENABLE TRIGGER USER;`);
});
afterEach(async () => {
  for (const r of repositories.splice(0)) await r.close();
  for (const p of extraPools.splice(0)) await p.end();
});
after(async () => { await writer?.end(); await reader?.end(); await admin?.end(); });

async function fixture(kind = "postgres", injectedPool = writer) {
  let tick = 0;
  let repository = kind === "memory" ? new InMemoryMotorRepository() :
    new PostgresMotorRepository(injectedPool, options(`epoch-${++epoch}`));
  if (kind !== "memory") { repositories.push(repository); await repository.start(); }
  const contexts = { user: Object.freeze({}), device: Object.freeze({}), other: Object.freeze({}) };
  const grants = new WeakMap([
    [contexts.user, { ...scope, kind: "USER", id: "owner-a", net: "net-a", active: true }],
    [contexts.device, { ...scope, kind: "DEVICE", id: "pi-a", net: "net-a", active: true }],
    [contexts.other, { ...scope, kind: "USER", id: "owner-b", net: "net-b", active: true }],
  ]);
  const hooks = {};
  const authorization = { async verify(context, t, p) {
    if (hooks.verify) await hooks.verify(context, p);
    const g = grants.get(context);
    if (!g?.active || g.net !== t.safetyNetDeviceId || g.environment !== t.environment || g.poolScope !== t.poolScope) return null;
    const device = ["SESSION","DEVICE_EVENT","CONTROL"].includes(p.operation);
    if (g.kind !== (device ? "DEVICE" : "USER")) return null;
    const { net, active, ...actor } = g; return actor;
  } };
  const f = { contexts, grants, hooks, repository, at: n => { tick = n; } };
  const compose = () => new SimulatedMotorCommandService({ scope, limits, commandTtlMs: 8, clock: () => tick,
    repository: f.repository, authorization,
    associations: [{ ...target, piDeviceId: "pi-a" }, { ...scope, safetyNetDeviceId: "net-b", piDeviceId: "pi-b" }] });
  f.service = compose();
  f.replaceRepository = repository => {f.repository=repository;f.service=compose();};
  f.open = (id = "session-a", bootId = "boot-a") => f.service.openSession(contexts.device, "net-a", { sessionId: id, bootId });
  f.restart = async () => {
    await f.repository.close();
    f.repository = new PostgresMotorRepository(injectedPool, options(`epoch-${++epoch}`));
    repositories.push(f.repository); await f.repository.start(); f.service = compose();
  };
  return f;
}
function intent(s, action = "RAISE", key = "key-a") {
  return { action, idempotencyKey: key, expectedBootId: action === "STOP" ? null : s.bootId,
    expectedSessionId: action === "STOP" ? null : s.id, expectedGeneration: action === "STOP" ? null : s.generation };
}
function event(r, name, sequence = "1", id = "event-a") {
  const c = r.command;
  return { type: "control", v: 1, kind: "event", event: name, sequence, eventId: id,
    bootId: c.bootId, generation: c.generation, sessionId: c.sessionId,
    commandId: c.state.id, deliveryId: c.state.deliveryId };
}
const rejected = (p, code) => assert.rejects(async () => typeof p === "function" ? p() : p, e => e.code === code);
async function created(kind = "postgres", pool = writer) {
  const f = await fixture(kind, pool); f.session = await f.open();
  f.receipt = (await f.service.create(f.contexts.user, "net-a", intent(f.session))).receipt;
  return f;
}
const create = (f, s = f.session, a = "RAISE", k = "key-a") => f.service.create(f.contexts.user, "net-a", intent(s,a,k));
const report = (f, name, seq = "1", id = "event-a") => f.service.reportEvent(f.contexts.device, "net-a", event(f.receipt,name,seq,id));
const current = f => f.service.get(f.contexts.user, "net-a", f.receipt.command.state.id);
async function counts() {
  const result = {};
  for (const t of ["motor_control_states","motor_control_sessions","motor_commands","motor_command_events"])
    result[t] = Number((await reader.query(`SELECT count(*) AS n FROM ${t}`)).rows[0].n);
  return result;
}

// Same executable service contract against BOTH repository implementations.
for (const kind of ["memory", "postgres"]) {
  test(`${kind}: authorization and opaque caller provenance deny by default`, async () => {
    const f = await fixture(kind);
    await rejected(() => f.service.list({}, "net-a"), "ACCESS_DENIED");
    await rejected(() => f.service.openSession(f.contexts.user, "net-a", { bootId:"boot-a",sessionId:"s" }), "ACCESS_DENIED");
  });
  test(`${kind}: immutable creation receipt differs from advancing current state`, async () => {
    const f = await created(kind); await report(f,"ACCEPTED");
    const retry = await create(f);
    assert.equal(retry.replayed,true); assert.deepEqual(retry.receipt,f.receipt);
    assert.equal((await current(f)).command.state.status,"ACCEPTED");
    assert.equal((await f.service.history(f.contexts.user,"net-a",f.receipt.command.state.id)).events.length,3);
  });
  test(`${kind}: concurrent identical requests commit once`, async () => {
    const f = await fixture(kind), s = await f.open();
    const r = await Promise.all(Array.from({length:8},()=>create(f,s)));
    assert.equal(r.filter(x=>!x.replayed).length,1);
    assert.equal(new Set(r.map(x=>canonical(x.receipt))).size,1);
  });
  test(`${kind}: concurrent RAISE/LOWER admits one outstanding movement`, async () => {
    const f = await fixture(kind), s = await f.open();
    const r = await Promise.allSettled([create(f,s),create(f,s,"LOWER","key-b")]);
    assert.equal(r.filter(x=>x.status==="fulfilled").length,1);
    assert.equal(r.find(x=>x.status==="rejected").reason.code,"MOVEMENT_BUSY");
  });
  test(`${kind}: STOP preempts execution but never proves physical rest`, async () => {
    const f = await created(kind); await report(f,"ACCEPTED"); await report(f,"EXECUTING","2","event-b");
    const stop = await create(f,f.session,"STOP","stop-a");
    assert.equal(stop.receipt.command.state.status,"CONFIRMED");
    const c = await current(f); assert.equal(c.command.state.status,"FAILED");
    assert.equal(c.control.simulatedUartOutputs,"DISABLED"); assert.equal(c.control.physicallyStationary,null);
  });
  test(`${kind}: waiting STOP overtakes queued movement`, async () => {
    const f = await fixture(kind), s = await f.open();
    const r = await Promise.allSettled([create(f,s),create(f,s,"STOP","stop-a")]);
    assert.equal(r[1].status,"fulfilled"); assert.equal(r[0].status,"rejected");
    assert.equal((await f.service.list(f.contexts.user,"net-a")).commands.some(x=>x.state.status==="PENDING"),false);
  });
  test(`${kind}: BLE preempts UART and UART STOP cannot override BLE`, async () => {
    const f = await created(kind);
    await f.service.signal(f.contexts.device,"net-a",{kind:"bleConnect"});
    await rejected(()=>create(f,f.session,"STOP","stop-a"),"BLE_OWNS_CONTROL");
    assert.equal((await current(f)).control.owner,"BLE");
    await f.service.signal(f.contexts.device,"net-a",{kind:"bleDisconnect"});
    await rejected(()=>create(f,f.session,"RAISE","key-b"),"CONTROL_NOT_READY");
  });
  test(`${kind}: retries recheck authorization and changed fingerprints reject`, async () => {
    const f = await created(kind);
    await rejected(()=>create(f,f.session,"LOWER"),"IDEMPOTENCY_CONFLICT");
    f.grants.get(f.contexts.user).active=false;
    await rejected(()=>create(f),"ACCESS_DENIED");
  });
  test(`${kind}: duplicate device events apply once and contradictory reuse rejects`, async () => {
    const f = await created(kind);
    const r = await Promise.all([report(f,"ACCEPTED"),report(f,"ACCEPTED")]);
    assert.equal(r.filter(x=>!x.replayed).length,1);
    await rejected(()=>report(f,"EXECUTING"),"DEVICE_EVENT_CONFLICT");
    await rejected(()=>report(f,"EXECUTING","1","event-b"),"STALE_DEVICE_EVENT");
  });
  test(`${kind}: stale boot, session, generation and delivery are rejected`, async () => {
    for (const [field,value] of [["bootId","wrong"],["sessionId","wrong"],["generation","1"],["deliveryId","wrong"]]) {
      const f = await created(kind);
      await assert.rejects(()=>f.service.reportEvent(f.contexts.device,"net-a",{...event(f.receipt,"ACCEPTED"),[field]:value}));
      if (kind==="postgres") { await f.repository.close();
        await admin.query(`ALTER TABLE motor_command_events DISABLE TRIGGER USER;
          TRUNCATE motor_command_events,motor_commands,motor_control_sessions,motor_control_states;
          ALTER TABLE motor_command_events ENABLE TRIGGER USER;`); }
    }
  });
  test(`${kind}: expired observations never execute; uncertain position stays unknown`, async () => {
    const f = await created(kind); f.at(8);
    const c = await current(f); assert.equal(c.command.state.status,"EXPIRED");
    assert.equal(c.control.physicalPosition,"UNKNOWN");
    assert.deepEqual((await create(f)).receipt,f.receipt);
  });
  test(`${kind}: cross-device reads and forged actor/scope fields deny`, async () => {
    const f = await created(kind);
    await rejected(()=>f.service.get(f.contexts.other,"net-a",f.receipt.command.state.id),"ACCESS_DENIED");
    await rejected(()=>f.service.create(f.contexts.user,"net-a",{...intent(f.session),actorId:"owner-b"}),"INVALID_INPUT");
    await rejected(()=>f.service.list(f.receipt.command.actor,"net-a"),"ACCESS_DENIED");
  });
}
test("PostgreSQL runtime is a restricted non-owner role", async () => {
  assert.equal((await writer.query("SELECT current_user AS u")).rows[0].u,"sedad_motor_writer");
  const rows = (await writer.query(`SELECT pg_get_userbyid(relowner) AS owner
    FROM pg_class WHERE relname='motor_commands'`)).rows;
  assert.equal(rows[0].owner,"sedad_motor_owner");
});
test("second executor is rejected even with a different pool/epoch", async () => {
  await fixture(); const second = new PostgresMotorRepository(writer,options("second"));
  repositories.push(second); await rejected(()=>second.start(),"SINGLE_EXECUTOR_REQUIRED");
});
test("restart preserves original receipts and fences every old movement", async () => {
  const f = await created(); await report(f,"ACCEPTED"); const saved = await report(f,"EXECUTING","2","event-b");
  await f.restart();
  assert.deepEqual((await create(f)).receipt,f.receipt);
  assert.deepEqual((await report(f,"EXECUTING","2","event-b")).receipt,saved.receipt);
  await rejected(()=>create(f,f.session,"LOWER","key-b"),"CONTROL_REACQUISITION_REQUIRED");
  assert.equal((await current(f)).command.state.status,"FAILED");
  const fresh = await f.open("session-new");
  assert.notEqual(fresh.generation,f.session.generation);
  assert.equal((await create(f,fresh,"LOWER","key-new")).receipt.command.state.status,"PENDING");
});
test("event receipt replay after BLE takeover never overwrites current failure", async () => {
  const f = await created(), original = await report(f,"ACCEPTED");
  await f.service.signal(f.contexts.device,"net-a",{kind:"bleConnect"});
  assert.deepEqual((await report(f,"ACCEPTED")).receipt,original.receipt);
  assert.equal((await current(f)).command.state.status,"FAILED");
});
test("uint64 maximum device sequence round-trips exactly without Number coercion", async () => {
  const f = await created(); await report(f,"ACCEPTED","18446744073709551615");
  const row = (await reader.query("SELECT event_sequence FROM motor_control_sessions")).rows[0];
  assert.equal(row.event_sequence,"18446744073709551615");
  await rejected(()=>report(f,"EXECUTING","18446744073709551616","overflow"),"INVALID_SEQUENCE");
  assert.equal(isCounter("18446744073709551615"),true);
  for (const x of ["18446744073709551616","01","-1","1.0","1e3"]) assert.equal(isCounter(x),false);
});
test("unsafe bigint boundaries and malformed runtime configuration reject", () => {
  assert.equal(safeBigint("9007199254740991"),Number.MAX_SAFE_INTEGER);
  for (const x of ["9007199254740992","-1","01","1.0",1,null]) assert.throws(()=>safeBigint(x));
  for (const field of Object.keys(options("x").limits)) {
    for (const v of [0,-1,NaN,Infinity,1.5]) assert.throws(()=>validateOptions({
      ...options("x"),limits:{...options("x").limits,[field]:v},
    }));
  }
  assert.throws(()=>validateOptions({...options("x"),scope:{...scope,environment:"production"}}));
});
function faultPool() {
  let armed;
  return {
    arm(pattern, mode="before") { armed={pattern,mode}; },
    async connect() {
      const c=await writer.connect();
      return { release: destroy=>c.release(destroy), on:(...a)=>c.on(...a),
        removeListener:(...a)=>c.removeListener(...a),
        end:()=>c.end(),
        async query(sql,params) {
          const f=armed?.pattern.test(sql) ? armed : null;
          if (f) { armed=null; if (f.mode==="before") throw Error("synthetic storage failure"); }
          const r=await c.query(sql,params);
          if(f) throw Error("synthetic lost response");
          return r;
        } };
    },
  };
}
for (const boundary of ["INSERT INTO motor_commands","INSERT INTO motor_command_events","UPDATE motor_control_states SET counter"]) {
  test(`rollback at ${boundary} leaves no partial command/receipt/history`,async()=>{
    const p=faultPool(), f=await fixture("postgres",p), s=await f.open(), before=await counts();
    p.arm(new RegExp(boundary));
    await rejected(()=>create(f,s),"STORAGE_UNAVAILABLE");
    assert.deepEqual(await counts(),before);
    assert.equal((await reader.query("SELECT storage_fenced FROM motor_control_states")).rows[0].storage_fenced,true);
    await rejected(()=>create(f,s),"CONTROL_REACQUISITION_REQUIRED");
  });
}
test("lost COMMIT response replays durable original receipt without another command",async()=>{
  const p=faultPool(),f=await fixture("postgres",p),s=await f.open();
  p.arm(/^COMMIT$/,"after");
  await rejected(()=>create(f,s),"COMMIT_OUTCOME_UNKNOWN");
  const before=await counts(),r=await create(f,s);
  assert.equal(r.replayed,true);assert.equal(r.receipt.command.state.status,"PENDING");
  assert.deepEqual(await counts(),before);
  assert.equal((await f.service.get(f.contexts.user,"net-a",r.receipt.command.state.id)).command.state.status,"FAILED");
});
for (const sql of [
  "UPDATE motor_command_events SET kind=kind", "DELETE FROM motor_command_events",
  "TRUNCATE motor_command_events", "ALTER TABLE motor_commands ADD COLUMN bypass text",
  "ALTER TABLE motor_command_events DISABLE TRIGGER ALL",
  "CREATE TABLE public.bypass(id int)", "DELETE FROM motor_commands",
  "CREATE TEMP TABLE motor_commands(id int)",
  "SET ROLE sedad_motor_owner",
  "ALTER FUNCTION sedad_motor_command(jsonb) OWNER TO sedad_motor_writer",
]) test(`restricted writer rejects ${sql}`,async()=>{
  await created();await assert.rejects(()=>writer.query(sql),e=>e.code==="42501");
});
test("even owner DML cannot rewrite creation receipts or truncate history through active triggers",async()=>{
  await created();
  await assert.rejects(()=>admin.query("UPDATE motor_commands SET request_fingerprint='changed'"),e=>e.code==="23514");
  await assert.rejects(()=>admin.query("TRUNCATE motor_command_events"),e=>e.code==="42501");
});
test("reader can inspect but cannot create, update or delete motor state",async()=>{
  await created(); assert.equal((await reader.query("SELECT count(*) FROM motor_commands")).rows[0].count,"1");
  await assert.rejects(()=>reader.query("UPDATE motor_control_states SET storage_fenced=false"),e=>e.code==="42501");
});
test("malformed and contradictory writes are rejected before persistence",async()=>{
  const f=await created(),before=await counts();
  for(const mutate of [
    s=>{s.commands.values().next().value.state.status="PENDING_BOGUS";},
    s=>{s.controller.steps[0].operation={kind:"unknown"};},
    s=>{s.idempotency.values().next().value.receipt.command.version=100;},
    s=>{s.counter=NaN;},
    s=>{s.sessions.values().next().value.generation="01";},
  ]) {
    await assert.rejects(()=>f.repository.withDevice(target,"NORMAL",async tx=>{mutate(tx.state);}));
    assert.deepEqual(await counts(),before);
  }
});
test("corrupt stored receipt is denied, not treated as missing/fresh state",async()=>{
  const f=await created();
  await admin.query(`ALTER TABLE motor_commands DISABLE TRIGGER USER;
    UPDATE motor_commands SET creation_receipt=jsonb_set(creation_receipt,'{command,version}','9');
    ALTER TABLE motor_commands ENABLE TRIGGER USER;`);
  await assert.rejects(()=>create(f));
  assert.equal((await reader.query("SELECT count(*) FROM motor_commands")).rows[0].count,"1");
});
test("corrupt controller journal is denied without inventing replacement state",async()=>{
  const f=await created();
  await admin.query(`UPDATE motor_control_states SET controller_journal=
    jsonb_set(controller_journal,'{steps,0,error}','"contradiction"')`);
  await assert.rejects(()=>current(f));
  assert.equal((await reader.query("SELECT count(*) FROM motor_commands")).rows[0].count,"1");
});
test("missing association denies and valid crossed association cannot authorize another Pi",async()=>{
  const f=await fixture();
  await admin.query("DELETE FROM pi_device_associations WHERE pi_device_id='pi-a'").catch(async()=>{
    await admin.query("ALTER TABLE pi_device_associations DISABLE TRIGGER USER");
    await admin.query("DELETE FROM pi_device_associations WHERE pi_device_id='pi-a'");
    await admin.query("ALTER TABLE pi_device_associations ENABLE TRIGGER USER");
  });
  try { await rejected(()=>f.open(),"ASSOCIATION_MISSING"); }
  finally { await admin.query("INSERT INTO pi_device_associations VALUES('pi-a','camera-a','net-a')"); }
  // A valid registry row, but crossed relative to Stage 2's approved registry.
  await admin.query(`ALTER TABLE pi_device_associations DISABLE TRIGGER USER;
    UPDATE pi_device_associations SET safety_net_device_id='temporary-net' WHERE false;
    DELETE FROM pi_device_associations;
    INSERT INTO pi_device_associations VALUES('pi-a','camera-a','net-b'),('pi-b','camera-b','net-a');
    ALTER TABLE pi_device_associations ENABLE TRIGGER USER;`);
  try { await rejected(()=>f.open(),"ASSOCIATION_CHANGED"); }
  finally { await admin.query(`ALTER TABLE pi_device_associations DISABLE TRIGGER USER;
    DELETE FROM pi_device_associations;
    INSERT INTO pi_device_associations VALUES('pi-a','camera-a','net-a'),('pi-b','camera-b','net-b');
    ALTER TABLE pi_device_associations ENABLE TRIGGER USER;`); }
});
test("repository rejects cross-environment and cross-pool targets before SQL work",async()=>{
  const f=await fixture();
  for(const t of [{...target,environment:"production"},{...target,poolScope:"another-pool"}])
    assert.throws(()=>f.repository.withDevice(t,"NORMAL",async()=>{}),e=>e.code==="ACCESS_DENIED");
});
test("database partial uniqueness independently prevents duplicate outstanding movement",async()=>{
  const f=await created();
  const row=(await reader.query("SELECT * FROM motor_commands")).rows[0];
  const payload=structuredClone(row.payload);payload.state.id="another-command";payload.state.deliveryId="another-delivery";
  const receipt={simulationOnly:true,command:payload};
  await assert.rejects(()=>writer.query(`INSERT INTO motor_commands SELECT environment,pool_scope,safety_net_device_id,
    'another-command','another-delivery',session_id,pi_device_id,boot_id,generation,actor_user_id,action,status,
    version,$1,'another-key',request_fingerprint,$2 FROM motor_commands`,
  [payload,receipt]),e=>e.code==="23505");
});
test("authorization is checked after waiting for the transaction lock",async()=>{
  const f=await created();let release,entered;
  const held=new Promise(r=>{release=r;}),started=new Promise(r=>{entered=r;});
  const blocker=f.repository.withDevice(target,"NORMAL",async tx=>{entered();await held;tx.skipCommit();});
  await started;
  const retry=create(f);f.grants.get(f.contexts.user).active=false;release();await blocker;
  await rejected(()=>retry,"ACCESS_DENIED");
});
test("late transaction handles cannot commit or alter previously committed state",async()=>{
  const f=await created();let escaped,handle;
  await f.repository.withDevice(target,"NORMAL",async tx=>{handle=tx;escaped=tx.state;tx.skipCommit();});
  escaped.commands.clear();assert.throws(()=>handle.recovered(),e=>e.code==="TRANSACTION_CLOSED");
  assert.equal((await current(f)).command.state.status,"PENDING");
});
test("STOP arriving during an authorized in-flight movement preempts after its commit",async()=>{
  const f=await fixture(),s=await f.open();let release,entered;
  const gate=new Promise(r=>{release=r;}),started=new Promise(r=>{entered=r;});
  f.hooks.verify=async(_ctx,p)=>{
    if(p.operation==="CREATE"&&p.action==="RAISE"){entered();await gate;}
  };
  const movement=create(f,s);await started;
  const stop=create(f,s,"STOP","stop-a");release();
  const [m,r]=await Promise.all([movement,stop]);
  assert.equal(r.receipt.command.state.status,"CONFIRMED");
  assert.equal((await f.service.get(f.contexts.user,"net-a",m.receipt.command.state.id)).command.state.status,"FAILED");
});
for(const boundary of ["INSERT INTO motor_control_states","INSERT INTO motor_control_sessions"]) {
  test(`initial acquisition rollback at ${boundary} leaves no partial session`,async()=>{
    const p=faultPool(),f=await fixture("postgres",p);p.arm(new RegExp(boundary));
    await rejected(()=>f.open(),"STORAGE_UNAVAILABLE");
    assert.equal((await counts()).motor_control_states,0);
    assert.equal((await counts()).motor_control_sessions,0);
    const s=await f.open("fresh");assert.equal(s.active,true);
  });
}
test("device-event write rollback preserves old version and rejects automatic resubmission",async()=>{
  const p=faultPool(),f=await created("postgres",p),before=await counts();
  p.arm(/INSERT INTO motor_command_events/);
  await rejected(()=>report(f,"ACCEPTED"),"STORAGE_UNAVAILABLE");
  assert.deepEqual(await counts(),before);
  const c=(await reader.query("SELECT payload FROM motor_commands")).rows[0].payload;
  assert.equal(c.version,1);assert.equal(c.state.status,"PENDING");
  await rejected(()=>report(f,"ACCEPTED"),"CONTROL_REACQUISITION_REQUIRED");
});
test("lost device-event response replays the original event receipt after restart",async()=>{
  const p=faultPool(),f=await created("postgres",p);p.arm(/^COMMIT$/,"after");
  await rejected(()=>report(f,"ACCEPTED"),"COMMIT_OUTCOME_UNKNOWN");
  await f.restart();
  const before=await counts(),r=await report(f,"ACCEPTED");
  assert.equal(r.replayed,true);assert.equal(r.receipt.command.state.status,"ACCEPTED");
  assert.deepEqual(await counts(),before);
  assert.equal((await current(f)).command.state.status,"FAILED");
});
test("heartbeat expiry fails executing movement; old receipt remains immutable",async()=>{
  const f=await created();await report(f,"ACCEPTED");await report(f,"EXECUTING","2","event-b");
  f.at(20);const c=await current(f);
  assert.equal(c.command.state.status,"FAILED");assert.equal(c.control.owner,"NONE");
  assert.deepEqual((await create(f)).receipt,f.receipt);
});
test("reboot fences old boot and requires explicit new-boot acquisition",async()=>{
  const f=await created();
  await f.service.signal(f.contexts.device,"net-a",{kind:"reboot",bootId:"boot-b"});
  await rejected(()=>f.open("stale","boot-a"),"STALE_CONTROL_CONTEXT");
  const s=await f.open("new","boot-b");
  assert.equal((await create(f,s,"LOWER","new-key")).receipt.command.bootId,"boot-b");
  assert.equal((await current(f)).command.state.status,"FAILED");
});
test("historical device-event replay still requires current device permission",async()=>{
  const f=await created();await report(f,"ACCEPTED");
  f.grants.get(f.contexts.device).active=false;
  await rejected(()=>report(f,"ACCEPTED"),"ACCESS_DENIED");
});
test("REJECTED for an already expired command preserves the original expiry timestamp",async()=>{
  const f=await created();f.at(8);await current(f);f.at(9);
  const r=await report(f,"REJECTED");
  assert.equal(r.receipt.command.state.status,"EXPIRED");
  assert.equal(r.receipt.command.state.updatedAtTick,8);
});
test("corrupt session grant and counter rollback are rejected on reads",async()=>{
  const f=await created();
  await admin.query(`UPDATE motor_control_sessions SET payload=
    jsonb_set(payload,'{grant,challengeId}','"forged-challenge"')`);
  await assert.rejects(()=>current(f));
});
test("reconstruction rejects a rolled-back allocation counter",async()=>{
  const f=await created();await admin.query("UPDATE motor_control_states SET counter=0");
  await assert.rejects(()=>current(f));
});
test("failed attempt to clear events or old idempotency records rolls back",async()=>{
  const f=await created();
  await assert.rejects(()=>f.repository.withDevice(target,"NORMAL",async tx=>{tx.state.events=[];}));
  await assert.rejects(()=>f.repository.withDevice(target,"NORMAL",async tx=>{tx.state.idempotency.clear();}));
  assert.equal((await counts()).motor_commands,1);
});
test("socket lease loss denies work until explicit fresh repository startup",async()=>{
  const f=await created();
  const row=(await admin.query(`SELECT pid FROM pg_locks
    WHERE locktype='advisory' AND granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`)).rows;
  assert.equal(row.length,1);
  await admin.query("SELECT pg_terminate_backend($1)",[row[0].pid]);
  await assert.rejects(()=>current(f));
  await f.restart();
  await rejected(()=>create(f,f.session,"LOWER","next"),"CONTROL_REACQUISITION_REQUIRED");
  assert.equal((await current(f)).control.simulatedUartOutputs,"DISABLED");
});
test("bounded callback timeout invalidates handles and does not commit late mutations",async()=>{
  const o={...options("timeout"),limits:{...options("timeout").limits,
    lockMs:20,statementMs:50,idleMs:100,operationMs:120}};
  const repo=new PostgresMotorRepository(writer,o);repositories.push(repo);await repo.start();
  let handle;
  await rejected(()=>repo.withDevice(target,"NORMAL",async tx=>{
    handle=tx;await new Promise(resolve=>setTimeout(resolve,180));tx.state.counter=100;
  }),"STORAGE_UNAVAILABLE");
  assert.throws(()=>handle.recovered(),e=>e.code==="TRANSACTION_CLOSED");
  assert.equal((await counts()).motor_control_states,0);
});
test("uint64 SQL constraints preserve the maximum and reject noncanonical or overflowing values",async()=>{
  await created();
  const session=(await reader.query("SELECT payload FROM motor_control_sessions")).rows[0].payload;
  for(const gen of ["18446744073709551615","18446744073709551616","01","-1","1.0","NaN"]) {
    const c=await writer.connect();await c.query("BEGIN");
    try {
      const payload={...session,id:"boundary-session",bootId:"boundary-boot",generation:gen,active:false,
        uartSequence:"0",eventSequence:"0",
        grant:{...session.grant,sessionId:"boundary-session",bootId:"boundary-boot",generation:gen}};
      const insert=()=>c.query(`INSERT INTO motor_control_sessions
        (environment,pool_scope,safety_net_device_id,session_id,pi_device_id,boot_id,generation,active,uart_sequence,event_sequence,payload)
        VALUES('synthetic','pool-test','net-a','boundary-session','pi-a','boundary-boot',$1,false,'0','0',$2)`,[gen,payload]);
      if(gen==="18446744073709551615") {
        await insert();
        assert.equal((await c.query("SELECT generation FROM motor_control_sessions WHERE session_id='boundary-session'")).rows[0].generation,gen);
      } else await assert.rejects(insert,e=>e.code==="23514");
    } finally {await c.query("ROLLBACK");c.release();}
  }
});
test("read-only receipt replay does not advance allocation or history",async()=>{
  const f=await created();
  const before=(await reader.query("SELECT counter,last_tick,row_version FROM motor_control_states")).rows[0];
  const events=await counts();await create(f);
  assert.deepEqual((await reader.query("SELECT counter,last_tick,row_version FROM motor_control_states")).rows[0],before);
  assert.deepEqual(await counts(),events);
});
test("unavailable clock cannot block historical replay but cannot admit new movement",async()=>{
  const f=await created();f.at(NaN);assert.equal((await create(f)).replayed,true);
  await rejected(()=>f.service.list(f.contexts.user,"net-a"),"CLOCK_UNAVAILABLE");
  assert.equal((await reader.query("SELECT storage_fenced FROM motor_control_states")).rows[0].storage_fenced,true);
});
test("recovered flag alone cannot clear a fence without a new validated acquisition",async()=>{
  const f=await created();await f.restart();
  await rejected(()=>f.repository.withDevice(target,"NORMAL",async tx=>{tx.recovered();}),"INVALID_RECOVERY");
  assert.equal((await reader.query("SELECT storage_fenced FROM motor_control_states")).rows[0].storage_fenced,true);
});
test("explicit fence survives a read-only rollback without changing command history",async()=>{
  const f=await created(),before=await counts();
  await f.repository.withDevice(target,"NORMAL",async tx=>{tx.fence();tx.skipCommit();});
  assert.equal((await reader.query("SELECT storage_fenced FROM motor_control_states")).rows[0].storage_fenced,true);
  assert.deepEqual(await counts(),before);
});

// Full aggregate comparisons: a rejection must not leave sessions, receipts,
// journal entries, counters or history partially committed.
async function databaseState() {
  const result={};
  for (const table of ["motor_control_states","motor_control_sessions","motor_commands","motor_command_events"])
    result[table]=(await reader.query(`SELECT * FROM ${table} ORDER BY 1,2,3,4`)).rows;
  return result;
}
async function assertOnlyFenceChanged(before) {
  const after=await databaseState(), expected=structuredClone(before);
  for(const head of expected.motor_control_states) {
    head.storage_fenced=true;
    head.row_version=(BigInt(head.row_version)+1n).toString();
  }
  assert.deepEqual(after,expected);
}
function deferred() {
  let resolve;
  const promise=new Promise(r=>{resolve=r;});
  return {promise,resolve};
}
function pausingPool() {
  const gates=[];
  return {
    pause(pattern,mode="after") {
      const entered=deferred(), resume=deferred();
      gates.push({pattern,entered,resume,mode});
      return {entered:entered.promise,release:()=>resume.resolve()};
    },
    async connect() {
      const c=await writer.connect();
      return {
        on:(...a)=>c.on(...a), removeListener:(...a)=>c.removeListener(...a),
        end:()=>c.end(),
        release:destroy=>c.release(destroy),
        async query(sql,values) {
          const i=gates.findIndex(g=>g.pattern.test(sql));
          const gate=i<0?null:gates.splice(i,1)[0];
          if(gate?.mode==="before"){gate.entered.resolve();await gate.resume.promise;}
          const result=await c.query(sql,values);
          if(gate?.mode==="after") {gate.entered.resolve();await gate.resume.promise;}
          return result;
        },
      };
    },
  };
}
test("transaction-client termination during paused authorization rejects and rolls back the complete aggregate",async()=>{
  const f=await created(), before=await databaseState(), entered=deferred(), resume=deferred();
  f.hooks.verify=async()=>{entered.resolve();await resume.promise;};
  const pending=create(f,f.session,"LOWER","another-key");
  const rejectedPending=rejected(pending,"STORAGE_UNAVAILABLE");
  try {
    await entered.promise;
    const clients=(await admin.query(`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
      AND usename='sedad_motor_writer' AND state='idle in transaction'`)).rows;
    assert.equal(clients.length,1);
    await admin.query("SELECT pg_terminate_backend($1)",[clients[0].pid]);
    await rejectedPending;
    await assertOnlyFenceChanged(before);
  } finally {resume.resolve();}
});
test("lease loss during a paused command write rejects, rolls back and fences before successor use",async()=>{
  const p=pausingPool(),f=await fixture("postgres",p),s=await f.open(),before=await databaseState();
  const gate=p.pause(/INSERT INTO motor_commands/);
  const pending=create(f,s), failed=rejected(pending,"STORAGE_UNAVAILABLE");
  try {
    await gate.entered;
    const leases=(await admin.query(`SELECT pid FROM pg_locks WHERE locktype='advisory' AND granted
      AND mode='ExclusiveLock' AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
      AND objsubid=1`)).rows;
    // One session lease plus one transaction lock: identify the idle lease.
    const lease=(await admin.query(`SELECT pid FROM pg_stat_activity WHERE pid=ANY($1::int[])
      AND state='idle'`,[leases.map(r=>r.pid)])).rows;
    assert.equal(lease.length,1);
    await admin.query("SELECT pg_terminate_backend($1)",[lease[0].pid]);
    await failed; await assertOnlyFenceChanged(before);
    await f.restart();
    await rejected(()=>create(f,s,"LOWER","old-session"),"CONTROL_REACQUISITION_REQUIRED");
    const fresh=await f.open("fresh-after-loss");
    assert.equal((await create(f,fresh,"LOWER","fresh-command")).receipt.command.state.status,"PENDING");
  } finally {gate.release();}
});
test("close aborts an in-flight write and retains the lease through rollback/fencing before successor startup",async()=>{
  const p=pausingPool(),f=await fixture("postgres",p),s=await f.open(),before=await databaseState();
  const write=p.pause(/INSERT INTO motor_commands/);
  const pending=create(f,s),failed=rejected(pending,"STORAGE_UNAVAILABLE");
  let fence,closing;
  const successor=new PostgresMotorRepository(writer,options(`successor-${++epoch}`));
  repositories.push(successor);
  try {
    await write.entered;
    fence=p.pause(/UPDATE motor_control_states SET storage_fenced=true,row_version/);
    closing=f.repository.close();
    let closed=false;void closing.then(()=>{closed=true;});
    await fence.entered;
    assert.equal(closed,false);
    await rejected(()=>successor.start(),"SINGLE_EXECUTOR_REQUIRED");
    fence.release();await failed;await closing;
    await assertOnlyFenceChanged(before);
    await successor.start();
    await successor.withDevice(target,"NORMAL",async tx=>{
      assert.equal(tx.storageFenced,true);assert.equal(tx.state.commands.size,0);tx.skipCommit();
    });
    const after=await databaseState(),expected=structuredClone(before);
    const h=expected.motor_control_states[0];
    h.storage_fenced=true;h.runtime_epoch=options(`successor-${epoch}`).runtimeEpoch;
    assert.match(after.motor_control_states[0].executor_incarnation,/^[0-9a-f]{64}$/);
    assert.notEqual(after.motor_control_states[0].executor_incarnation,h.executor_incarnation);
    h.executor_incarnation=after.motor_control_states[0].executor_incarnation;
    h.row_version=(BigInt(h.row_version)+2n).toString();
    assert.deepEqual(after,expected);
  } finally {write.release();fence?.release();await closing;}
});
for(const sameEpoch of [false,true]) {
test(`${sameEpoch?"same-epoch":"different-epoch"} delayed cleanup cannot modify successor incarnation, command, runtime or receipts`,async()=>{
  const p=pausingPool(),f=await fixture("postgres",p),s=await f.open(),old=f.repository;
  const oldService=f.service,oldHead=(await databaseState()).motor_control_states[0];
  const write=p.pause(/INSERT INTO motor_commands/);
  let oldSucceeded=false;
  const pending=create(f,s).then(result=>{oldSucceeded=true;return result;});
  const failed=rejected(pending,"STORAGE_UNAVAILABLE");
  let fence;
  try {
    await write.entered;
    fence=p.pause(/UPDATE motor_control_states SET storage_fenced=true,row_version/,"before");
    const leases=(await admin.query(`SELECT pid FROM pg_stat_activity WHERE usename='sedad_motor_writer'
      AND datname=current_database() AND state='idle'
      AND pid IN (SELECT pid FROM pg_locks WHERE locktype='advisory' AND granted)`)).rows;
    assert.equal(leases.length,1);
    await admin.query("SELECT pg_terminate_backend($1)",[leases[0].pid]);
    await fence.entered;
    const successorEpoch=sameEpoch?oldHead.runtime_epoch:`new-owner-${++epoch}`;
    const successor=new PostgresMotorRepository(writer,options(successorEpoch));
    repositories.push(successor);await successor.start();
    const stamped=(await databaseState()).motor_control_states[0];
    assert.equal(stamped.runtime_epoch,successorEpoch);
    assert.equal(stamped.storage_fenced,true);
    assert.match(stamped.executor_incarnation,/^[0-9a-f]{64}$/);
    assert.notEqual(stamped.executor_incarnation,oldHead.executor_incarnation);
    f.replaceRepository(successor);
    const fresh=await f.open("new-owner-session");
    const original=await create(f,fresh,"LOWER","new-owner-command");
    f.receipt=original.receipt;
    assert.equal(original.receipt.command.state.status,"PENDING");
    const accepted=await report(f,"ACCEPTED");
    const executing=await report(f,"EXECUTING","2","new-owner-event");
    assert.equal(executing.receipt.command.state.status,"EXECUTING");
    const beforeOldCleanup=await databaseState();
    fence.release();await failed;await old.close();
    assert.equal(oldSucceeded,false);
    await rejected(()=>oldService.create(f.contexts.user,"net-a",intent(s,"LOWER","old-again")),"EXECUTOR_NOT_AVAILABLE");
    assert.throws(()=>old.withDevice(target,"NORMAL",async()=>{}),e=>e.code==="EXECUTOR_NOT_AVAILABLE");
    assert.deepEqual((await create(f,fresh,"LOWER","new-owner-command")).receipt,original.receipt);
    assert.deepEqual((await report(f,"ACCEPTED")).receipt,accepted.receipt);
    assert.deepEqual((await report(f,"EXECUTING","2","new-owner-event")).receipt,executing.receipt);
    await successor.withDevice(target,"NORMAL",async tx=>{
      assert.equal(tx.storageFenced,false);
      assert.equal(tx.state.sessions.get(fresh.id).active,true);
      assert.deepEqual(tx.state.commands.get(original.receipt.command.state.id),executing.receipt.command);
      tx.skipCommit();
    });
    assert.deepEqual(await databaseState(),beforeOldCleanup);
  } finally {write.release();fence?.release();}
});
}
function headProjectionPool() {
  let project=row=>row;
  return {
    projectHead(fn){project=fn;},
    async connect(){
      const raw=await writer.connect();
      return {
        on:(...a)=>raw.on(...a),removeListener:(...a)=>raw.removeListener(...a),
        end:()=>raw.end(),release:destroy=>raw.release(destroy),
        async query(sql,values){
          const result=await raw.query(sql,values);
          return /SELECT \* FROM motor_control_states/.test(sql)?
            {...result,rows:result.rows.map(row=>project({...row}))}:result;
        },
      };
    },
  };
}
test("incarnation is generated internally and cannot be supplied in caller options",()=>{
  let connects=0;
  assert.throws(()=>new PostgresMotorRepository({connect:()=>{connects++;throw Error("must not connect");}},
    {...options("caller-label"),executorIncarnation:"1".repeat(64)}));
  assert.equal(connects,0);
});
test("incarnation is shared across owned targets and rotates on same-epoch startup",async()=>{
  const f=await fixture();await f.open();
  const deviceB={};
  f.grants.set(deviceB,{...scope,kind:"DEVICE",id:"pi-b",net:"net-b",active:true});
  await f.service.openSession(deviceB,"net-b",{sessionId:"session-b",bootId:"boot-b"});
  const before=await databaseState(),heads=before.motor_control_states;
  assert.equal(heads.length,2);
  assert.match(heads[0].executor_incarnation,/^[0-9a-f]{64}$/);
  assert.equal(heads[0].executor_incarnation,heads[1].executor_incarnation);
  await f.repository.close();
  const successor=new PostgresMotorRepository(writer,options(heads[0].runtime_epoch));
  repositories.push(successor);await successor.start();
  const after=await databaseState(),expected=structuredClone(before),token=after.motor_control_states[0].executor_incarnation;
  assert.match(token,/^[0-9a-f]{64}$/);assert.notEqual(token,heads[0].executor_incarnation);
  for(const head of expected.motor_control_states){
    head.executor_incarnation=token;head.storage_fenced=true;
    head.row_version=(BigInt(head.row_version)+1n).toString();
  }
  assert.deepEqual(after,expected);
  for(const id of ["net-a","net-b"])await successor.withDevice({...target,safetyNetDeviceId:id},"NORMAL",async tx=>{
    assert.equal(tx.storageFenced,true);tx.skipCommit();
  });
});
test("incarnation SQL constraints reject missing and malformed tokens without changing state",async()=>{
  await created();const before=await databaseState();
  for(const value of [null,"","0".repeat(63),"0".repeat(65),"A".repeat(64),"z".repeat(64)]){
    await assert.rejects(()=>writer.query("UPDATE motor_control_states SET executor_incarnation=$1",[value]),
      e=>e.code===(value===null?"23502":"23514"));
    assert.deepEqual(await databaseState(),before);
  }
});
for(const field of ["runtime_epoch","executor_incarnation"]) {
test(`incarnation ownership checks reject a mismatched ${field} without fencing that owner`,async()=>{
  const f=await created(),head=(await databaseState()).motor_control_states[0];
  const value=field==="runtime_epoch"?"replacement-epoch":
    (head.executor_incarnation[0]==="0"?"1":"0")+head.executor_incarnation.slice(1);
  // Fixed test-owned column literals, never caller input.
  await admin.query(`UPDATE motor_control_states SET ${field}=$1`,[value]);
  const before=await databaseState();
  await rejected(()=>current(f),"EXECUTOR_NOT_AVAILABLE");
  assert.deepEqual(await databaseState(),before);
});
}
test("missing incarnation in a loaded ownership row denies processing and fences only the actual owner",async()=>{
  const p=headProjectionPool(),f=await created("postgres",p),before=await databaseState();
  p.projectHead(row=>{delete row.executor_incarnation;return row;});
  await rejected(()=>current(f),"EXECUTOR_NOT_AVAILABLE");
  await assertOnlyFenceChanged(before);
});
test("incarnation compare-and-swap rejects a stale ownership projection and rolls back every write",async()=>{
  const p=headProjectionPool(),f=await fixture("postgres",p),s=await f.open();
  const oldToken=(await databaseState()).motor_control_states[0].executor_incarnation;
  const replacement=(oldToken[0]==="0"?"1":"0")+oldToken.slice(1);
  await admin.query("UPDATE motor_control_states SET executor_incarnation=$1",[replacement]);
  const before=await databaseState();
  // Simulate a stale/corrupt driver projection to exercise the write-side CAS,
  // independently of the earlier read-side ownership rejection.
  p.projectHead(row=>({...row,executor_incarnation:oldToken}));
  await rejected(()=>create(f,s),"EXECUTOR_NOT_AVAILABLE");
  assert.deepEqual(await databaseState(),before);
});
test("shutdown after COMMIT was issued reports uncertainty, fences durable state and only replays its original receipt",async()=>{
  const p=pausingPool(),f=await fixture("postgres",p),s=await f.open();
  const gate=p.pause(/^COMMIT$/);
  const pending=create(f,s),failed=rejected(pending,"COMMIT_OUTCOME_UNKNOWN");
  try {
    await gate.entered;
    await f.repository.close();await failed;
    const state=await databaseState();
    assert.equal(state.motor_commands.length,1);
    assert.equal(state.motor_command_events.length,1);
    assert.equal(state.motor_control_sessions.length,1);
    assert.equal(state.motor_control_states.length,1);
    assert.equal(state.motor_control_states[0].storage_fenced,true);
    assert.equal(state.motor_commands[0].payload.state.status,"PENDING");
    const original=state.motor_commands[0].creation_receipt;
    await f.restart();
    const retry=await create(f,s);
    assert.equal(retry.replayed,true);assert.deepEqual(retry.receipt,original);
    assert.equal((await counts()).motor_commands,1);
    assert.equal((await f.service.get(f.contexts.user,"net-a",original.command.state.id)).command.state.status,"FAILED");
  } finally {gate.release();}
});
for(const variant of ["reversed","duplicated","watermark"]) {
  test(`corrupt persisted device-event sequence ${variant} is rejected`,async()=>{
    const f=await created();await report(f,"ACCEPTED");await report(f,"EXECUTING","2","event-b");
    let draft;
    await f.repository.withDevice(target,"NORMAL",async tx=>{draft=structuredClone(tx.state);tx.skipCommit();});
    const seqs=variant==="reversed"?["2","1"]:variant==="duplicated"?["1","1"]:["1","2"];
    for(const [i,id] of ["event-a","event-b"].entries()) {
      const r=draft.deviceEvents.get(id),fp=JSON.parse(r.fingerprint);
      fp.frame.sequence=seqs[i];r.fingerprint=canonical(fp);
    }
    if(variant==="watermark")draft.sessions.get(f.session.id).eventSequence="3";
    assert.throws(()=>validateState(draft,target,options("mapping")),e=>e.code==="CORRUPT_MOTOR_STORAGE");
    const c=await admin.connect();
    try {
      await c.query("BEGIN");await c.query("ALTER TABLE motor_command_events DISABLE TRIGGER USER");
      if(variant==="duplicated") {
        await assert.rejects(()=>c.query(`UPDATE motor_command_events SET device_event_sequence='1'
          WHERE device_event_id='event-b'`),e=>e.code==="23505");
        await c.query("ROLLBACK");
        assert.equal((await current(f)).command.state.status,"EXECUTING");
        return;
      }
      if(variant==="reversed") {
        for(const [id,seq] of [["event-a","3"],["event-b","1"],["event-a","2"]]) {
          const r=draft.deviceEvents.get(id),fp=JSON.parse(r.fingerprint);fp.frame.sequence=seq;
          await c.query(`UPDATE motor_command_events SET device_event_sequence=$2,device_fingerprint=$3
            WHERE device_event_id=$1`,[id,seq,canonical(fp)]);
        }
      } else await c.query(`UPDATE motor_control_sessions SET event_sequence='3',
        payload=jsonb_set(payload,'{eventSequence}','"3"')`);
      await c.query("ALTER TABLE motor_command_events ENABLE TRIGGER USER");await c.query("COMMIT");
    } finally {await c.query("ROLLBACK");c.release();}
    const before=await databaseState();
    await rejected(()=>current(f),"CORRUPT_MOTOR_STORAGE");
    await assertOnlyFenceChanged(before);
  });
}
for(const synchronous of [false,true]) {
  test(`startup ${synchronous?"synchronous":"asynchronous"} acquisition rejection resets starting`,async()=>{
    let first=true;
    const pool={connect:()=>{
      if(first){first=false;if(synchronous)throw Error("synthetic");return Promise.reject(Error("synthetic"));}
      return writer.connect();
    }};
    const repo=new PostgresMotorRepository(pool,options(`retry-${++epoch}`));repositories.push(repo);
    await rejected(()=>repo.start(),"STORAGE_UNAVAILABLE");
    await repo.start();await repo.withDevice(target,"NORMAL",async tx=>{tx.skipCommit();});
  });
}
for(const closeBeforeLate of [false,true]) {
  test(`startup acquisition timeout resets state; late client is destroyed ${closeBeforeLate?"after close":"after successful retry"}`,async()=>{
    const late=deferred(),destroyed=deferred();let calls=0;
    const pool={connect:()=>++calls===1?late.promise:writer.connect()};
    const o=options(`late-${++epoch}`);o.limits.connectMs=60;
    const repo=new PostgresMotorRepository(pool,o);repositories.push(repo);
    await rejected(()=>repo.start(),"STORAGE_UNAVAILABLE");
    if(closeBeforeLate)await repo.close();else await repo.start();
    const raw=await writer.connect();
    late.resolve({
      query:(...a)=>raw.query(...a),on:(...a)=>raw.on(...a),removeListener:(...a)=>raw.removeListener(...a),
      end:()=>raw.end(),
      release:destroy=>{raw.release(destroy);destroyed.resolve(destroy);},
    });
    assert.equal(await destroyed.promise,true);
    if(!closeBeforeLate)await repo.withDevice(target,"NORMAL",async tx=>tx.skipCommit());
  });
}
test("heartbeat renewal and outputs-disabled completion round-trip through PostgreSQL",async()=>{
  const f=await created();await report(f,"ACCEPTED");await report(f,"EXECUTING","2","event-b");
  f.at(5);
  const renewed=await f.service.heartbeat(f.contexts.device,"net-a",{
    type:"control",v:1,kind:"heartbeat",bootId:f.session.bootId,generation:f.session.generation,
    sessionId:f.session.id,sequence:"2",challengeId:f.session.grant.challengeId,
  });
  assert.equal(renewed.uartSequence,"2");assert.notEqual(renewed.grant.challengeId,f.session.grant.challengeId);
  f.at(6);const completion=await report(f,"OUTPUTS_DISABLED","3","event-c");
  assert.equal(completion.receipt.command.state.status,"FAILED");
  assert.equal(completion.receipt.command.state.reason,"POSITION_UNVERIFIED");
  const now=await current(f);assert.equal(now.control.physicalPosition,"UNKNOWN");
  assert.equal(now.control.physicallyStationary,null);
  assert.deepEqual((await report(f,"OUTPUTS_DISABLED","3","event-c")).receipt,completion.receipt);
});
test("destroyed checked-out clients close before returning to pg-pool, including late socket errors",async()=>{
  let destroyed=0;
  const pool={async connect(){
    const raw=await writer.connect();let ended=false;
    return {
      query:(...a)=>raw.query(...a),on:(...a)=>raw.on(...a),removeListener:(...a)=>raw.removeListener(...a),
      end:async()=>{await raw.end();ended=true;},
      release:destroy=>{
        if(destroy){assert.equal(ended,true);destroyed++;}
        raw.release(destroy);
      },
    };
  }};
  const f=await created("postgres",pool), entered=deferred(),resume=deferred();
  f.hooks.verify=async()=>{entered.resolve();await resume.promise;};
  const failed=rejected(create(f,f.session,"LOWER","another"),"STORAGE_UNAVAILABLE");
  try {
    await entered.promise;
    const clients=(await admin.query(`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
      AND usename='sedad_motor_writer' AND state='idle in transaction'`)).rows;
    assert.equal(clients.length,1);
    await admin.query("SELECT pg_terminate_backend($1)",[clients[0].pid]);
    await failed;await f.repository.close();
    assert.ok(destroyed>=2); // Broken transaction, fence client, executor lease.
  } finally {resume.resolve();}
});
