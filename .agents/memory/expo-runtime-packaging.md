---
name: Expo runtime packaging
description: Distinguish disposable build output from runtime assets and validate native bundle registrations, not just manifests.
---

Production-required Expo output must be excluded from Git without excluding it
from the published image. Treat it as runtime input, not disposable reports.

**Why:** A production incident had clean build logs and a working QR landing
page while native manifest lookups returned 404; a deployment-ignore rule
targeted the required output directory. Image contents were not directly
observable, so that packaging cause must not be overstated as telemetry proof.

**How to apply:** Validate required manifests and all referenced content in the
runtime catalogue before accepting readiness; verify native requests, not only
the browser landing page.

Source package layouts must not become public asset paths or justify weakening
hidden-file/symlink protections.

**Why:** pnpm dependency assets retain hidden directory and parent-traversal
segments. A successful copy count did not mean those assets entered the secure
catalogue. Native image variants may have different content on iOS and Android.

**How to apply:** Use safe deterministic public locations, preserve content and
scale/platform selection, and check bundle asset registrations as well as
manifest assets—Metro manifests can list no assets at all.

A workspace Expo CLI login does not update a published, frozen Metro manifest.
Do not treat self-hosted Metro manifests as Expo-hosted published updates.

**Why:** Physical iOS Expo Go reported a CLI not signed in even though the
running development process had the correct account. The saved production
manifest predated login; an authenticated local rebuild retained the generated
public identity metadata without copying any credentials.

**How to apply:** Compare the served and live-development identity metadata,
then regenerate through the actual authenticated CLI. Never fabricate identity
fields or package CLI login state. A fresh publishing builder may not inherit
workspace authentication; verify supported managed build identity before
claiming republishing will resolve the phone's account check.
