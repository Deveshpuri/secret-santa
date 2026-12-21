# Engineering Context Map - Secret Santa

## §0 Memory + persistence
- Static frontend (GitHub Pages, no build) + Firebase RTDB + Anonymous Auth. Spark plan: NO Cloud Functions.
- Per-device: `localStorage["secretSanta.rooms.v2"]` = `{room: {room,name,isHost,pid,personName,recoveryCode,code?,fresh?}}`.
- TTL 7 days: `ROOM_TTL_MS` (app.js) and `604800000` in database.rules.json (generated; keep in sync).

## §1 Working mode
Read this map first, targeted reads, concise replies. Update after material architecture changes only.

## §2 Architecture map
All data under `rooms/{room}`: `name, createdAt(serverTimestamp), status waiting|completed, people/{pid}{name} (host pid="host"), codes/{code}=pid, claims/{pid}=uid, members/{uid}{pid,proof}, recovery/{rc}=pid, assignments/{pid}=targetPid`.
- Browser writes everything; `database.rules.json` is the only enforcement (default deny). H = `claims/host === auth.uid` (host rights move with the claim).
- Reads: createdAt any user; name/status/people/claims active members; codes list host only (single `codes/$code` and `recovery/$rc` any user: the code is the capability); assignments/$pid only the seat holder.
- Rules cascade: parent grants can't be revoked below; room node write = create (absent, host claim) or delete (host or expired).
- Multi-path `update(ref(db), {...})` is used for join, recover, add, remove, draw so rules see the post-write state via `newData.parent()`.
- No cleanup job: expired rooms are deleted by clients (`purgeExpired`).

### §2.1 End-to-end flow
Create: one `set()` of the whole room (host claim, host recovery code, codes for each name).
Join: read createdAt -> read `codes/{code}` -> atomic update members+claims+recovery. Recover: same with `recovery/{rc}` (code stays valid).
Draw: host fetches people, `drawAssignments`, one atomic update of status + all assignments; never stored/logged.
Reveal: read `assignments/{ownPid}`, resolve name through people.
Gone detection: claims listener / denied reads -> `gone()` checks room state, drops entry only if confirmed.

## §3 Docs
README.md, this map, `.cursor/rules/main.mdc`.

## §4 UI ownership
index.html `view-*` sections; style.css (mobile first, `.room.host` reorders cards, sticky `.draw-bar`); app.js (all behaviour). User text via textContent only.

## §5 Risks
- Draw runs in the host's browser (a skilled host could peek). Host sees personal codes (single use).
- No rate limiting/App Check on Spark. Rules are the whole security model: test them in the emulator after edits.
- Client clock vs server: uses `.info/serverTimeOffset`.

## §6 Recovery workflow
Lost device: Join page > "Lost access?" with room + recovery code. Rooms stuck/expired: any member opening the app deletes them.

## §7 Future
Exclusion pairs, wishlists, App Check, Blaze-only scheduled cleanup (optional).

## §8 Symbols
- app.js: `roomState` ~110, `gone` ~190, create handler ~215, `joinWith` ~270, `recoverWith` ~315, `openRoom` ~345, `renderRoom` ~415, `hostRow` ~455, draw handler ~520, reveal ~560, `route` ~590, `init` ~620.
- draw.js: `randomInt`, `randomCode`, `shuffle`, `validateAssignments`, `drawAssignments`. Tests: tests/draw.test.mjs.
- database.rules.json: per-node `.read/.write/.validate` under `rooms/$room`.

## §9 Next task
Run the emulator tests for every rule (join twice, recover, remove, draw twice, expired) and fix any rule that the emulator rejects.
