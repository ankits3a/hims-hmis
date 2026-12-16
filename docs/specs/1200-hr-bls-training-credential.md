---
issue: 1200
status: built
approved: 2026-12-11
---
# SPEC — BLS training also records the roster BLS credential (#1200)

Status: APPROVED 2026-12-11 under the owner's authorization ("write all the HR spec and execute them"; "keep moving
ahead"). Built on HR-1 (#1179) and HR-3 (#1181). Coding runs on Opus at medium effort.

## What it is for

The training register (HR-3) and the credentials that roster rules check (HR-1) are separate today. A person trained in
BLS through HR → Training still shows no BLS credential, so roster keeps flagging them.

## Decided (DECIDED)

- When a session of a course whose key is also a credential kind (today: `bls`) is recorded, each attendee **with a
  login** also gets that credential through roster's `recordCredentialForHr`: valid from the session date until
  the day after the training record's valid-until date (a credential stores the day it expires), so both lapse
  together, recorded by the same person, reference "Training session <session id>".
- The credential is **not verified**. Verifying stays a separate act by someone else (maker and checker, HR-1).
- An attendee without a login gets the training record only; the session still saves.
- Voiding a training record does not touch the credential. HR withdraws or corrects it in the credential section.

## Done means

- **D1** Recording a BLS session for a person with a login creates exactly one `bls` credential for that login, valid
  from the session date until the day after the training record's valid-until date (a credential stores the day it
  expires), so both lapse together, not verified, with the session id in its reference.
- **D2** Recording a BLS session for a person without a login saves the training record and creates no credential.
- **D3** The person who recorded the session cannot verify that credential (`verifier_conflict`); another HR login can.
