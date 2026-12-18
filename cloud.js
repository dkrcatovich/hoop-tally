// Cloud: shared teams for several coaches (Firebase).
//
// Teams kept "on this device" live only in localStorage (see app.js). A shared team lives in
// Firestore, and every coach on its list sees it, with an access level per team:
//   admin  - edit the roster and the coach list, log stats, delete games
//   scorer - log stats and start games
//   viewer - see games and box scores only
// Each stat tap is its own small document, so two coaches logging the same game never
// overwrite each other, and both screens update live.
//
// Data layout (Firestore is a tree of collections and documents, a bit like nested dicts):
//   hoopTeams/{teamId}       name, owner (uid), ownerEmail, coaches [emails], roles {email: level}, players
//   hoopTeams/{teamId}/games/{gameId}            opponent, date, created, players, floor, score {us, opp}
//   hoopTeams/{teamId}/games/{gameId}/events/{eventId}   one stat tap / opponent basket / sub
//
// Who may read and write is enforced on Firebase's side by firestore.rules, not here,
// so the public config below is safe to publish.
//
// Offline: Firestore keeps a copy on the phone (persistentLocalCache). Taps made with no
// signal show up at once and are sent when the connection comes back.

const Cloud = (() => {
  const CONFIG = {
    apiKey: 'AIzaSyDhPra7AiCWpW4nGARvjHNjT5EcgOFS3p4',
    authDomain: 'dk-games-a342c.firebaseapp.com',
    projectId: 'dk-games-a342c',
    storageBucket: 'dk-games-a342c.firebasestorage.app',
    messagingSenderId: '327132332597',
    appId: '1:327132332597:web:bcb145f08601fe16bfe77c',
  };
  const WAS_SIGNED_IN = 'hoop-tally-cloud';
  const EMAIL_FOR_LINK = 'hoop-tally-email-for-link';
  // ?emu in the address uses Firebase's local emulators instead of the real project (for testing).
  const EMU = /[?&]emu\b/.test(location.search);
  const LEVELS = ['admin', 'scorer', 'viewer'];

  // state: 'off' | 'loading' | 'on' | 'need-email' | 'error'
  let state = 'off', user = null, fb = null, onChange = () => {};
  let teamDocs = [];          // team documents this coach is on
  let teamsLoaded = false;
  const games = {};           // teamId -> [game]
  const gameUnsubs = {};      // teamId -> stop listening
  let open = null;            // {teamId, gameId, events, unsub}: the one game whose taps we load
  let unsubTeams = null;
  let lastError = '';

  const changed = () => onChange();
  function fail(e, what = '') {
    console.warn('Cloud:', what, e.code || e);
    lastError = e.code === 'permission-denied' ? 'denied' : (e.message || String(e));
    changed();
  }
  const email = () => (user && user.email ? user.email.toLowerCase() : '');

  async function load() {
    if (fb) return fb;
    const [appMod, authMod, dbMod] = await Promise.all([
      import('./vendor/firebase/firebase-app.js'),
      import('./vendor/firebase/firebase-auth.js'),
      import('./vendor/firebase/firebase-firestore.js'),
    ]);
    const app = appMod.initializeApp(CONFIG);
    const db = dbMod.initializeFirestore(app, {
      localCache: dbMod.persistentLocalCache({ tabManager: dbMod.persistentMultipleTabManager() }),
    });
    const auth = authMod.getAuth(app);
    if (EMU) {
      authMod.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
      dbMod.connectFirestoreEmulator(db, '127.0.0.1', 8080);
    }
    fb = { ...authMod, ...dbMod, auth, db };
    fb.onAuthStateChanged(auth, onUser);
    return fb;
  }

  const teamRef = (tid) => fb.doc(fb.db, 'hoopTeams', tid);
  const gamesCol = (tid) => fb.collection(fb.db, 'hoopTeams', tid, 'games');
  const gameRef = (tid, gid) => fb.doc(fb.db, 'hoopTeams', tid, 'games', gid);
  const eventsCol = (tid, gid) => fb.collection(fb.db, 'hoopTeams', tid, 'games', gid, 'events');

  function stopAll() {
    if (unsubTeams) { unsubTeams(); unsubTeams = null; }
    for (const tid of Object.keys(gameUnsubs)) { gameUnsubs[tid](); delete gameUnsubs[tid]; delete games[tid]; }
    if (open && open.unsub) open.unsub();
    open = null; teamDocs = []; teamsLoaded = false;
  }

  function onUser(u) {
    user = u;
    stopAll();
    if (!u) { localStorage.removeItem(WAS_SIGNED_IN); state = 'off'; changed(); return; }
    localStorage.setItem(WAS_SIGNED_IN, '1');
    state = 'on'; lastError = '';
    // Every team whose coach list has my email, kept live.
    const q = fb.query(fb.collection(fb.db, 'hoopTeams'), fb.where('coaches', 'array-contains', email()));
    unsubTeams = fb.onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
      teamsLoaded = true;
      teamDocs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const ids = new Set(teamDocs.map((t) => t.id));
      // Start listening to the games of new teams, stop for teams I was removed from.
      const pending = new Set(snap.docs.filter((d) => d.metadata.hasPendingWrites).map((d) => d.id));
      for (const t of teamDocs) {
        // Wait until a brand-new team has reached the server; until then reading its games is refused.
        if (!gameUnsubs[t.id] && !pending.has(t.id)) {
          games[t.id] = games[t.id] || [];
          gameUnsubs[t.id] = fb.onSnapshot(fb.query(gamesCol(t.id), fb.orderBy('created')), (gs) => {
            games[t.id] = gs.docs.map((d) => ({ id: d.id, ...d.data() }));
            changed();
          }, (e) => { delete gameUnsubs[t.id]; fail(e, 'games'); });
        }
        // Teams made before access levels existed: the owner fills in roles once.
        if (!t.roles && t.owner === user.uid) {
          fb.updateDoc(teamRef(t.id), {
            roles: Object.fromEntries(t.coaches.map((e) => [e, 'admin'])), ownerEmail: email(),
          }).catch(fail);
        }
      }
      for (const tid of Object.keys(gameUnsubs)) {
        if (!ids.has(tid)) { gameUnsubs[tid](); delete gameUnsubs[tid]; delete games[tid]; }
      }
      changed();
    }, fail);
  }

  // Listen to one game's taps (only the open game, to keep reads low).
  function watchGame(tid, gid) {
    if (open && open.teamId === tid && open.gameId === gid) return;
    if (open && open.unsub) open.unsub();
    open = null;
    if (!tid || !gid || !fb || !user) return;
    open = { teamId: tid, gameId: gid, events: null, unsub: null };
    const o = open;
    o.unsub = fb.onSnapshot(fb.query(eventsCol(tid, gid), fb.orderBy('t')), (snap) => {
      o.events = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      changed();
    }, fail);
  }

  // Teams in the same shape app.js uses for device teams, plus sharing details.
  function teams() {
    return teamDocs.map((t) => ({
      ...t,
      cloud: true,
      role: (t.roles || {})[email()] || (t.owner === (user && user.uid) ? 'admin' : 'viewer'),
      games: (games[t.id] || []).map((g) => (open && open.teamId === t.id && open.gameId === g.id && open.events
        ? { ...g, events: open.events } : g)),
    })).sort((a, b) => a.name.localeCompare(b.name));
  }

  // How much an event moves the score: {us, opp}
  function scoreDelta(ev) {
    const p = eventPoints(ev);
    return { us: p > 0 ? p : 0, opp: p < 0 ? -p : 0 };
  }
  // Writes are not awaited: Firestore applies them locally at once and syncs in the background.
  const bg = (p, what) => p.catch((e) => fail(e, what));

  async function deleteGame(tid, gid) {
    const snap = await fb.getDocs(eventsCol(tid, gid));
    const refs = snap.docs.map((d) => d.ref);
    for (let i = 0; i < refs.length; i += 450) {
      const b = fb.writeBatch(fb.db);
      refs.slice(i, i + 450).forEach((r) => b.delete(r));
      await b.commit();
    }
    await fb.deleteDoc(gameRef(tid, gid));
  }

  // The same operations app.js does on a device team, done in Firestore instead.
  function store(tid) {
    const bump = (gid, d, sign) => {
      if (!d.us && !d.opp) return;
      bg(fb.updateDoc(gameRef(tid, gid), { 'score.us': fb.increment(sign * d.us), 'score.opp': fb.increment(sign * d.opp) }), 'score');
    };
    return {
      setTeamName(name) { bg(fb.updateDoc(teamRef(tid), { name }), 'name'); },
      setPlayers(players) { bg(fb.updateDoc(teamRef(tid), { players }), 'players'); },
      // Adding and removing one player at a time can't clobber another coach's change.
      addPlayer(p) { bg(fb.updateDoc(teamRef(tid), { players: fb.arrayUnion(p) }), 'players'); },
      removePlayer(p) { bg(fb.updateDoc(teamRef(tid), { players: fb.arrayRemove(p) }), 'players'); },
      // roles: {email: level}; the coach list is just its keys (kept separately for searching).
      setRoles(roles) { bg(fb.updateDoc(teamRef(tid), { roles, coaches: Object.keys(roles) }), 'coaches'); },
      newGame(g) {
        const { events, ...doc } = g;
        bg(fb.setDoc(gameRef(tid, g.id), { ...doc, score: { us: 0, opp: 0 }, createdBy: email() }), 'new game');
      },
      deleteGame(gid) { return deleteGame(tid, gid); },
      addEvent(g, ev) {
        bg(fb.setDoc(fb.doc(eventsCol(tid, g.id), ev.id), { ...ev, by: email() }), 'stat');
        bump(g.id, scoreDelta(ev), 1);
      },
      removeEvent(g, ev) {
        bg(fb.deleteDoc(fb.doc(eventsCol(tid, g.id), ev.id)));
        bump(g.id, scoreDelta(ev), -1);
      },
      setFloor(g, floor) { bg(fb.updateDoc(gameRef(tid, g.id), { floor }), 'floor'); },
      async deleteTeam() {
        for (const g of games[tid] || []) await deleteGame(tid, g.id);
        await fb.deleteDoc(teamRef(tid));
      },
    };
  }

  return {
    LEVELS,
    store,
    init(cb) {
      onChange = cb;
      const linkLanding = /[?&]mode=signIn/.test(location.search) && /oobCode=/.test(location.search);
      if (localStorage.getItem(WAS_SIGNED_IN) || linkLanding) {
        state = 'loading';
        load()
          .then(() => (linkLanding ? this.finishEmailLink() : null))
          .then((r) => { if (r === 'need-email') { state = 'need-email'; changed(); } })
          .catch((e) => { state = 'error'; fail(e); });
      }
    },
    get state() { return state; },
    get user() { return user; },
    get email() { return email(); },
    get uid() { return user ? user.uid : null; },
    get teams() { return user ? teams() : []; },
    get teamsLoaded() { return teamsLoaded; },
    get lastError() { return lastError; },
    clearError() { lastError = ''; },
    watchGame,

    // Make a shared team. players and games (with their events) can be copied from a device team.
    async createTeam(name, players = [], fromGames = []) {
      await load();
      const id = fb.doc(fb.collection(fb.db, 'hoopTeams')).id;
      await fb.setDoc(teamRef(id), {
        name, owner: user.uid, ownerEmail: email(), coaches: [email()], roles: { [email()]: 'admin' },
        players, created: Date.now(),
      });
      // Batches hold at most 500 writes.
      let batch = fb.writeBatch(fb.db), n = 0;
      const add = async (ref, data) => {
        batch.set(ref, data);
        if (++n >= 450) { await batch.commit(); batch = fb.writeBatch(fb.db); n = 0; }
      };
      for (const g of fromGames) {
        const b = boxScore(g);
        const { events, teamId, ...doc } = g;
        await add(gameRef(id, g.id), { ...doc, score: { us: b.us, opp: b.opp }, createdBy: email() });
        for (const ev of events || []) await add(fb.doc(eventsCol(id, g.id), ev.id), { ...ev, by: email() });
      }
      if (n) await batch.commit();
      return id;
    },

    async signInWithGoogle() {
      await load();
      await fb.signInWithPopup(fb.auth, new fb.GoogleAuthProvider());
    },
    async sendEmailLink(addr) {
      await load();
      const url = location.origin + location.pathname + (EMU ? '?emu' : '');
      await fb.sendSignInLinkToEmail(fb.auth, addr, { url, handleCodeInApp: true });
      localStorage.setItem(EMAIL_FOR_LINK, addr);
    },
    // Called when you arrive from the emailed link. Needs the address again if the link
    // was requested on another device.
    async finishEmailLink(typed) {
      await load();
      if (!fb.isSignInWithEmailLink(fb.auth, location.href)) return 'no-link';
      const addr = typed || localStorage.getItem(EMAIL_FOR_LINK);
      if (!addr) return 'need-email';
      await fb.signInWithEmailLink(fb.auth, addr, location.href);
      localStorage.removeItem(EMAIL_FOR_LINK);
      state = 'on';
      history.replaceState(null, '', location.pathname + (EMU ? '?emu' : ''));
      return 'ok';
    },
    async signOut() { if (fb) await fb.signOut(fb.auth); },
  };
})();
