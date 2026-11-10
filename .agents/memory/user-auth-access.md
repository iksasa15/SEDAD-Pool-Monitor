---
name: User authentication and existing data
description: Explicit approval boundary for legacy pool data, user/device separation, and environment testing limits.
---

Keep the API, PostgreSQL and Replit-managed Clerk together in this project.

**Why:** The user reports that Replit Support confirmed this managed Clerk setup
cannot move to Render and recommended keeping these services together.

**How to apply:** Do not propose exporting the managed tenant or splitting the
backend as the default hosting path. Production identities need a separate,
explicit verified owner approval; matching a development account's email is
never approval. Preserve development grants rather than repurposing them for
new production subjects.

Signing in must never automatically grant access to SEDAD's pre-existing pool
records. Obtain the verified Clerk account identity and explicit owner-link
confirmation before associating an existing Owner profile. Seeded names/emails
are not evidence of ownership; do not assign the first new account as owner.

**Why:** The user explicitly requires preserving saved records without assigning
them to arbitrary new users. The legacy data describes one pool without
per-record tenant keys.

**How to apply:** Keep approval separate from authentication. Use explicit
operator-reviewed links only, and add actual pool ownership/scoped queries before
supporting multiple pools. Denied sessions show access pending or sign-in
recovery, never successful demo data. Keep Pi credentials independent of user
sessions.

Retire user-specific cache clients on account changes, not merely clear them.

**Why:** Old asynchronous mutation callbacks may settle after logout and
repopulate a shared cache belonging to the next account.

**How to apply:** Give each signed-in identity a distinct cache lifetime, cancel
requests and clear private local data at sign-out, and unmount monitoring/alarms
when access is lost.

Replit's private-app boundary can block external browser testers before the app
loads, including after a Clerk test helper creates an app session.

**Why:** The browser tester observed Replit's login gate instead of SEDAD. App
authentication does not satisfy the platform access gate.

**How to apply:** Report that end-to-end verification as blocked, not passed.
Do not change visibility or bypass protection to make tests pass. Workspace
HTTP checks and unit tests verify different boundaries.

Keep the authentication form's lifetime tied to user/session identity, not
token-getter callback identity.

**Why:** The installed Expo Clerk hook wraps its token getter in a fresh
function on render. Treating that callback as a new session unmounts an
in-flight form, losing both entered values and errors delivered afterward.
Isolated form tests with stable mocked callbacks miss this failure.

**How to apply:** Forward token calls through a current callback reference
without resetting the access gate. Exercise the real session boundary together
with the form, including a callback refresh during a pending rejected request.
Never persist passwords to compensate for component remounts.

Production access requires an issuer- and environment-bound grant for the exact
verified production Clerk subject and explicitly approved existing Owner.
Development access must never authorize production, even with a matching email.

**Why:** The user requires an explicit verified-owner approval at production
cutover while preserving all existing records and development owner access.

**How to apply:** Preserve legacy development grants as development-only data;
do not backfill production grants, auto-approve first signup, or infer identity
from email. Any operator approval must resolve the exact production subject,
issuer and existing Owner ID, refusing conflicts and revoked links.

Use the production database SQL console for operator Owner approval, with
manual production Clerk identity and verified-email confirmation first.

**Why:** The user reports that Replit Support confirmed this is the supported
approval route; a production shell is not a prerequisite.

**How to apply:** Follow the console procedure in PREPUBLICATION.md. SQL cannot
independently verify Clerk accounts or live runtime configuration, so never
present operator attestations as automatic identity verification. Do not run
an approval without separate explicit authorization.
