# Hoop Tally

Basketball stat keeping for a team, on a phone or tablet.

- **Without signing in**, everything is saved in the browser on that one device (localStorage).
- **Signed in** (Google or an emailed link), a team lives in Firebase and every coach on the
  team's list can log stats and see every game, live, from their own phone. Two coaches can
  log the same game at once. Taps made without a signal are kept and sent when it returns.

Live site: https://dkrcatovich.github.io/hoop-tally/

## Run it

    python3 serve.py

Then open http://localhost:8774 on the Mac, or the phone address it prints
(phone on the same Wi-Fi).

## How it works

- **Roster**: team name plus players (number and name). Each new game copies the roster,
  so later roster changes never alter old games.
- **Game screen**: the bench (everyone not playing) sits at the top, the floor (up to 5)
  below. Drag a bench player onto the floor or onto a floor player to swap them; drag a
  floor player's name bar back to the bench to sub out. Tapping works too: tap one player,
  then tap where they should go.
- **Stat buttons** on each floor player: Paint make/miss (2), Outside make/miss (2),
  3PT make/miss (3), FT make/miss (1), Rebound, Tie-up, Turnover, Turnover forced.
- **Opponent scored +1/+2/+3** keeps their score, which drives plus/minus.
- **+/-** is computed, never entered: every scoring event remembers who was on the floor,
  and each of them gets +points (ours) or -points (theirs).
- **Undo** removes the last action (stats, opponent points, or a substitution).
  The Log tab lists everything with a running score; any stat can be deleted there.
- **Box score**: Out counts every shot outside the paint, 3s included. Share sends it as
  text (Android share sheet, or copies to the clipboard).
- **Back up / Restore** on the home screen saves all data to a JSON file and loads it back.

## Shared teams (Firebase)

Uses the same Firebase project as Card Table (`dk-games-a342c`).

- Only emails in the `approved` collection (Firebase console) can **create** a team.
- The team's creator adds or removes coach emails in Roster > Coaches. Coaches don't need
  to be approved; being on a team's list is enough to read and log for that team.
- Undo takes back your own last tap, never another coach's.
- Security rules are in `firestore.rules`. That file covers **all** the games in the
  Firebase project, so paste the whole file into Firestore > Rules and Publish.

Firestore layout:

    hoopTeams/{teamId}                          name, owner, coaches [emails], players
    hoopTeams/{teamId}/games/{gameId}           opponent, date, players, floor, score
    hoopTeams/{teamId}/games/{gameId}/events/{id}   one tap each

Testing locally against Firebase's emulators (needs Java and firebase-tools):
`firebase emulators:start --only auth,firestore --project dk-games-a342c`, then open
http://localhost:8774/?emu

## Files

- `stats.js`: stat definitions and the box-score math (pure functions, no screen code)
- `app.js`: screens, saving, drag-to-sub
- `cloud.js`: sign-in and shared teams; `vendor/firebase/`: Firebase JS SDK 13.5.0
- `firestore.rules`, `firebase.json`: security rules (all games) and emulator settings
- `style.css`, `index.html`, `manifest.webmanifest`, `sw.js` (offline, network-first)
- `tools/check.js`: tests for the math, run with `node tools/check.js`
- `tools/icon.html`: source for the app icon
