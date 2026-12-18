// Cloud: shared teams for several coaches (Firebase).
//
// Without signing in, Hoop Tally keeps everything on this device (see app.js).
// Signed in, a team lives in Firestore instead, and every coach listed on the team can
// log stats and see every game. Each stat tap is its own small document, so two coaches
// logging the same game never overwrite each other, and both screens update live.
//
// Data layout (Firestore is a tree of collections and documents, a bit like nested dicts):
//   hoopTeams/{teamId}                       name, owner (uid), coaches [emails], players [...]
//   hoopTeams/{teamId}/games/{gameId}        opponent, date, created, players, floor, score {us, opp}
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
  const TEAM_KEY = 'hoop-tally-team';
  const EMAIL_FOR_LINK = 'hoop-tally-email-for-link';
  // ?emu in the address uses Firebase's local emulators instead of the real project (for testing).
  const EMU = /[?&]emu\b/.test(location.search);

  // state: 'off' | 'loading' | 'on' | 'need-email' | 'error'
  let state = 'off', user = null, fb = null, onChange = () => {};
  let teams = [];            // teams this coach is on: [{id, name, owner, coaches, players}]
  let teamsLoaded = false;
  let teamId = localStorage.getItem(TEAM_KEY) || null;
  let mirror = null;         // {team, games} for the current team, shaped like the local data
  let openGameId = null;
  let unsub = { teams: null, team: null, games: null, events: null };
  let lastError = '';

  const changed = () => onChange();
  function stop(key) { if (unsub[key]) { unsub[key](); unsub[key] = null; } }
  function fail(e) {
    console.warn('Cloud:', e.code || e);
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

  const teamRef = (id = teamId) => fb.doc(fb.db, 'hoopTeams', id);
  const gamesCol = () => fb.collection(fb.db, 'hoopTeams', teamId, 'games');
  const gameRef = (gid) => fb.doc(fb.db, 'hoopTeams', teamId, 'games', gid);
  const eventsCol = (gid) => fb.collection(fb.db, 'hoopTeams', teamId, 'games', gid, 'events');

  function onUser(u) {
    user = u;
    stop('teams'); stopTeam();
    teamsLoaded = false;
    if (!u) { localStorage.removeItem(WAS_SIGNED_IN); teams = []; state = 'off'; changed(); return; }
    localStorage.setItem(WAS_SIGNED_IN, '1');
    state = 'on'; lastError = '';
    // Every team whose coach list has my email, kept live.
    const q = fb.query(fb.collection(fb.db, 'hoopTeams'), fb.where('coaches', 'array-contains', email()));
    unsub.teams = fb.onSnapshot(q, (snap) => {
      teamsLoaded = true;
      teams = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => a.name.localeCompare(b.name));
      if (teamId && !teams.some((t) => t.id === teamId)) { if (!snap.metadata.fromCache) selectTeam(null); }
      else if (teamId && !mirror) startTeam();
      changed();
    }, fail);
  }

  function stopTeam() { stop('team'); stop('games'); stop('events'); mirror = null; openGameId = null; }

  function startTeam() {
    stopTeam();
    if (!teamId || !user) return;
    mirror = { team: null, games: [] };
    unsub.team = fb.onSnapshot(teamRef(), (d) => {
      if (!d.exists()) return;
      mirror.team = { id: d.id, ...d.data() };
      changed();
    }, fail);
    unsub.games = fb.onSnapshot(fb.query(gamesCol(), fb.orderBy('created')), (snap) => {
      const old = Object.fromEntries(mirror.games.map((g) => [g.id, g]));
      mirror.games = snap.docs.map((d) => {
        const g = { id: d.id, ...d.data() };
        if (old[g.id] && old[g.id].events) g.events = old[g.id].events; // keep loaded events
        return g;
      });
      changed();
    }, fail);
    if (openGameId) watchGame(openGameId);
  }

  function selectTeam(id) {
    teamId = id;
    if (id) localStorage.setItem(TEAM_KEY, id); else localStorage.removeItem(TEAM_KEY);
    if (id) startTeam(); else stopTeam();
    changed();
  }

  // Listen to one game's events (only the open game, to keep reads low).
  function watchGame(gid) {
    stop('events');
    openGameId = gid;
    if (!gid || !mirror) return;
    unsub.events = fb.onSnapshot(fb.query(eventsCol(gid), fb.orderBy('t')), (snap) => {
      const g = mirror.games.find((x) => x.id === gid);
      const events = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (g) g.events = events;
      changed();
    }, fail);
  }

  // How much an event moves the score: {us, opp}
  function scoreDelta(ev) {
    const p = eventPoints(ev);
    return { us: p > 0 ? p : 0, opp: p < 0 ? -p : 0 };
  }
  function bumpScore(gid, d, sign) {
    if (!d.us && !d.opp) return;
    fb.updateDoc(gameRef(gid), {
      'score.us': fb.increment(sign * d.us),
      'score.opp': fb.increment(sign * d.opp),
    }).catch(fail);
  }
  // Writes are not awaited: Firestore applies them locally at once and syncs in the background.
  const bg = (p) => p.catch(fail);

  // The same operations app.js does on local data, done in Firestore instead.
  const store = {
    setTeamName(name) { bg(fb.updateDoc(teamRef(), { name })); },
    setPlayers(players) { bg(fb.updateDoc(teamRef(), { players })); },
    setCoaches(coaches) { bg(fb.updateDoc(teamRef(), { coaches })); },
    newGame(g) {
      const { events, ...doc } = g;
      bg(fb.setDoc(gameRef(g.id), { ...doc, score: { us: 0, opp: 0 }, createdBy: email() }));
    },
    async deleteGame(gid) {
      const snap = await fb.getDocs(eventsCol(gid));
      const docs = snap.docs.map((d) => d.ref);
      for (let i = 0; i < docs.length; i += 450) {
        const b = fb.writeBatch(fb.db);
        docs.slice(i, i + 450).forEach((r) => b.delete(r));
        await b.commit();
      }
      await fb.deleteDoc(gameRef(gid));
    },
    addEvent(g, ev) {
      bg(fb.setDoc(fb.doc(eventsCol(g.id), ev.id), { ...ev, by: email() }));
      bumpScore(g.id, scoreDelta(ev), 1);
    },
    removeEvent(g, ev) {
      bg(fb.deleteDoc(fb.doc(eventsCol(g.id), ev.id)));
      bumpScore(g.id, scoreDelta(ev), -1);
    },
    setFloor(g, floor) { bg(fb.updateDoc(gameRef(g.id), { floor })); },
  };

  return {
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
    get teams() { return teams; },
    get teamsLoaded() { return teamsLoaded; },
    get teamId() { return teamId; },
    get lastError() { return lastError; },
    clearError() { lastError = ''; },
    // The current team's data once it has arrived, else null (app.js then uses local data).
    get data() { return user && teamId && mirror && mirror.team ? mirror : null; },
    get waiting() { return !!(user && teamId && !(mirror && mirror.team)); },
    isOwner() { return !!(mirror && mirror.team && user && mirror.team.owner === user.uid); },
    myUid() { return user ? user.uid : null; },
    selectTeam,
    watchGame(gid) { if (fb && user) watchGame(gid); },

    async createTeam(name, players, localGames) {
      await load();
      const id = fb.doc(fb.collection(fb.db, 'hoopTeams')).id;
      await fb.setDoc(fb.doc(fb.db, 'hoopTeams', id), {
        name, owner: user.uid, coaches: [email()], players, created: Date.now(),
      });
      // Copy this device's games up too, if asked. Batches hold at most 500 writes.
      let batch = fb.writeBatch(fb.db), n = 0;
      const add = async (ref, data) => {
        batch.set(ref, data);
        if (++n >= 450) { await batch.commit(); batch = fb.writeBatch(fb.db); n = 0; }
      };
      for (const g of localGames || []) {
        const b = boxScore(g);
        const { events, ...doc } = g;
        await add(fb.doc(fb.db, 'hoopTeams', id, 'games', g.id), { ...doc, score: { us: b.us, opp: b.opp }, createdBy: email() });
        for (const ev of events) {
          await add(fb.doc(fb.db, 'hoopTeams', id, 'games', g.id, 'events', ev.id), { ...ev, by: email() });
        }
      }
      if (n) await batch.commit();
      selectTeam(id);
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
    async signOut() { selectTeam(null); if (fb) await fb.signOut(fb.auth); },
  };
})();
