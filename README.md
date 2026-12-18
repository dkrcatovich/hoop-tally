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

- **Teams**: add as many as you like, each with its own roster and games. A team is kept
  on this device, or shared (signed in) so other coaches can use it.
- **New game**: pick the team and type the opponent. Each game copies the team's roster,
  so later roster changes never alter old games.
- **Game screen**: the bench sits at the top, the floor (up to 5) below. Drag a bench player
  onto the floor or onto a floor player to swap them; drag a floor player's name bar back to
  the bench to sub out. Tapping works too: tap one player, then tap where they should go.
- **Stat buttons** on each floor player: Paint make/miss (2), Outside make/miss (2),
  3PT make/miss (3), FT (opens Make / Miss), Rebound, Assist, Tie-up, Turnover, TO forced.
- **On fire**: 3+ made field goals in a row lights the player's card up until the next miss.
- **Opponent scored +1/+2/+3** keeps their score, which drives plus/minus.
- **+/-** is computed, never entered: every scoring event remembers who was on the floor.
- **Undo** removes your last action. The Log tab lists everything with a running score.
- **Box score**: Out counts every shot outside the paint, 3s included. Share sends it as text.
- **Back up / Restore** on the home screen saves this device's teams to a JSON file.

## Shared teams (Firebase)

Uses the same Firebase project as Card Table (`dk-games-a342c`).

- Only emails in the `approved` collection (Firebase console) can **create or share** a team.
- Each team has its own coach list, with a level per coach: **Admin** (roster, coaches,
  stats, delete games), **Scorer** (stats, start games), **Viewer** (read only). Coaches
  don't need to be approved; being on a team's list is enough. The creator is always an
  Admin and is the only one who can delete the team.
- Undo takes back your own last tap, never another coach's.
- Security rules are in `firestore.rules`. That file covers **all** the games in the
  Firebase project, so paste the whole file into Firestore > Rules and Publish.

Firestore layout:

    hoopTeams/{teamId}                          name, owner, ownerEmail, coaches, roles, players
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
