# Secret Santa

A small Secret Santa web app. The host types everyone's names. Each person gets a personal link and code, opens it, waits for the draw, then reveals who they are gifting to.

- Frontend: plain HTML, CSS and JavaScript (no build). Works on GitHub Pages.
- Backend: Firebase **Realtime Database + Anonymous Auth only**. It runs on the free **Spark plan**: no Cloud Functions, no billing, no card.
- All rules live in `database.rules.json`. The draw runs in the host's browser.

## How it works

1. The host enters their name, a room name and everyone's names (one per line).
2. The app makes a 6-letter **room code**, an 8-letter **personal code** for each person and a 16-letter **recovery code** for the host.
3. The host shares each person's **personal link** (`...#room=ABC123&code=XXXXXXXX`), for example through WhatsApp with the Share button. People never type their name.
4. Each person opens their link and sees their own **recovery code** (save it to open the result on another phone or browser).
5. The host presses **Start Random Draw**. Everyone can then reveal. The host can **Re-shuffle** for a new draw, or **add/remove people and re-shuffle**, at any time. Each person presses **Reveal My Secret Santa**.

## Setup

### 1. Create a Firebase project
Go to <https://console.firebase.google.com>, click **Add project**, pick a name (Analytics is not needed). Stay on the free **Spark** plan.

### 2. Register a web app
**Project settings > General > Your apps > Web (`</>`)**. Copy the config values into `firebase-config.js` (`apiKey`, `authDomain`, `databaseURL`, `projectId`, `appId`). This config is **not secret**; it only identifies your project. The repo already holds the values for `secret-santa-fa635`.

### 3. Enable Anonymous Authentication
**Build > Authentication > Get started > Sign-in method > Anonymous > Enable > Save.**

### 4. Authorize your website domain
**Authentication > Settings > Authorized domains > Add domain**: add `YOUR_NAME.github.io`. Without this, sign-in fails on GitHub Pages. (`localhost` is already allowed.)

### 5. Create the Realtime Database
**Build > Realtime Database > Create database**, choose a location, start in **locked mode**. Copy the database URL into `databaseURL` in `firebase-config.js` if it differs.

### 6. Publish the security rules
Easiest: open **Realtime Database > Rules**, paste the whole content of `database.rules.json` and click **Publish**.

Or with the CLI (nothing installed globally):

```bash
cp .firebaserc.example .firebaserc      # put your project id inside
npx firebase-tools login
npx firebase-tools deploy --only database
```

### 7. Host on GitHub Pages
1. Put the files in a GitHub repository.
2. **Settings > Pages > Deploy from a branch**, pick `main` and `/ (root)`, Save.
3. Your site is at `https://YOUR_NAME.github.io/REPO_NAME/`. All URLs are relative, so the sub-path works.

## Test locally with the emulators
Needs Java 25+ (required by current `firebase-tools`) and Node.js.

```bash
npx firebase-tools emulators:start --project demo-secret-santa
npx serve -l 5500 .          # in a second terminal
```
Open <http://localhost:5500/?emulator=1>. That flag (localhost only) uses the demo project and local emulators, so your real project is untouched. Use a private window as a second person.

Unit tests for the draw: `npm test` (Node 22, no dependencies).

## Room lifetime
A room is readable for 7 days (`604800000` ms) after it was created. The same number is in `database.rules.json` and `ROOM_TTL_MS` in `app.js`; change both together. There is **no scheduled cleanup** on the Spark plan: after 7 days the data becomes unreadable, and it is deleted the next time anyone who has the room opens the app.

## Privacy and honest limitations
- The **draw runs in the host's browser**. The app never shows it to the host and never stores it anywhere except the database. But a technically skilled host could modify their own page to look at the result before it is saved. Only the receiving person's account can read each assignment, not even the host.
- The **host sees every personal code** (to send the links). Each code works once, so if someone else uses it first the real person gets an error and the host can notice. A host could also take over a seat that nobody has joined yet.
- Your **recovery code is private**. For the host it is also the host key: anyone with it can take over as host. The host cannot learn other people's recovery codes.
- Personal codes are guessable only by trying about 10^12 combinations, but there is no rate limiting on the free plan.
- The **project owner** (anyone with access to the Firebase console) can read the whole database.
- Anonymous accounts live in the browser. Clearing site data loses access, which is why recovery codes exist.

## Troubleshooting
- **Setup screen:** `firebase-config.js` still has placeholders.
- **"Could not sign in":** enable Anonymous sign-in and add your `github.io` domain to Authorized domains.
- **"That was not allowed":** rules not published, or the action is not allowed (not the host, or room expired).
- **Nothing loads:** check `databaseURL` (copy it from the console).

## Files
`index.html`, `style.css`, `app.js`, `draw.js` (frontend and draw) · `firebase-config.js` · `database.rules.json` · `firebase.json` · `tests/draw.test.mjs` · `docs/ENGINEERING_CONTEXT_MAP.md`.
