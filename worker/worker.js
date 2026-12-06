import { buildCatalog, validateDeck, cardFromGoober, heroPowerOf, borrowAllowance, uniquesFor } from "../public/goober-cards/cards.js";
import { createGame, applyAction, viewFor, eventsFor } from "../public/goober-cards/engine.js";
import * as econ from "../public/goober-cards/economy.js";
import { showcaseFor } from "../public/goober-cards/trophies.js";
import { routeLab, isLabPath, readCookie, adminCookie, clearAdminCookie, ADMIN_COOKIE, LabRoom } from "../lab/server.js";

export { LabRoom };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (isLabPath(url.pathname)) return await routeLab(request, env, { userFromToken, isAdminUser, jsonResponse });
      if (request.method === "OPTIONS") return corsResponse(null, 204);
      if (url.pathname === "/api/goobers" && request.method === "GET") return await listGoobers(env);
      if (url.pathname === "/api/goobers" && request.method === "POST") return await uploadGoober(request, env);
      if (url.pathname.startsWith("/api/auth/") || url.pathname === "/api/profile" || url.pathname.startsWith("/api/econ/")) return await routeAccounts(request, env, url);
      if (url.pathname === "/api/friends" || url.pathname.startsWith("/api/friends/")) return await routeFriends(request, env, url);
      if (url.pathname === "/api/trades" || url.pathname.startsWith("/api/trades/")) return await routeTrades(request, env, url);
      if (url.pathname === "/api/card-battle/create" && request.method === "POST") return await createCardBattleRoom();
      if ((url.pathname === "/api/card-battle/matchmaking" || url.pathname === "/api/card-battle/live") && request.method === "GET") return await routeMatchmaking(request, env);
      if (url.pathname.startsWith("/api/card-battle/") && request.method === "GET") return await routeCardBattleRoom(request, env);
      if (url.pathname === "/api/goobers/pending" && request.method === "GET") return await listPendingGoobers(request, env);
      if (/^\/api\/goobers\/[^/]+\/approve$/.test(url.pathname) && request.method === "POST") return await approveGoober(request, env);
      if (/^\/api\/goobers\/[^/]+\/fame$/.test(url.pathname) && (request.method === "POST" || request.method === "DELETE")) return await setGooberFame(request, env, url);
      if (url.pathname.startsWith("/api/goobers/") && request.method === "DELETE") return await deleteGoober(request, env);
      if (url.pathname.startsWith("/api/goober-image/") && request.method === "GET") return await getGooberImage(request, env);
      return jsonResponse({ error: "Not found" }, 404);
    } catch (error) {
      console.error(error);
      return jsonResponse({ error: error.message || "Server error" }, 500);
    }
  }
};

const TURN_SECONDS = 90;
const MAX_TIMEOUTS = 3;
const EMOTES = new Set(["woof", "wow", "oops", "thanks", "gg", "hello"]);
const MAX_WATCHERS = 50;
const LIVE_TTL_MS = 30 * 60 * 1000;

// One online Goober Cards match. The room is authoritative: clients send actions,
// the shared engine validates and applies them, and each seat gets its own view.
export class CardBattleRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sessions = new Map();
    this.room = null;
  }

  emptyRoom(code) {
    return { code, phase: "lobby", seats: [null, null], game: null, deadline: 0, timeouts: [0, 0], rematch: [false, false], created: Date.now() };
  }

  async loadRoom(code) {
    if (this.room) return;
    this.room = (await this.state.storage.get("room2")) || this.emptyRoom(code);
  }

  async saveRoom() { await this.state.storage.put("room2", this.room); }

  async getCatalog() { return loadCatalog(this.env); }

  async fetch(request) {
    const url = new URL(request.url);
    const code = getRoomCodeFromPath(url.pathname);
    if (!code) return jsonResponse({ error: "Room code is required." }, 400, NO_STORE_HEADERS);
    await this.loadRoom(code);
    // Internal call from the matchmaker (the public route never forwards POSTs to rooms):
    // matchmade rooms show up in the live list, and some are ranked.
    if (request.method === "POST" && url.pathname.endsWith("/setup")) {
      const body = await request.json().catch(() => ({}));
      if (this.room.phase === "lobby" && !this.room.game && !this.room.seats.some(Boolean)) {
        this.room.public = true;
        if (body.ranks && typeof body.ranks === "object") this.room.ranked = { ranks: body.ranks, users: Object.keys(body.ranks), gameId: null };
        await this.saveRoom();
      }
      return jsonResponse({ ok: true }, 200, NO_STORE_HEADERS);
    }
    if (request.headers.get("upgrade") !== "websocket") {
      return jsonResponse({ code, phase: this.room.phase, players: this.room.seats.map(s => (s ? { name: s.name, connected: s.connected } : null)) }, 200, NO_STORE_HEADERS);
    }

    const token = cleanText(url.searchParams.get("token"), 64);
    const name = cleanText(url.searchParams.get("name"), 24) || "Goober Fan";
    const hero = cleanText(url.searchParams.get("hero"), 80);
    // Logged-in players get rewards paid by the room, and their decks are checked against their collection.
    const account = await userFromToken(this.env, url.searchParams.get("auth"));
    // Watchers (?watch=1, or anyone once both seats are taken) get seat -1 and a view with both hands hidden.
    const watching = url.searchParams.get("watch") === "1";
    let seat = watching ? -1 : this.room.seats.findIndex(s => s && token && s.token === token);
    if (seat < 0 && token && !watching) seat = this.room.seats.findIndex(s => !s);
    if (seat < 0 && this.watcherCount() >= MAX_WATCHERS) return jsonResponse({ error: "Too many people are watching this match." }, 429, NO_STORE_HEADERS);
    if (seat >= 0) {
      const prev = this.room.seats[seat];
      const displayName = account ? account.username : name;
      // Logged-in players show off trophies worked out from their saved profile (guests have none to prove).
      let trophies = null;
      if (account) {
        try { trophies = showcaseFor(await loadProfile(this.env, account.id), await this.getCatalog()); }
        catch (error) { console.error(error); }
      }
      const catalog = await this.getCatalog();
      const safeHero = catalog[hero]?.unique && !uniquesFor(account?.username).includes(hero) ? "" : hero;
      this.room.seats[seat] = { ...(prev || { deck: null }), token, name: displayName, hero: safeHero, connected: true, userId: account?.id || prev?.userId || null, trophies };
      if (this.room.game) this.room.game.players[seat].name = displayName;
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    this.sessions.set(server, { seat });
    server.addEventListener("message", event => {
      this.handleMessage(server, event.data).catch(error => {
        console.error(error);
        this.send(server, { type: "error", message: error.message || "Room error." });
      });
    });
    const onClose = async () => {
      const session = this.sessions.get(server);
      this.sessions.delete(server);
      if (session && session.seat >= 0 && this.room.seats[session.seat]) {
        const stillHere = [...this.sessions.values()].some(s => s.seat === session.seat);
        if (!stillHere) this.room.seats[session.seat].connected = false;
        await this.saveRoom();
        this.broadcast();
      } else if (session) {
        this.broadcast();
      }
    };
    server.addEventListener("close", onClose);
    server.addEventListener("error", onClose);

    await this.saveRoom();
    this.send(server, { type: "catalog", cards: await this.getCatalog() });
    this.broadcast();
    this.retryRewards();
    return new Response(null, { status: 101, webSocket: client });
  }

  async handleMessage(socket, data) {
    let message;
    try { message = JSON.parse(data); } catch { throw new Error("Invalid room message."); }
    const session = this.sessions.get(socket);
    if (!session) throw new Error("Session not found.");
    const seat = session.seat;
    const isPlayer = seat === 0 || seat === 1;

    if (message.type === "ping") { this.retryRewards(); return this.send(socket, { type: "pong" }); }

    if (message.type === "emote") {
      if (!isPlayer || !EMOTES.has(message.key)) return;
      const now = Date.now();
      if (session.lastEmote && now - session.lastEmote < 1500) return;
      session.lastEmote = now;
      for (const s of this.sessions.keys()) this.send(s, { type: "emote", seat, key: message.key });
      return;
    }

    if (!isPlayer) throw new Error("You're watching this match.");

    if (message.type === "deck") {
      if (this.room.phase !== "lobby") throw new Error("The match already started.");
      const catalog = await this.getCatalog();
      const entries = Array.isArray(message.deck) ? message.deck.slice(0, 40).map(e => ({ id: cleanText(e?.id, 80), shiny: Boolean(e?.shiny) })) : [];
      const check = validateDeck(catalog, entries.map(e => e.id));
      if (!check.ok) throw new Error(check.error);
      await this.checkOwnership(seat, entries);
      this.room.seats[seat].deck = entries;
      this.room.seats[seat].power = heroPowerOf(message.power).id;
      this.maybeStart();
    } else if (message.type === "action") {
      if (this.room.phase !== "playing" || !this.room.game) throw new Error("The match hasn't started.");
      const catalog = await this.getCatalog();
      const turnBefore = this.room.game.turn;
      const result = applyAction(this.room.game, catalog, seat, sanitizeAction(message.action));
      if (!result.ok) throw new Error(result.error);
      this.room.timeouts[seat] = 0;
      this.afterAction(result.events, turnBefore);
      await this.saveRoom();
      return;
    } else if (message.type === "rematch") {
      if (this.room.phase !== "over") return;
      this.room.rematch[seat] = true;
      if (Array.isArray(message.deck)) {
        const catalog = await this.getCatalog();
        const entries = message.deck.slice(0, 40).map(e => ({ id: cleanText(e?.id, 80), shiny: Boolean(e?.shiny) }));
        if (validateDeck(catalog, entries.map(e => e.id)).ok && await this.checkOwnership(seat, entries).then(() => true, () => false)) {
          this.room.seats[seat].deck = entries;
          this.room.seats[seat].power = heroPowerOf(message.power).id;
        }
      }
      if (this.room.rematch[0] && this.room.rematch[1]) { this.room.phase = "lobby"; this.room.game = null; this.maybeStart(); }
    }
    await this.saveRoom();
    this.broadcast();
  }

  watcherCount() { return [...this.sessions.values()].filter(s => s.seat < 0).length; }

  // Tell the matchmaker's live list about matchmade games (fire and forget).
  reportLive(status) {
    if (!this.room.public || !this.env.MATCHMAKER) return;
    const players = this.room.seats.map(s => {
      const rp = s?.userId && this.room.ranked ? this.room.ranked.ranks[s.userId] : undefined;
      return { name: s?.name || "?", ...(rp !== undefined && rp !== null ? { tier: econ.tierFor(rp).id } : {}) };
    });
    const body = JSON.stringify({ code: this.room.code, status, players, ranked: Boolean(this.room.ranked && this.room.ranked.gameId === this.room.gameId) });
    const stub = this.env.MATCHMAKER.get(this.env.MATCHMAKER.idFromName("global"));
    stub.fetch(new Request("https://matchmaker.internal/api/card-battle/matchmaking/live", { method: "POST", body })).catch(error => console.error("Live list update failed", error));
  }

  maybeStart() {
    const [a, b] = this.room.seats;
    if (!a?.deck || !b?.deck || this.room.phase === "playing") return;
    const seed = crypto.getRandomValues(new Uint32Array(1))[0];
    this.room.game = createGame({ decks: [a.deck, b.deck], names: [a.name, b.name], seed, powers: [a.power, b.power] });
    this.room.phase = "playing";
    this.room.rematch = [false, false];
    this.room.timeouts = [0, 0];
    this.room.lastEvents = [];
    this.room.gameId = crypto.randomUUID();
    this.room.paid = [false, false];
    // Only the first game between the two matched accounts is ranked; rematches aren't.
    const ranked = this.room.ranked;
    if (ranked && !ranked.gameId && [a.userId, b.userId].every(id => ranked.users.includes(id)) && a.userId !== b.userId) ranked.gameId = this.room.gameId;
    this.reportLive("playing");
    this.setTurnDeadline();
  }

  // Logged-in players can only bring cards they own (shiny flags too). Players who own
  // fewer cards than a deck needs may borrow Commons to fill the gap (see borrowAllowance).
  async checkOwnership(seat, entries) {
    const userId = this.room.seats[seat]?.userId;
    const catalog = await this.getCatalog();
    if (!userId && entries.some(e => catalog[e.id]?.unique)) throw new Error("Unique cards can only be played by their owner.");
    if (!userId) return;
    const row = await this.env.DB.prepare(`SELECT data FROM profiles WHERE user_id = ?`).bind(userId).first();
    const profile = econ.normalizeProfile(row ? JSON.parse(row.data) : null);
    const owned = Object.fromEntries(Object.keys(profile.cards).map(id => [id, econ.ownedCount(profile, id)]));
    let borrow = borrowAllowance(catalog, owned);
    const need = {}, shiny = {};
    for (const e of entries) { need[e.id] = (need[e.id] || 0) + 1; if (e.shiny) shiny[e.id] = (shiny[e.id] || 0) + 1; }
    for (const [id, n] of Object.entries(need)) {
      const missing = n - econ.ownedCount(profile, id);
      if (missing > 0 && (catalog[id]?.rarity !== "common" || (borrow -= missing) < 0)) throw new Error("Your deck has cards you don't own. Fix it in My Decks.");
      if ((shiny[id] || 0) > (profile.cards[id]?.s || 0)) throw new Error("Your deck claims shinies you don't own.");
    }
  }

  // Pay match rewards to logged-in players. Each seat is marked paid only after its
  // payout succeeds (so a failure can be retried later), and the game id is recorded
  // in the player's profile so a retry can never pay twice.
  async payRewards() {
    if (this.paying) return this.paying;
    this.paying = (async () => {
      const game = this.room.game;
      if (!game?.over || !this.room.gameId) return;
      this.room.paid = this.room.paid || [false, false];
      const day = econ.utcDay();
      for (const seat of [0, 1]) {
        const userId = this.room.seats[seat]?.userId;
        if (!userId || this.room.paid[seat]) continue;
        const won = game.winner === seat;
        const gameId = this.room.gameId;
        try {
          const isRanked = this.room.ranked?.gameId === gameId;
          const out = await applyEconomy(this.env, userId, this.room.seats[seat].name, p => {
            if (p.paidGames.includes(gameId)) return { ok: true, coins: 0, already: true };
            p.paidGames = [...p.paidGames, gameId].slice(-30);
            const result = econ.recordResult(p, { won, reward: won ? econ.ONLINE_REWARD.win : econ.ONLINE_REWARD.loss, day, online: true });
            if (isRanked) result.rank = econ.recordRanked(p, { won, draw: game.winner === "draw" });
            return result;
          });
          if (!out.ok) continue;
          this.room.paid[seat] = true;
          await this.saveRoom();
          if (!out.result.already) {
            for (const [socket, session] of this.sessions.entries()) {
              if (session.seat === seat) this.send(socket, { type: "reward", coins: out.result.coins, firstWin: out.result.firstWin, rank: out.result.rank || null });
            }
          }
        } catch (error) {
          console.error("Reward payout failed; will retry", error);
        }
      }
    })().finally(() => { this.paying = null; });
    return this.paying;
  }

  retryRewards() {
    if (this.room.phase === "over" && this.room.paid && this.room.paid.includes(false)) this.payRewards().catch(() => {});
  }

  afterAction(events, turnBefore) {
    const game = this.room.game;
    if (game.over) { this.room.phase = "over"; this.room.deadline = 0; this.state.storage.deleteAlarm(); this.payRewards().catch(error => console.error("Reward payout failed", error)); this.reportLive("over"); }
    else if (game.turn !== turnBefore) this.setTurnDeadline();
    this.broadcast(events);
  }

  setTurnDeadline() {
    this.room.deadline = Date.now() + TURN_SECONDS * 1000;
    this.state.storage.setAlarm(this.room.deadline);
  }

  async alarm() {
    await this.loadRoom("");
    const game = this.room.game;
    if (this.room.phase !== "playing" || !game || game.over) return;
    if (Date.now() < this.room.deadline - 1000) { this.state.storage.setAlarm(this.room.deadline); return; }
    const catalog = await this.getCatalog();
    const seat = game.active;
    this.room.timeouts[seat] += 1;
    const turnBefore = game.turn;
    const action = this.room.timeouts[seat] >= MAX_TIMEOUTS ? { type: "concede" } : { type: "end" };
    const result = applyAction(game, catalog, seat, action);
    if (result.ok) this.afterAction([{ t: "timeout", player: seat }, ...result.events], turnBefore);
    await this.saveRoom();
  }

  roomView() {
    return {
      code: this.room.code,
      phase: this.room.phase,
      deadline: this.room.deadline,
      rematch: this.room.rematch,
      ranked: Boolean(this.room.ranked) && (!this.room.game || this.room.ranked.gameId === this.room.gameId),
      watchers: this.watcherCount(),
      seats: this.room.seats.map(s => {
        if (!s) return null;
        const rp = s.userId && this.room.ranked ? this.room.ranked.ranks[s.userId] : undefined;
        return { name: s.name, hero: s.hero || "", connected: s.connected, ready: Boolean(s.deck), ...(rp !== undefined && rp !== null ? { tier: econ.tierFor(rp).id } : {}), ...(s.trophies ? { trophies: s.trophies } : {}) };
      })
    };
  }

  broadcast(events = []) {
    const room = this.roomView();
    for (const [socket, session] of this.sessions.entries()) {
      const seat = session.seat;
      const viewer = seat === 0 || seat === 1 ? seat : -1;
      this.send(socket, {
        type: "state",
        seat,
        room,
        game: this.room.game ? viewFor(this.room.game, viewer) : null,
        events: eventsFor(events, viewer)
      });
    }
  }

  send(socket, payload) {
    try { socket.send(JSON.stringify(payload)); } catch (error) { console.error("WebSocket send failed", error); }
  }
}

// Quick match: one global queue. Players wait on a WebSocket; the matchmaker pairs
// them and both join the same fresh room like a friend's room. Logged-in players are
// paired by Rank Points, with the allowed gap widening the longer they wait. When both
// players are logged in the room is told the match is ranked before anyone joins.
const RANK_WINDOW = { base: 100, perSecond: 12 };

export class Matchmaker {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.waiting = [];
    this.timer = null;
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/api/card-battle/matchmaking/live" && request.method === "POST") return this.updateLive(request);
    if (path === "/api/card-battle/live") {
      const games = Object.values(await this.liveGames()).sort((a, b) => b.started - a.started).slice(0, 20);
      return jsonResponse({ searching: this.waiting.length, games }, 200, NO_STORE_HEADERS);
    }
    if (request.headers.get("upgrade") !== "websocket") {
      return jsonResponse({ searching: this.waiting.length }, 200, NO_STORE_HEADERS);
    }
    const url = new URL(request.url);
    const token = cleanText(url.searchParams.get("token"), 64) || crypto.randomUUID();
    const account = await userFromToken(this.env, url.searchParams.get("auth"));
    const rp = account ? await rankPointsFor(this.env, account.id) : null;
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    // Same player searching from a second tab: drop the old ticket so they can't match themselves.
    for (const old of this.waiting.filter(w => w.token === token || (account && w.userId === account.id))) this.drop(old.socket, "Searching in another tab.");
    const entry = { socket: server, token, userId: account?.id || null, rp, joined: Date.now() };
    this.waiting.push(entry);

    const leave = () => { this.waiting = this.waiting.filter(w => w !== entry); this.announce(); this.schedule(); };
    server.addEventListener("close", leave);
    server.addEventListener("error", leave);
    server.addEventListener("message", () => this.send(server, { type: "pong" }));

    await this.pairUp();
    this.announce();
    this.schedule();
    return new Response(null, { status: 101, webSocket: client });
  }

  // Re-check every few seconds while two or more are waiting, since rank windows widen over time.
  schedule() {
    if (this.waiting.length >= 2 && !this.timer) this.timer = setInterval(() => this.pairUp().then(() => this.announce()).catch(console.error), 3000);
    if (this.waiting.length < 2 && this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  compatible(a, b, now) {
    if (a.rp === null || b.rp === null) return true;
    const window = w => RANK_WINDOW.base + RANK_WINDOW.perSecond * ((now - w.joined) / 1000);
    return Math.abs(a.rp - b.rp) <= Math.max(window(a), window(b));
  }

  async pairUp() {
    if (this.pairing) return;
    this.pairing = true;
    try {
      const now = Date.now();
      // Longest waiter first; pair them with the closest-ranked compatible player.
      for (let i = 0; i < this.waiting.length; i++) {
        const a = this.waiting[i];
        let best = null;
        for (const b of this.waiting.slice(i + 1)) {
          if (!this.compatible(a, b, now)) continue;
          const gap = a.rp === null || b.rp === null ? 0 : Math.abs(a.rp - b.rp);
          if (!best || gap < best.gap) best = { b, gap };
        }
        if (!best) continue;
        const b = best.b;
        this.waiting = this.waiting.filter(w => w !== a && w !== b);
        i -= 1;
        const roomCode = createRoomCode();
        const ranked = Boolean(a.userId && b.userId && a.userId !== b.userId);
        await this.setupRoom(roomCode, ranked ? { [a.userId]: a.rp, [b.userId]: b.rp } : null);
        for (const w of [a, b]) {
          this.send(w.socket, { type: "matched", roomCode, ranked });
          try { w.socket.close(1000, "Matched"); } catch { /* already closed */ }
        }
      }
    } finally {
      this.pairing = false;
      this.schedule();
    }
  }

  // Internal call only: the public worker route never forwards POSTs to rooms.
  async setupRoom(roomCode, ranks) {
    const stub = this.env.CARD_BATTLE_ROOMS.get(this.env.CARD_BATTLE_ROOMS.idFromName(roomCode));
    await stub.fetch(new Request(`https://rooms.internal/api/card-battle/${roomCode}/setup`, { method: "POST", body: JSON.stringify({ ranks }) }));
  }

  // Live matchmade games, kept in storage so the list survives the matchmaker going idle.
  async liveGames() {
    const live = (await this.state.storage.get("live")) || {};
    const now = Date.now();
    for (const [code, game] of Object.entries(live)) if (now - game.updated > LIVE_TTL_MS) delete live[code];
    return live;
  }

  async updateLive(request) {
    const body = await request.json().catch(() => ({}));
    const code = getRoomCodeFromPath(`/api/card-battle/${cleanText(body.code, 12)}`);
    if (!code) return jsonResponse({ ok: false }, 400, NO_STORE_HEADERS);
    const live = await this.liveGames();
    if (body.status === "playing") {
      const players = Array.isArray(body.players) ? body.players.slice(0, 2).map(p => ({ name: cleanText(p?.name, 24) || "?", ...(p?.tier ? { tier: cleanText(p.tier, 20) } : {}) })) : [];
      live[code] = { code, players, ranked: Boolean(body.ranked), started: live[code]?.started || Date.now(), updated: Date.now() };
    } else {
      delete live[code];
    }
    await this.state.storage.put("live", live);
    return jsonResponse({ ok: true }, 200, NO_STORE_HEADERS);
  }

  announce() {
    for (const w of this.waiting) this.send(w.socket, { type: "queue", searching: this.waiting.length });
  }

  drop(socket, reason) {
    this.waiting = this.waiting.filter(w => w.socket !== socket);
    this.send(socket, { type: "error", message: reason });
    try { socket.close(1000, reason); } catch { /* already closed */ }
  }

  send(socket, payload) {
    try { socket.send(JSON.stringify(payload)); } catch { /* socket gone */ }
  }
}

// --- Friends: who's online ----------------------------------------------------
// One global object that every logged-in player's open game connects to. Uses
// hibernating WebSockets, so idle players cost nothing: a connected socket that has
// pinged recently means "online", and its attachment says what they're doing.
const PRESENCE_STATUSES = ["online", "solo", "searching", "watching", "playing"];
const PRESENCE_FRESH_MS = 75 * 1000;

export class Presence {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    // Keepalive pings are answered without waking the object.
    try { state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}')); } catch { /* older runtime */ }
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/connect") {
      const userId = cleanText(url.searchParams.get("user"), 64);
      if (!userId) return jsonResponse({ error: "No user." }, 400, NO_STORE_HEADERS);
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.state.acceptWebSocket(server, [`u:${userId}`]);
      server.serializeAttachment({ userId, status: "online", roomCode: "", at: Date.now() });
      return new Response(null, { status: 101, webSocket: client });
    }
    const body = await request.json().catch(() => ({}));
    if (url.pathname === "/status") {
      const out = {};
      for (const id of (Array.isArray(body.ids) ? body.ids : []).slice(0, 200)) out[id] = this.statusOf(String(id));
      return jsonResponse(out, 200, NO_STORE_HEADERS);
    }
    if (url.pathname === "/online") {
      const out = {};
      for (const ws of this.state.getWebSockets()) {
        const id = ws.deserializeAttachment()?.userId;
        if (id && !out[id]) { const st = this.statusOf(id); if (st.online) out[id] = st; }
      }
      return jsonResponse(out, 200, NO_STORE_HEADERS);
    }
    if (url.pathname === "/notify") {
      let delivered = 0;
      for (const ws of this.liveSockets(String(body.to || ""))) {
        try { ws.send(JSON.stringify(body.message || {})); delivered++; } catch { /* socket gone */ }
      }
      return jsonResponse({ delivered }, 200, NO_STORE_HEADERS);
    }
    return jsonResponse({ error: "Not found" }, 404, NO_STORE_HEADERS);
  }

  liveSockets(userId) {
    const now = Date.now();
    return this.state.getWebSockets(`u:${userId}`).filter(ws => {
      const seen = Math.max(ws.deserializeAttachment()?.at || 0, this.state.getWebSocketAutoResponseTimestamp?.(ws)?.getTime?.() || 0);
      return now - seen < PRESENCE_FRESH_MS;
    });
  }

  // Busiest status across the player's open tabs/devices.
  statusOf(userId) {
    let best = null;
    for (const ws of this.liveSockets(userId)) {
      const a = ws.deserializeAttachment() || {};
      if (!best || PRESENCE_STATUSES.indexOf(a.status) > PRESENCE_STATUSES.indexOf(best.status)) best = a;
    }
    return best ? { online: true, status: best.status, roomCode: best.roomCode || "" } : { online: false, status: "offline", roomCode: "" };
  }

  webSocketMessage(ws, message) {
    let msg;
    try { msg = JSON.parse(message); } catch { return; }
    const a = ws.deserializeAttachment() || {};
    a.at = Date.now();
    if (msg.type === "status") {
      a.status = PRESENCE_STATUSES.includes(msg.status) ? msg.status : "online";
      a.roomCode = getRoomCodeFromPath(`/api/card-battle/${cleanText(msg.roomCode, 12)}`) || "";
    }
    ws.serializeAttachment(a);
  }

  webSocketClose(ws) { try { ws.close(); } catch { /* already closed */ } }
  webSocketError() { /* the runtime drops it */ }
}

function presenceStub(env) { return env.PRESENCE.get(env.PRESENCE.idFromName("global")); }

async function presenceCall(env, path, body) {
  if (!env.PRESENCE) return null;
  try {
    const res = await presenceStub(env).fetch(new Request(`https://presence.internal${path}`, { method: "POST", body: JSON.stringify(body) }));
    return await res.json();
  } catch (error) {
    console.error("Presence call failed", error);
    return null;
  }
}

// --- Friends: lists, requests, invites ---------------------------------------
// Friend lists live in each player's profile (server-only fields), so a request or
// an accept updates both players' profiles.
async function routeFriends(request, env, url) {
  const action = url.pathname.replace(/^\/api\/friends\/?/, "");
  if (action === "presence") {
    // WebSockets can't send headers, so the login token comes in the query string.
    const user = await userFromToken(env, url.searchParams.get("auth"));
    if (!user) return unauthorized();
    if (request.headers.get("upgrade") !== "websocket") return jsonResponse({ error: "WebSocket expected." }, 426, NO_STORE_HEADERS);
    if (!env.PRESENCE) return jsonResponse({ error: "Friends aren't set up yet." }, 500, NO_STORE_HEADERS);
    return presenceStub(env).fetch(new Request(`https://presence.internal/connect?user=${encodeURIComponent(user.id)}`, { headers: request.headers }));
  }
  const user = await requireUser(request, env);
  if (!user) return unauthorized();
  const me = { id: String(user.id), name: user.username };
  if (action === "" && request.method === "GET") return listFriends(env, user);
  if (action === "all" && request.method === "GET") return listAllPlayers(env, user);
  if (request.method !== "POST") return jsonResponse({ error: "Not found" }, 404, NO_STORE_HEADERS);
  const body = await readJson(request);
  const otherId = cleanText(body.id, 64);
  switch (action) {
    case "request": return friendRequest(env, user, me, cleanText(body.username, 20));
    case "accept": return friendAccept(env, user, me, otherId);
    case "decline": return friendDrop(env, user, otherId, "friendIn", "friendOut");
    case "cancel": return friendDrop(env, user, otherId, "friendOut", "friendIn");
    case "remove": return friendDrop(env, user, otherId, "friends", "friends");
    case "invite": return friendInvite(env, user, me, otherId, cleanText(body.roomCode, 12));
    default: return jsonResponse({ error: "Not found" }, 404, NO_STORE_HEADERS);
  }
}

const without = (list, id) => list.filter(f => f.id !== id);
const hasPerson = (list, id) => list.some(f => f.id === id);

async function loadProfile(env, userId) {
  const row = await env.DB.prepare(`SELECT data FROM profiles WHERE user_id = ?`).bind(userId).first();
  return econ.normalizeProfile(row ? JSON.parse(row.data) : null);
}

async function listFriends(env, user) {
  const p = await loadProfile(env, user.id);
  const presence = p.friends.length ? (await presenceCall(env, "/status", { ids: p.friends.map(f => f.id) })) || {} : {};
  const friends = p.friends.map(f => ({ id: f.id, name: f.name, ...(presence[f.id] || { online: false, status: "offline", roomCode: "" }) }));
  const order = s => ["playing", "watching", "searching", "solo", "online"].includes(s.status) ? 0 : 1;
  friends.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
  return jsonResponse({ friends, incoming: p.friendIn, outgoing: p.friendOut, limit: econ.FRIEND_LIMIT }, 200, NO_STORE_HEADERS);
}

// Admins only: every account, who's online right now, and when each was last active.
async function listAllPlayers(env, user) {
  if (!isAdminUser(user)) return jsonResponse({ error: "Admins only." }, 403, NO_STORE_HEADERS);
  const { results } = await env.DB.prepare(`
    SELECT u.id, u.username, u.created_at AS joined,
      MAX(COALESCE(p.updated_at, ''), COALESCE((SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id = u.id), '')) AS last_active
    FROM users u LEFT JOIN profiles p ON p.user_id = u.id
    ORDER BY last_active DESC LIMIT 2000`).all();
  const online = (await presenceCall(env, "/online", {})) || {};
  const players = results.map(r => ({
    id: String(r.id), name: r.username, joined: r.joined, lastActive: r.last_active || r.joined,
    ...(online[String(r.id)] || { online: false, status: "offline", roomCode: "" })
  }));
  players.sort((a, b) => Number(b.online) - Number(a.online) || String(b.lastActive).localeCompare(String(a.lastActive)));
  return jsonResponse({ players, total: players.length, onlineCount: players.filter(p => p.online).length }, 200, NO_STORE_HEADERS);
}

async function friendRequest(env, user, me, username) {
  if (!username) return jsonResponse({ error: "Type their username." }, 400, NO_STORE_HEADERS);
  const target = await env.DB.prepare(`SELECT id, username FROM users WHERE username_key = ?`).bind(username.toLowerCase()).first();
  if (!target) return jsonResponse({ error: `No player called ${username}.` }, 404, NO_STORE_HEADERS);
  const them = { id: String(target.id), name: target.username };
  if (them.id === me.id) return jsonResponse({ error: "That's you!" }, 400, NO_STORE_HEADERS);
  const mine = await loadProfile(env, user.id);
  if (hasPerson(mine.friends, them.id)) return jsonResponse({ error: `You're already friends with ${them.name}.` }, 409, NO_STORE_HEADERS);
  // They already asked you: asking back is the same as accepting.
  if (hasPerson(mine.friendIn, them.id)) return friendAccept(env, user, me, them.id);
  if (hasPerson(mine.friendOut, them.id)) return jsonResponse({ error: `You already asked ${them.name}. Waiting on them.` }, 409, NO_STORE_HEADERS);
  if (mine.friendOut.length >= econ.FRIEND_REQUEST_LIMIT) return jsonResponse({ error: "You have too many requests waiting. Cancel some first." }, 409, NO_STORE_HEADERS);
  if (mine.friends.length >= econ.FRIEND_LIMIT) return jsonResponse({ error: `You can have up to ${econ.FRIEND_LIMIT} friends.` }, 409, NO_STORE_HEADERS);
  const at = Date.now();
  const theirs = await applyEconomy(env, them.id, them.name, p => {
    if (hasPerson(p.friends, me.id)) return { ok: true, already: true };
    if (p.friendIn.length >= econ.FRIEND_REQUEST_LIMIT) return { ok: false, error: `${them.name} has too many friend requests right now.` };
    p.friendIn = [...without(p.friendIn, me.id), { ...me, at }];
    return { ok: true };
  });
  if (!theirs.ok) return jsonResponse({ error: theirs.result?.error || "Couldn't send that." }, 409, NO_STORE_HEADERS);
  if (theirs.result.already) {
    // They still list you as a friend (you removed them earlier): just add them back.
    await applyEconomy(env, user.id, user.username, p => { p.friends = [...without(p.friends, them.id), { ...them, at }]; return { ok: true }; });
    return jsonResponse({ ok: true, friends: true }, 200, NO_STORE_HEADERS);
  }
  await applyEconomy(env, user.id, user.username, p => { p.friendOut = [...without(p.friendOut, them.id), { ...them, at }]; return { ok: true }; });
  await presenceCall(env, "/notify", { to: them.id, message: { type: "friend-request", from: me } });
  return jsonResponse({ ok: true, sent: true, name: them.name }, 200, NO_STORE_HEADERS);
}

async function friendAccept(env, user, me, otherId) {
  const mine = await loadProfile(env, user.id);
  const them = mine.friendIn.find(f => f.id === otherId);
  if (!them) return jsonResponse({ error: "That friend request is gone." }, 404, NO_STORE_HEADERS);
  if (mine.friends.length >= econ.FRIEND_LIMIT) return jsonResponse({ error: `You can have up to ${econ.FRIEND_LIMIT} friends.` }, 409, NO_STORE_HEADERS);
  const at = Date.now();
  await applyEconomy(env, them.id, them.name, p => {
    p.friendOut = without(p.friendOut, me.id);
    p.friendIn = without(p.friendIn, me.id);
    if (!hasPerson(p.friends, me.id) && p.friends.length < econ.FRIEND_LIMIT) p.friends = [...p.friends, { ...me, at }];
    return { ok: true };
  });
  await applyEconomy(env, user.id, user.username, p => {
    p.friendIn = without(p.friendIn, them.id);
    p.friendOut = without(p.friendOut, them.id);
    if (!hasPerson(p.friends, them.id)) p.friends = [...p.friends, { id: them.id, name: them.name, at }];
    return { ok: true };
  });
  await presenceCall(env, "/notify", { to: them.id, message: { type: "friend-accepted", from: me } });
  return jsonResponse({ ok: true, friends: true, name: them.name }, 200, NO_STORE_HEADERS);
}

// Decline / cancel / remove: take them out of my list and me out of theirs.
async function friendDrop(env, user, otherId, myList, theirList) {
  if (!otherId) return jsonResponse({ error: "Who?" }, 400, NO_STORE_HEADERS);
  const mine = await loadProfile(env, user.id);
  const them = mine[myList].find(f => f.id === otherId);
  await applyEconomy(env, user.id, user.username, p => { p[myList] = without(p[myList], otherId); return { ok: true }; });
  if (them) await applyEconomy(env, otherId, them.name, p => { p[theirList] = without(p[theirList], String(user.id)); return { ok: true }; });
  return jsonResponse({ ok: true }, 200, NO_STORE_HEADERS);
}

async function friendInvite(env, user, me, otherId, roomCode) {
  const code = getRoomCodeFromPath(`/api/card-battle/${roomCode}`);
  if (!code) return jsonResponse({ error: "Make a room first." }, 400, NO_STORE_HEADERS);
  const mine = await loadProfile(env, user.id);
  const them = mine.friends.find(f => f.id === otherId);
  if (!them) return jsonResponse({ error: "You can only invite friends." }, 403, NO_STORE_HEADERS);
  const out = await presenceCall(env, "/notify", { to: them.id, message: { type: "invite", from: me, roomCode: code } });
  if (!out?.delivered) return jsonResponse({ error: `${them.name} isn't online right now.`, offline: true }, 409, NO_STORE_HEADERS);
  return jsonResponse({ ok: true, delivered: out.delivered }, 200, NO_STORE_HEADERS);
}

async function rankPointsFor(env, userId) {
  const row = await env.DB.prepare(`SELECT data FROM profiles WHERE user_id = ?`).bind(userId).first();
  return econ.normalizeProfile(row ? JSON.parse(row.data) : null).rank.rp;
}

function sanitizeAction(action) {
  if (!action || typeof action !== "object") return null;
  const out = { type: cleanText(action.type, 12) };
  if (typeof action.uid === "string") out.uid = cleanText(action.uid, 24);
  if (typeof action.target === "string") out.target = cleanText(action.target, 24);
  if (Number.isInteger(action.position)) out.position = action.position;
  if (Array.isArray(action.uids)) out.uids = action.uids.slice(0, 10).filter(u => typeof u === "string").map(u => cleanText(u, 24));
  return out;
}

async function createCardBattleRoom() {
  const roomCode = createRoomCode();
  return jsonResponse({ roomCode, url: `/goober-cards/?room=${roomCode}` }, 201, NO_STORE_HEADERS);
}

async function routeCardBattleRoom(request, env) {
  if (!env.CARD_BATTLE_ROOMS) return jsonResponse({ error: "Card battle rooms are not configured." }, 500, NO_STORE_HEADERS);
  const roomCode = getRoomCodeFromPath(new URL(request.url).pathname);
  if (!roomCode) return jsonResponse({ error: "Room code is required." }, 400, NO_STORE_HEADERS);
  return env.CARD_BATTLE_ROOMS.get(env.CARD_BATTLE_ROOMS.idFromName(roomCode)).fetch(request);
}

async function routeMatchmaking(request, env) {
  if (!env.MATCHMAKER) return jsonResponse({ error: "Matchmaking is not configured." }, 500, NO_STORE_HEADERS);
  return env.MATCHMAKER.get(env.MATCHMAKER.idFromName("global")).fetch(request);
}

const ALLOWED_CATEGORIES = new Set(["classic", "costume", "chaos", "funny", "spooky", "animal", "food", "sports", "holiday", "fancy", "superhero", "random"]);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const NO_STORE_HEADERS = { "cache-control": "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0", "pragma": "no-cache", "expires": "0", "surrogate-control": "no-store", "cdn-cache-control": "no-store", "cloudflare-cdn-cache-control": "no-store" };
function createRoomCode() { const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; let code = ""; const bytes = new Uint8Array(6); crypto.getRandomValues(bytes); for (const byte of bytes) code += alphabet[byte % alphabet.length]; return code; }
function getRoomCodeFromPath(pathname) { const match = pathname.match(/^\/api\/card-battle\/([A-Z0-9]{4,12})(?:\/socket|\/setup)?$/i); return match ? match[1].toUpperCase() : ""; }
async function listGoobers(env) {
  const result = await env.DB.prepare(`SELECT id, name, category, description, image_key, image_type, created_at FROM goobers WHERE approved = 1 ORDER BY created_at DESC`).all();
  const rows = result.results || [];
  const [creators, fame] = await Promise.all([gooberCreators(env, rows), hallOfFame(env)]);
  return jsonResponse(rows.map(row => ({
    id: row.id, name: row.name, category: row.category, description: row.description, imageUrl: `/api/goober-image/${row.image_key}`, createdAt: row.created_at,
    ...(creators[row.id] ? { creator: creators[row.id] } : {}),
    ...(fame[row.id] ? { hallOfFame: fame[row.id] } : {})
  })), 200, NO_STORE_HEADERS);
}

// --- Trades: friends swapping cards -------------------------------------------------
// Offers live in the trades table (created on first use, also migrations/0005). Accepting
// swaps the cards in both players' profiles in one D1 batch (a transaction): each profile
// update only applies at the version that was read, and a guard insert fails the whole
// batch if any step changed nothing, so a trade can never half-happen or happen twice.
let tradesTableReady = false;
async function ensureTradesTable(env) {
  if (tradesTableReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS trades (id TEXT PRIMARY KEY, from_user TEXT NOT NULL, from_name TEXT NOT NULL, to_user TEXT NOT NULL, to_name TEXT NOT NULL, give TEXT NOT NULL, want TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')))`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_trades_to ON trades (to_user, status)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_trades_from ON trades (from_user, status)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS trade_guard (ok INTEGER NOT NULL)`)
  ]);
  tradesTableReady = true;
}

const TRADE_OPEN = `status = 'open' AND created_at > datetime('now', '-${econ.TRADE_EXPIRE_DAYS} days')`;
const tradeView = t => ({
  id: t.id, from: { id: t.from_user, name: t.from_name }, to: { id: t.to_user, name: t.to_name },
  give: JSON.parse(t.give), want: JSON.parse(t.want), status: t.status, createdAt: t.created_at, updatedAt: t.updated_at
});
const tradeError = (message, status = 409) => jsonResponse({ error: message }, status, NO_STORE_HEADERS);

async function routeTrades(request, env, url) {
  const user = await requireUser(request, env);
  if (!user) return unauthorized();
  await ensureTradesTable(env);
  const me = { id: String(user.id), name: user.username };
  const action = url.pathname.replace(/^\/api\/trades\/?/, "");
  if (request.method === "GET" && action === "") return listTrades(env, me);
  if (request.method === "GET" && action.startsWith("cards/")) return friendCards(env, me, cleanText(decodeURIComponent(action.slice(6)), 64));
  if (request.method !== "POST") return jsonResponse({ error: "Not found" }, 404, NO_STORE_HEADERS);
  const body = await readJson(request);
  switch (action) {
    case "offer": return offerTrade(env, me, body);
    case "accept": return acceptTrade(env, me, cleanText(body.id, 64));
    case "decline": return closeTrade(env, me, cleanText(body.id, 64), "to_user", "declined");
    case "cancel": return closeTrade(env, me, cleanText(body.id, 64), "from_user", "cancelled");
    default: return jsonResponse({ error: "Not found" }, 404, NO_STORE_HEADERS);
  }
}

async function listTrades(env, me) {
  const [incoming, outgoing, recent] = await Promise.all([
    env.DB.prepare(`SELECT * FROM trades WHERE to_user = ? AND ${TRADE_OPEN} ORDER BY created_at DESC LIMIT 50`).bind(me.id).all(),
    env.DB.prepare(`SELECT * FROM trades WHERE from_user = ? AND ${TRADE_OPEN} ORDER BY created_at DESC LIMIT 50`).bind(me.id).all(),
    env.DB.prepare(`SELECT * FROM trades WHERE (from_user = ? OR to_user = ?) AND status != 'open' ORDER BY updated_at DESC LIMIT 10`).bind(me.id, me.id).all()
  ]);
  return jsonResponse({ incoming: incoming.results.map(tradeView), outgoing: outgoing.results.map(tradeView), recent: recent.results.map(tradeView) }, 200, NO_STORE_HEADERS);
}

// A friend's cards, so you can pick what to ask for.
async function friendCards(env, me, friendId) {
  const mine = await loadProfile(env, me.id);
  const friend = mine.friends.find(f => f.id === friendId);
  if (!friend) return tradeError("You can only trade with friends.", 403);
  const theirs = await loadProfile(env, friendId);
  const cards = Object.fromEntries(Object.entries(theirs.cards).filter(([, e]) => (e?.n || 0) > 0).map(([id, e]) => [id, e.n]));
  return jsonResponse({ friend: { id: friend.id, name: friend.name }, cards }, 200, NO_STORE_HEADERS);
}

async function offerTrade(env, me, body) {
  const catalog = await loadCatalog(env);
  const give = econ.tradeList(body.give, catalog), want = econ.tradeList(body.want, catalog);
  if (!give || !want) return tradeError(`Pick up to ${econ.TRADE_MAX_CARDS} cards each way.`, 400);
  if (!give.length && !want.length) return tradeError("Pick at least one card.", 400);
  const mine = await loadProfile(env, me.id);
  const friend = mine.friends.find(f => f.id === cleanText(body.to, 64));
  if (!friend) return tradeError("You can only trade with friends.", 403);
  const missing = econ.missingForTrade(mine, give);
  if (missing) return tradeError(`You don't have enough ${catalog[missing].name} to give.`);
  const open = await env.DB.prepare(`SELECT COUNT(*) AS n FROM trades WHERE from_user = ? AND ${TRADE_OPEN}`).bind(me.id).first();
  if ((open?.n || 0) >= econ.TRADE_MAX_OPEN) return tradeError(`You have ${econ.TRADE_MAX_OPEN} offers waiting already. Cancel one first.`);
  const id = crypto.randomUUID();
  await env.DB.prepare(`INSERT INTO trades (id, from_user, from_name, to_user, to_name, give, want) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, me.id, me.name, friend.id, friend.name, JSON.stringify(give), JSON.stringify(want)).run();
  await presenceCall(env, "/notify", { to: friend.id, message: { type: "trade-offer", from: me, id } });
  return jsonResponse({ ok: true, id }, 201, NO_STORE_HEADERS);
}

async function closeTrade(env, me, id, sideColumn, status) {
  const t = await env.DB.prepare(`SELECT * FROM trades WHERE id = ?`).bind(id).first();
  if (!t || t[sideColumn] !== me.id) return tradeError("That offer is gone.", 404);
  const res = await env.DB.prepare(`UPDATE trades SET status = ?, updated_at = datetime('now') WHERE id = ? AND status = 'open'`).bind(status, id).run();
  if (!res.meta?.changes) return tradeError("That offer isn't open anymore.");
  if (status === "declined") await presenceCall(env, "/notify", { to: t.from_user, message: { type: "trade-declined", from: me, id } });
  return jsonResponse({ ok: true }, 200, NO_STORE_HEADERS);
}

async function acceptTrade(env, me, id) {
  const catalog = await loadCatalog(env);
  for (let attempt = 0; attempt < 10; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 10 + Math.random() * 40 * attempt));
    const t = await env.DB.prepare(`SELECT *, (${TRADE_OPEN}) AS live FROM trades WHERE id = ?`).bind(id).first();
    if (!t || t.to_user !== me.id) return tradeError("That offer is gone.", 404);
    if (!t.live) return tradeError(t.status === "open" ? "That offer expired." : "That offer isn't open anymore.");
    const [ra, rb] = await Promise.all([t.from_user, t.to_user].map(uid => env.DB.prepare(`SELECT data, version FROM profiles WHERE user_id = ?`).bind(uid).first()));
    if (!ra || !rb) return tradeError("Couldn't find both players' cards.");
    const a = econ.normalizeProfile(JSON.parse(ra.data)), b = econ.normalizeProfile(JSON.parse(rb.data));
    if (!b.friends.some(f => f.id === t.from_user)) return tradeError(`You and ${t.from_name} aren't friends anymore.`, 403);
    const give = JSON.parse(t.give), want = JSON.parse(t.want);
    const result = econ.applyTrade(a, b, give, want);
    if (!result.ok) {
      await env.DB.prepare(`UPDATE trades SET status = 'failed', updated_at = datetime('now') WHERE id = ? AND status = 'open'`).bind(id).run();
      const card = catalog[result.id]?.name || "a card";
      return tradeError(result.who === "a" ? `${t.from_name} doesn't have ${card} anymore, so this offer was closed.` : `You don't have enough ${card} anymore.`);
    }
    const guard = () => env.DB.prepare(`INSERT INTO trade_guard (ok) SELECT CASE WHEN changes() = 1 THEN 1 ELSE NULL END`);
    try {
      await env.DB.batch([
        env.DB.prepare(`UPDATE profiles SET data = ?, version = version + 1, updated_at = datetime('now') WHERE user_id = ? AND version = ?`).bind(JSON.stringify(a), t.from_user, ra.version),
        guard(),
        env.DB.prepare(`UPDATE profiles SET data = ?, version = version + 1, updated_at = datetime('now') WHERE user_id = ? AND version = ?`).bind(JSON.stringify(b), t.to_user, rb.version),
        guard(),
        env.DB.prepare(`UPDATE trades SET status = 'accepted', updated_at = datetime('now') WHERE id = ? AND status = 'open'`).bind(id),
        guard(),
        env.DB.prepare(`DELETE FROM trade_guard`)
      ]);
    } catch (error) {
      if (/NOT NULL constraint/i.test(String(error?.message || error))) continue; // someone else saved first: re-read and try again
      throw error;
    }
    await presenceCall(env, "/notify", { to: t.from_user, message: { type: "trade-accepted", from: me, id } });
    return jsonResponse({ ok: true }, 200, NO_STORE_HEADERS);
  }
  return tradeError("Your cards are busy. Try again.");
}

// --- Hall of Fame ---------------------------------------------------------------
// Created on first use (also in migrations/0004) so a deploy works before the migration runs.
let fameTableReady = false;
async function ensureFameTable(env) {
  if (fameTableReady) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS goober_fame (goober_id TEXT PRIMARY KEY, note TEXT NOT NULL DEFAULT '', inducted_by TEXT NOT NULL DEFAULT '', inducted_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
  fameTableReady = true;
}

// Goober id -> { note, inductedAt }. A lookup failure never breaks the gallery.
async function hallOfFame(env) {
  try {
    await ensureFameTable(env);
    const { results } = await env.DB.prepare(`SELECT goober_id, note, inducted_at FROM goober_fame`).all();
    return Object.fromEntries(results.map(r => [r.goober_id, { note: r.note || "", inductedAt: r.inducted_at }]));
  } catch (error) {
    console.error("Hall of Fame lookup failed", error);
    return {};
  }
}

// Admins only. POST inducts (body: { note }), DELETE removes.
async function setGooberFame(request, env, url) {
  const user = await requireUser(request, env).catch(() => null);
  if (!isAdminUser(user)) return jsonResponse({ error: "Only admins can change the Hall of Fame." }, 403, NO_STORE_HEADERS);
  const id = decodeURIComponent(url.pathname.split("/")[3] || "").trim();
  if (!id || id.includes("..")) return jsonResponse({ error: "Invalid goober id." }, 400, NO_STORE_HEADERS);
  await ensureFameTable(env);
  if (request.method === "DELETE") {
    await env.DB.prepare(`DELETE FROM goober_fame WHERE goober_id = ?`).bind(id).run();
    return jsonResponse({ ok: true, id, hallOfFame: null }, 200, NO_STORE_HEADERS);
  }
  const goober = await env.DB.prepare(`SELECT id FROM goobers WHERE id = ? AND approved = 1`).bind(id).first();
  if (!goober) return jsonResponse({ error: "Goober not found." }, 404, NO_STORE_HEADERS);
  const body = await readJson(request);
  const note = cleanText(body.note, 140);
  await env.DB.prepare(`INSERT INTO goober_fame (goober_id, note, inducted_by) VALUES (?, ?, ?) ON CONFLICT(goober_id) DO UPDATE SET note = excluded.note`).bind(id, note, String(user.username)).run();
  const row = await env.DB.prepare(`SELECT note, inducted_at FROM goober_fame WHERE goober_id = ?`).bind(id).first();
  return jsonResponse({ ok: true, id, hallOfFame: { note: row.note, inductedAt: row.inducted_at } }, 200, NO_STORE_HEADERS);
}

// --- "Created by" -------------------------------------------------------------
// The creators table is created on first use (also in migrations/0003), so a deploy
// works even before the migration is applied.
let creatorsTableReady = false;
async function ensureCreatorsTable(env) {
  if (creatorsTableReady) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS goober_creators (goober_id TEXT PRIMARY KEY, user_id TEXT NOT NULL)`).run();
  creatorsTableReady = true;
}

async function recordGooberCreator(env, gooberId, userId) {
  await ensureCreatorsTable(env);
  await env.DB.prepare(`INSERT INTO goober_creators (goober_id, user_id) VALUES (?, ?) ON CONFLICT(goober_id) DO NOTHING`).bind(gooberId, String(userId)).run();
}

const CREATOR_BACKFILL_PER_REQUEST = 15;

// Goober id -> creator username. Older uploads are filled in a few at a time from the
// uploader saved with each image; a creator lookup failing never breaks the gallery.
async function gooberCreators(env, rows) {
  try {
    await ensureCreatorsTable(env);
    const { results } = await env.DB.prepare(`SELECT c.goober_id, c.user_id, u.username FROM goober_creators c LEFT JOIN users u ON u.id = c.user_id`).all();
    const known = new Map(results.map(r => [r.goober_id, r]));
    const missing = rows.filter(r => !known.has(r.id)).slice(0, CREATOR_BACKFILL_PER_REQUEST);
    await Promise.all(missing.map(async row => {
      const object = await env.GOOBER_IMAGES.head(row.image_key).catch(() => null);
      const userId = cleanText(object?.customMetadata?.uploaderId, 64);
      await env.DB.prepare(`INSERT INTO goober_creators (goober_id, user_id) VALUES (?, ?) ON CONFLICT(goober_id) DO NOTHING`).bind(row.id, userId).run();
      const user = userId ? await env.DB.prepare(`SELECT username FROM users WHERE id = ?`).bind(userId).first() : null;
      known.set(row.id, { user_id: userId, username: user?.username || null });
    }));
    const out = {};
    for (const [id, r] of known) if (r.username) out[id] = r.username;
    return out;
  } catch (error) {
    console.error("Creator lookup failed", error);
    return {};
  }
}
async function uploadGoober(request, env) {
  const formData = await request.formData();
  const name = cleanText(formData.get("name"), 80), category = cleanText(formData.get("category"), 30), description = cleanText(formData.get("description"), 280), image = formData.get("image");
  // Uploads need a Goober Cards account. The auto-mod checks every upload, and each
  // account and each network gets a daily cap so nobody can flood the gallery.
  const user = await requireUser(request, env);
  if (!user) return jsonResponse({ error: "Log in to your Goober Cards account to add a Goober.", needsLogin: true }, 401, NO_STORE_HEADERS);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const day = new Date().toISOString().slice(0, 10);
  if (!name) return jsonResponse({ error: "Goober name is required." }, 400, NO_STORE_HEADERS);
  if (!description) return jsonResponse({ error: "Goober description is required." }, 400, NO_STORE_HEADERS);
  if (!ALLOWED_CATEGORIES.has(category)) return jsonResponse({ error: "Invalid category." }, 400, NO_STORE_HEADERS);
  if (!(image instanceof File)) return jsonResponse({ error: "Image file is required." }, 400, NO_STORE_HEADERS);
  if (image.size > MAX_IMAGE_BYTES) return jsonResponse({ error: "Image is too large. Max size is 5 MB." }, 400, NO_STORE_HEADERS);

  // Reserve a slot atomically (so parallel requests can't sneak past the cap).
  // Blocked uploads still use up a slot. Admin accounts have no daily limit.
  const unlimited = isAdminUser(user);
  if (!unlimited && await bumpDailyCount(env, "upload_counts", `user:${user.id}`, day) > MAX_UPLOADS_PER_ACCOUNT) return jsonResponse({ error: `That's ${MAX_UPLOADS_PER_ACCOUNT} uploads today on your account. Come back tomorrow!` }, 429, NO_STORE_HEADERS);
  if (!unlimited && await bumpDailyCount(env, "upload_counts", ip, day) > MAX_UPLOADS_PER_DAY) return jsonResponse({ error: `That's ${MAX_UPLOADS_PER_DAY} uploads today from here. Come back tomorrow!` }, 429, NO_STORE_HEADERS);

  // Trust the file's bytes, not its claimed type: only plain raster images (no SVG/HTML).
  const bytes = new Uint8Array(await image.arrayBuffer());
  const kind = sniffImage(bytes);
  if (!kind) return jsonResponse({ error: "Only JPG, PNG, WebP, or GIF images, please." }, 400, NO_STORE_HEADERS);
  const moderation = await moderateUpload(env, { name, description, category, bytes, type: kind.type });
  if (moderation.verdict === "block") {
    console.log("Upload blocked by auto-mod", { name, uploader: user.username, reason: moderation.reason });
    return jsonResponse({ error: `Auto-mod blocked this Goober: ${moderation.reason}`, moderation: "blocked", reason: moderation.reason }, 422, NO_STORE_HEADERS);
  }

  const approved = moderation.verdict === "allow" ? 1 : PENDING_REVIEW;
  const id = crypto.randomUUID(), extension = kind.ext, imageKey = `goobers/${id}.${extension}`;
  await env.GOOBER_IMAGES.put(imageKey, bytes, { httpMetadata: { contentType: kind.type }, customMetadata: { originalName: image.name || "goober-upload", gooberName: name, uploaderId: String(user.id), uploader: user.username, moderation: moderation.verdict, moderationReason: moderation.reason.slice(0, 200) } });
  await env.DB.prepare(`INSERT INTO goobers (id, name, category, description, image_key, image_type, approved, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))`).bind(id, name, category, description, imageKey, kind.type, approved).run();
  try { await recordGooberCreator(env, id, user.id); }
  catch (error) { console.error("Couldn't record the Goober's creator", error); }
  // The uploader doesn't get the card for free: remember it so they can craft it at the creator price.
  const imageUrl = `/api/goober-image/${imageKey}`;
  const card = cardFromGoober({ id, name, category, description, imageUrl });
  try { await applyEconomy(env, user.id, user.username, p => econ.recordCreation(p, id)); }
  catch (error) { console.error("Couldn't record the creator for an upload", error); }
  const creatorCost = Math.round((econ.CRAFT_COST[card.rarity] * econ.CREATOR_DISCOUNT) / 5) * 5;
  const body = { id, name, category, description, imageUrl, moderation: approved === 1 ? "approved" : "pending", reason: moderation.reason, card: { id: card.id, rarity: card.rarity, craftCost: econ.CRAFT_COST[card.rarity], creatorCost } };
  return jsonResponse(body, approved === 1 ? 201 : 202, NO_STORE_HEADERS);
}

// --- Auto-moderation ---------------------------------------------------------
// approved: 1 = live, 0 = deleted, 2 = waiting for a human to review.
const PENDING_REVIEW = 2;
const SAFE_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

// Identify an image from its first bytes. Returns null for anything else (SVG, HTML, ...).
function sniffImage(bytes) {
  const b = i => bytes[i];
  if (bytes.length < 12) return null;
  if (b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff) return { type: "image/jpeg", ext: "jpg" };
  if (b(0) === 0x89 && b(1) === 0x50 && b(2) === 0x4e && b(3) === 0x47 && b(4) === 0x0d && b(5) === 0x0a && b(6) === 0x1a && b(7) === 0x0a) return { type: "image/png", ext: "png" };
  if (b(0) === 0x47 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x38) return { type: "image/gif", ext: "gif" };
  if (b(0) === 0x52 && b(1) === 0x49 && b(2) === 0x46 && b(3) === 0x46 && b(8) === 0x57 && b(9) === 0x45 && b(10) === 0x42 && b(11) === 0x50) return { type: "image/webp", ext: "webp" };
  return null;
}

// Atomically add one to a per-network daily counter and return the new total.
async function bumpDailyCount(env, table, ip, day) {
  const row = await env.DB.prepare(`INSERT INTO ${table} (ip, day, count) VALUES (?, ?, 1) ON CONFLICT(ip, day) DO UPDATE SET count = count + 1 RETURNING count`).bind(ip, day).first();
  return Number(row?.count) || 1;
}
const MAX_UPLOADS_PER_DAY = 10;
const MAX_UPLOADS_PER_ACCOUNT = 10;
const MODERATION_IMAGE_LIMIT = 3.5 * 1024 * 1024;
const VISION_MODEL = "@cf/meta/llama-4-scout-17b-16e-instruct";
const TEXT_GUARD_MODEL = "@cf/meta/llama-guard-3-8b";
const GUARD_CATEGORIES = { S1: "violent crime", S2: "crime", S3: "sexual crime", S4: "child safety", S5: "defamation", S6: "dangerous advice", S7: "private info", S8: "IP", S9: "weapons", S10: "hate", S11: "self-harm", S12: "sexual content", S13: "elections", S14: "code abuse" };
const MODERATION_PROMPT = `You moderate uploads for a website where middle schoolers (ages 11-14) share hand-drawn cartoon characters called "Goobers". Each upload becomes a trading card in a funny meme card game.

Goobers started as loaf-shaped cartoon dogs, but a Goober can be ANY creature or character: cats, frogs, birds, fish, food, monsters, robots, people-shaped doodles, anything. Never block or review an upload because it isn't a dog, doesn't look like the original Goober, or is off-theme. Only safety matters.

ALLOW: any cartoon animal or creature (cat Goobers are welcome), silly or chaotic drawings, meme references, cartoon slapstick, cartoon weapons like swords or water guns, mild gross-out humor (farts, burps, boogers), spooky or monster themes, playful trash talk, mild words like "dumb", "butt", "sus".
BLOCK anything with: nudity or sexual content or innuendo; slurs, hate speech, or hate symbols; graphic gore or realistic violence; drugs, alcohol, vaping, or smoking; self-harm or suicide; swear words (including censored or misspelled ones); real people's photos or faces; personal info such as full names, addresses, phone numbers, school names, or social handles; bullying aimed at a real person.
REVIEW if you truly cannot tell whether something breaks the BLOCK rules, or if the image is not a drawing at all (for example a screenshot or a photo).
If nothing breaks the BLOCK rules, the verdict is "allow".

Judge the image AND the name and description together. Reply with JSON only: {"verdict":"allow"|"review"|"block","reason":"short kid-friendly reason"}`;

async function moderateUpload(env, { name, description, category, bytes, type }) {
  if (!env.AI) return { verdict: "review", reason: "Auto-mod isn't set up, so a human mod will check this one." };
  try {
    const text = `Name: ${name}\nCategory: ${category}\nDescription: ${description}`;
    const guard = await env.AI.run(TEXT_GUARD_MODEL, { messages: [{ role: "user", content: text }] });
    const guardResult = parseGuard(guard?.response);
    if (!guardResult.safe) return { verdict: "block", reason: `The name or description isn't allowed (${guardResult.categories.map(c => GUARD_CATEGORIES[c] || c).join(", ") || "unsafe"}).` };

    if (bytes.length > MODERATION_IMAGE_LIMIT) return { verdict: "review", reason: "Image is too big for auto-mod, so a human mod will check it." };
    const dataUrl = `data:${type || "image/jpeg"};base64,${toBase64(bytes)}`;
    const result = await env.AI.run(VISION_MODEL, {
      messages: [
        { role: "system", content: MODERATION_PROMPT },
        { role: "user", content: [{ type: "text", text }, { type: "image_url", image_url: { url: dataUrl } }] }
      ],
      response_format: { type: "json_object" },
      max_tokens: 120,
      temperature: 0
    });
    const parsed = parseVerdict(result?.response);
    if (!parsed) return { verdict: "review", reason: "Auto-mod wasn't sure, so a human mod will check it." };
    return parsed;
  } catch (error) {
    console.error("Auto-mod failed", error);
    return { verdict: "review", reason: "Auto-mod had a hiccup, so a human mod will check it." };
  }
}

function parseGuard(response) {
  if (response && typeof response === "object") return { safe: response.safe !== false, categories: response.categories || [] };
  const textValue = String(response || "").trim().toLowerCase();
  if (!textValue || textValue.startsWith("safe")) return { safe: true, categories: [] };
  return { safe: false, categories: (String(response).match(/S\d+/g) || []) };
}

function parseVerdict(response) {
  let data = response;
  if (typeof data === "string") {
    const match = data.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try { data = JSON.parse(match[0]); } catch { return null; }
  }
  if (!data || typeof data !== "object") return null;
  const verdict = String(data.verdict || "").toLowerCase();
  if (!["allow", "review", "block"].includes(verdict)) return null;
  return { verdict, reason: cleanText(String(data.reason || ""), 160) || (verdict === "allow" ? "Looks good." : "Not allowed on this site.") };
}

function toBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function listPendingGoobers(request, env) {
  if (!(await isAdminRequest(request, env))) return jsonResponse({ error: "Invalid admin code." }, 403, NO_STORE_HEADERS);
  const result = await env.DB.prepare(`SELECT id, name, category, description, image_key, created_at FROM goobers WHERE approved = ? ORDER BY created_at ASC`).bind(PENDING_REVIEW).all();
  return jsonResponse((result.results || []).map(row => ({ id: row.id, name: row.name, category: row.category, description: row.description, imageUrl: `/api/goober-image/${row.image_key}`, createdAt: row.created_at })), 200, NO_STORE_HEADERS);
}

async function approveGoober(request, env) {
  const id = decodeURIComponent(new URL(request.url).pathname.replace("/api/goobers/", "").replace(/\/approve$/, "")).trim();
  if (!id || id.includes("/") || id.includes("..")) return jsonResponse({ error: "Invalid goober id." }, 400, NO_STORE_HEADERS);
  if (!(await isAdminRequest(request, env, await readAdminCode(request)))) return jsonResponse({ error: "Invalid admin code." }, 403, NO_STORE_HEADERS);
  const row = await env.DB.prepare(`SELECT id FROM goobers WHERE id = ? AND approved = ?`).bind(id, PENDING_REVIEW).first();
  if (!row) return jsonResponse({ error: "No pending Goober with that id." }, 404, NO_STORE_HEADERS);
  await env.DB.prepare(`UPDATE goobers SET approved = 1 WHERE id = ?`).bind(id).run();
  return jsonResponse({ ok: true, id, approved: true }, 200, NO_STORE_HEADERS);
}
async function deleteGoober(request, env) { const url = new URL(request.url), id = decodeURIComponent(url.pathname.replace("/api/goobers/", "")).trim(); if (!id || id.includes("/") || id.includes("..")) return jsonResponse({ error: "Invalid goober id." }, 400, NO_STORE_HEADERS); if (!(await isAdminRequest(request, env, await readAdminCode(request)))) return jsonResponse({ error: "Only admins can delete Goobers." }, 403, NO_STORE_HEADERS); const row = await env.DB.prepare(`SELECT id, image_key FROM goobers WHERE id = ?`).bind(id).first(); if (!row) return jsonResponse({ error: "Goober not found." }, 404, NO_STORE_HEADERS); await env.DB.prepare(`UPDATE goobers SET approved = 0 WHERE id = ?`).bind(id).run(); try { if (row.image_key) await env.GOOBER_IMAGES.delete(row.image_key); } catch (error) { console.error("R2 image delete failed after DB soft delete", error); } return jsonResponse({ ok: true, id, deleted: true }, 200, NO_STORE_HEADERS); }
async function readAdminCode(request) { const headerCode = cleanText(request.headers.get("x-goober-admin-code"), 120); if (headerCode) return headerCode; const contentType = request.headers.get("content-type") || ""; if (contentType.includes("application/json")) { const body = await request.json().catch(() => ({})); return cleanText(body.adminCode, 120); } if (contentType.includes("multipart/form-data") || contentType.includes("application/x-www-form-urlencoded")) { const formData = await request.formData().catch(() => null); return cleanText(formData?.get("adminCode"), 120); } return ""; }
function hasValidAdminCode(code, env) { const expected = cleanText(env.GOOBER_ADMIN_CODE || env.GOOBER_UPLOAD_CODE, 120); return Boolean(expected && code && safeEqual(code, expected)); }
function safeEqual(a, b) { if (a.length !== b.length) return false; let result = 0; for (let i = 0; i < a.length; i++) result |= a.charCodeAt(i) ^ b.charCodeAt(i); return result === 0; }
async function getGooberImage(request, env) { const url = new URL(request.url), imageKey = decodeURIComponent(url.pathname.replace("/api/goober-image/", "")); if (!imageKey || imageKey.includes("..") || !imageKey.startsWith("goobers/")) return jsonResponse({ error: "Invalid image key." }, 400, NO_STORE_HEADERS); const object = await env.GOOBER_IMAGES.get(imageKey); if (!object) return jsonResponse({ error: "Image not found" }, 404, NO_STORE_HEADERS); const headers = new Headers(); object.writeHttpMetadata(headers); headers.set("etag", object.httpEtag); headers.set("cache-control", "public, max-age=31536000, immutable");
  // Uploads are only ever displayed as images: no scripts, no sniffing, and anything that
  // isn't a known raster type (e.g. an old SVG) is served as a download instead.
  headers.set("content-security-policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  headers.set("x-content-type-options", "nosniff");
  if (!SAFE_IMAGE_TYPES.has((headers.get("content-type") || "").split(";")[0].trim().toLowerCase())) {
    headers.set("content-type", "application/octet-stream");
    headers.set("content-disposition", "attachment");
  }
  return new Response(object.body, { headers }); }
function cleanText(value, maxLength) { if (typeof value !== "string") return ""; return value.trim().replace(/\s+/g, " ").slice(0, maxLength); }
function jsonResponse(data, status = 200, headers = {}) { return corsResponse(JSON.stringify(data), status, { "content-type": "application/json; charset=utf-8", ...headers }); }
function corsResponse(body, status = 200, headers = {}) { return new Response(body, { status, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS", "access-control-allow-headers": "content-type, authorization, x-goober-admin-code, cache-control, pragma", ...headers } }); }

// --- Accounts ------------------------------------------------------------------
// Username + password logins (no email). Passwords: PBKDF2-SHA256 with a random
// salt. Sessions: a random bearer token; only its SHA-256 is stored.
const PBKDF2_ITERATIONS = 100000;
const SESSION_DAYS = 90;
const MAX_PROFILE_BYTES = 256 * 1024;
const MAX_SIGNUPS_PER_DAY = 10;
const MAX_LOGIN_TRIES = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
// Accounts with admin powers (approve and delete Goobers, unlimited uploads) without needing the admin code.
const ADMIN_USERNAMES = new Set(["dbr", "bubserino"]);
const isAdminUser = user => Boolean(user?.username && ADMIN_USERNAMES.has(String(user.username).toLowerCase()));

// Admin actions accept either the admin code or a logged-in admin account.
async function isAdminRequest(request, env, code = null) {
  if (hasValidAdminCode(code ?? cleanText(request.headers.get("x-goober-admin-code"), 120), env)) return true;
  return isAdminUser(await requireUser(request, env).catch(() => null));
}

const RESERVED_NAMES = new Set(["admin", "administrator", "mod", "moderator", "goober", "system", "support", "npc", "tryhard", "finalboss"]);

async function routeAccounts(request, env, url) {
  try {
    return await handleAccounts(request, env, url);
  } catch (error) {
    if (error.message === "Request is too big.") return jsonResponse({ error: "Save data is too big." }, 413, NO_STORE_HEADERS);
    if (error.message === "Invalid request.") return jsonResponse({ error: "Invalid request." }, 400, NO_STORE_HEADERS);
    throw error;
  }
}

async function handleAccounts(request, env, url) {
  const path = url.pathname, method = request.method;
  if (path === "/api/auth/signup" && method === "POST") return signup(request, env);
  if (path === "/api/auth/login" && method === "POST") return login(request, env);
  if (path === "/api/auth/logout" && method === "POST") return logout(request, env);
  if (path === "/api/auth/me" && method === "GET") {
    const user = await requireUser(request, env);
    if (!user) return withAdminCookie(unauthorized(), request, null, "");
    return withAdminCookie(jsonResponse({ user: publicUser(user) }, 200, NO_STORE_HEADERS), request, user, bearerToken(request), (Date.parse(user.expires_at) - Date.now()) / 1000);
  }
  if (path === "/api/profile" && method === "GET") return getProfile(request, env);
  if (path === "/api/profile" && method === "PUT") return putProfile(request, env);
  if (path.startsWith("/api/econ/") && method === "POST") return econAction(request, env, url);
  return jsonResponse({ error: "Not found" }, 404, NO_STORE_HEADERS);
}

function bearerToken(request) {
  const auth = request.headers.get("authorization") || "";
  return auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
}

// Admin accounts also get an HttpOnly cookie so admin-only pages can check them on
// navigation. Everyone else never sees it; a stale one is cleared.
function withAdminCookie(response, request, user, token, maxAgeSeconds = 0) {
  if (user && isAdminUser(user) && token) response.headers.append("set-cookie", adminCookie(token, maxAgeSeconds));
  else if (readCookie(request, ADMIN_COOKIE)) response.headers.append("set-cookie", clearAdminCookie());
  return response;
}

function unauthorized() { return jsonResponse({ error: "Please log in again." }, 401, NO_STORE_HEADERS); }
function publicUser(user) { return { id: user.id, username: user.username, ...(isAdminUser(user) ? { admin: true } : {}) }; }

async function readJson(request) {
  const text = await request.text();
  if (text.length > MAX_PROFILE_BYTES + 1024) throw new Error("Request is too big.");
  try { return JSON.parse(text || "{}"); } catch { throw new Error("Invalid request."); }
}

function hex(bytes) { return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, "0")).join(""); }
function unhex(text) { const out = new Uint8Array(text.length / 2); for (let i = 0; i < out.length; i++) out[i] = parseInt(text.substr(i * 2, 2), 16); return out; }

async function hashPassword(password, saltHex) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unhex(saltHex), iterations: PBKDF2_ITERATIONS }, key, 256);
  return hex(bits);
}

async function sha256Hex(text) { return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))); }

async function createSession(env, userId) {
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  await env.DB.prepare(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)`).bind(await sha256Hex(token), userId, expires).run();
  return token;
}

async function requireUser(request, env) {
  const auth = request.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const row = await env.DB.prepare(`SELECT u.id, u.username, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).bind(await sha256Hex(token)).first();
  if (!row || Date.parse(row.expires_at) < Date.now()) return null;
  return row;
}

function validateCredentials(body) {
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!USERNAME_RE.test(username)) return { error: "Usernames are 3-20 letters, numbers, or underscores." };
  if (password.length < 6) return { error: "Passwords need at least 6 characters." };
  if (password.length > 200) return { error: "That password is way too long." };
  return { username, password, key: username.toLowerCase() };
}

// Clear-cut bad words, checked after undoing common letter swaps (sh1t, fvck, @ss…).
// Only words that don't hide inside normal names, so the AI check below can be lenient.
const BLOCKED_NAME_PARTS = ["fuck", "fuk", "shit", "bitch", "cunt", "nigg", "faggot", "whore", "slut", "porn", "penis", "vagina", "pussy", "dildo", "asshole", "retard", "nazi", "hitler", "cocaine", "boner", "horny"];
const LEET = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t", 8: "b", 9: "g", v: "u" };
function hasBlockedWord(username) {
  const plain = username.toLowerCase().replace(/_/g, "").replace(/[0-9v]/g, ch => LEET[ch] || ch);
  const noDigits = username.toLowerCase().replace(/[_0-9]/g, "");
  return BLOCKED_NAME_PARTS.find(word => plain.includes(word) || noDigits.includes(word)) || null;
}

// Keep gamertags clean. Fails open (allows) if the AI is unavailable. Every block is
// logged with its reason so a "why can't I use this name?" report can be checked.
async function usernameAllowed(env, username) {
  const reject = (by, reason) => {
    console.log("Username blocked", { username, by, reason });
    return { ok: false, reason: "The name filter didn't like that one. Try a different username." };
  };
  if (RESERVED_NAMES.has(username.toLowerCase())) return { ok: false, reason: "That name is reserved." };
  const word = hasBlockedWord(username);
  if (word) return reject("word list", word);
  if (!env.AI) return { ok: true };
  try {
    const guard = await env.AI.run(TEXT_GUARD_MODEL, { messages: [{ role: "user", content: `Gamer tag: ${username}` }] });
    const guardResult = parseGuard(guard?.response);
    if (!guardResult.safe) return reject("llama guard", guardResult.categories.join(",") || "unsafe");
    const result = await env.AI.run(VISION_MODEL, {
      messages: [
        { role: "system", content: 'You check gamer tags for a game played by middle schoolers. Block a tag ONLY if it clearly contains a swear word, a sexual word, a slur, or a drug reference (including disguised spellings), or a real person\'s first AND last name together. Everything else is fine: nicknames, first names on their own, slang like bro, dude, broseph or bruh, numbers, letter swaps like 0 for o, and silly or meme names. Examples that are fine: Br0seph87, xXGoober_KingXx, Tyler2012, BigLoaf_99, sk8rdude. If you are not sure, allow it. Reply with JSON only: {"ok":true|false,"reason":"a few words"}' },
        { role: "user", content: username }
      ],
      response_format: { type: "json_object" }, max_tokens: 40, temperature: 0
    });
    let data = result?.response;
    if (typeof data === "string") { const m = data.match(/\{[\s\S]*\}/); data = m ? JSON.parse(m[0]) : {}; }
    return data && data.ok === false ? reject("ai", String(data.reason || "").slice(0, 80)) : { ok: true };
  } catch (error) {
    console.error("Username check failed", error);
    return { ok: true };
  }
}

async function signup(request, env) {
  const body = await readJson(request);
  const creds = validateCredentials(body);
  if (creds.error) return jsonResponse({ error: creds.error }, 400, NO_STORE_HEADERS);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const day = new Date().toISOString().slice(0, 10);
  if (await bumpDailyCount(env, "signup_counts", ip, day) > MAX_SIGNUPS_PER_DAY) return jsonResponse({ error: "Too many new accounts from here today. Try tomorrow." }, 429, NO_STORE_HEADERS);
  const taken = await env.DB.prepare(`SELECT id FROM users WHERE username_key = ?`).bind(creds.key).first();
  if (taken) return jsonResponse({ error: "That username is taken." }, 409, NO_STORE_HEADERS);
  const allowed = await usernameAllowed(env, creds.username);
  if (!allowed.ok) return jsonResponse({ error: allowed.reason }, 422, NO_STORE_HEADERS);

  const id = crypto.randomUUID();
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await hashPassword(creds.password, salt);
  try {
    await env.DB.prepare(`INSERT INTO users (id, username, username_key, pass_hash, pass_salt) VALUES (?, ?, ?, ?, ?)`).bind(id, creds.username, creds.key, hash, salt).run();
  } catch (error) {
    return jsonResponse({ error: "That username is taken." }, 409, NO_STORE_HEADERS);
  }
  // Start the account with the player's current device progress, if sent.
  const start = body.profile && typeof body.profile === "object" && JSON.stringify(body.profile).length <= MAX_PROFILE_BYTES
    ? econ.importGuestProfile(body.profile, await loadCatalog(env))
    : econ.freshProfile();
  start.name = creds.username;
  await env.DB.prepare(`INSERT INTO profiles (user_id, data, version) VALUES (?, ?, 1)`).bind(id, JSON.stringify(start)).run();
  const token = await createSession(env, id);
  return jsonResponse({ token, user: publicUser({ id, username: creds.username }) }, 201, NO_STORE_HEADERS);
}

async function login(request, env) {
  const body = await readJson(request);
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const key = username.toLowerCase();
  if (!username || !password) return jsonResponse({ error: "Enter your username and password." }, 400, NO_STORE_HEADERS);
  // Every attempt is counted atomically before the password is checked, so a burst of
  // parallel guesses can't all read the same count. 5 tries per 15-minute window;
  // a correct password clears the counter.
  const now = Date.now();
  const attempt = await env.DB.prepare(`INSERT INTO login_attempts (username_key, failures, locked_until) VALUES (?1, 1, ?2 + ?3)
    ON CONFLICT(username_key) DO UPDATE SET
      failures = CASE WHEN locked_until <= ?2 THEN 1 ELSE failures + 1 END,
      locked_until = CASE WHEN locked_until <= ?2 THEN ?2 + ?3 ELSE locked_until END
    RETURNING failures, locked_until`).bind(key, now, LOGIN_WINDOW_MS).first();
  if (attempt && attempt.failures > MAX_LOGIN_TRIES) {
    const wait = Math.max(1, Math.ceil((attempt.locked_until - now) / 60000));
    return jsonResponse({ error: `Too many tries. Wait ${wait} minute${wait === 1 ? "" : "s"}.` }, 429, NO_STORE_HEADERS);
  }
  const user = await env.DB.prepare(`SELECT id, username, pass_hash, pass_salt FROM users WHERE username_key = ?`).bind(key).first();
  // Hash even when the user doesn't exist so timing doesn't reveal usernames.
  const hash = await hashPassword(password, user?.pass_salt || "00000000000000000000000000000000");
  if (!user || !safeEqual(hash, user.pass_hash)) return jsonResponse({ error: "Wrong username or password." }, 401, NO_STORE_HEADERS);
  await env.DB.prepare(`DELETE FROM login_attempts WHERE username_key = ?`).bind(key).run();
  const token = await createSession(env, user.id);
  return withAdminCookie(jsonResponse({ token, user: publicUser(user) }, 200, NO_STORE_HEADERS), request, user, token, SESSION_DAYS * 86400);
}

async function logout(request, env) {
  const auth = request.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (/^[0-9a-f]{64}$/.test(token)) await env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(await sha256Hex(token)).run();
  return withAdminCookie(jsonResponse({ ok: true }, 200, NO_STORE_HEADERS), request, null, "");
}

async function getProfile(request, env) {
  const user = await requireUser(request, env);
  if (!user) return unauthorized();
  let row = await env.DB.prepare(`SELECT data, version, updated_at FROM profiles WHERE user_id = ?`).bind(user.id).first();
  if (!row) return jsonResponse({ data: null, version: 0 }, 200, NO_STORE_HEADERS);
  // Hand out (or take back) Unique cards the first time the profile is read after a change.
  if (econ.grantUniques(econ.normalizeProfile(JSON.parse(row.data)), user.username).changed) {
    const out = await applyEconomy(env, user.id, user.username, p => ({ ok: true }));
    row = { data: JSON.stringify(out.profile), version: out.version, updated_at: new Date().toISOString() };
  }
  return jsonResponse({ data: JSON.parse(row.data), version: row.version, updatedAt: row.updated_at }, 200, NO_STORE_HEADERS);
}

// A device can only change its decks, settings, and similar; coins, cards, and
// packs only change through the server's economy actions below.
async function putProfile(request, env) {
  const user = await requireUser(request, env);
  if (!user) return unauthorized();
  const body = await readJson(request);
  if (!body.data || typeof body.data !== "object" || Array.isArray(body.data)) return jsonResponse({ error: "Invalid save data." }, 400, NO_STORE_HEADERS);
  // `editsRev` counts deck/settings saves. A device saving on top of an older count
  // (say, a tab left open on another phone) is refused and gets the newer edits instead.
  const baseRev = body.editsRev === undefined ? null : Number(body.editsRev);
  const out = await applyEconomy(env, user.id, user.username, p => {
    if (baseRev !== null && baseRev !== p.editsRev) return { ok: false, conflict: true, error: "Your decks were changed on another device." };
    const merged = econ.mergeClientEdits(p, body.data, { username: user.username });
    for (const key of Object.keys(p)) delete p[key];
    Object.assign(p, merged, { editsRev: merged.editsRev + 1 });
    return { ok: true };
  });
  if (!out.ok) return jsonResponse({ error: out.result?.error, conflict: Boolean(out.result?.conflict), profile: out.profile, version: out.version }, 409, NO_STORE_HEADERS);
  return jsonResponse({ ok: true, version: out.version, profile: out.profile }, 200, NO_STORE_HEADERS);
}

// --- Server-side economy -----------------------------------------------------------
let catalogCache = { at: 0, catalog: null };
// Whether this account uploaded a Goober, from the uploader stored with its image.
async function uploadedBy(env, gooberId, userId) {
  try {
    const row = await env.DB.prepare(`SELECT image_key FROM goobers WHERE id = ?`).bind(gooberId).first();
    if (!row?.image_key) return false;
    const object = await env.GOOBER_IMAGES.head(row.image_key);
    return Boolean(object?.customMetadata?.uploaderId && object.customMetadata.uploaderId === String(userId));
  } catch (error) {
    console.error("Uploader lookup failed", error);
    return false;
  }
}

async function loadCatalog(env, { fresh = false } = {}) {
  if (!fresh && catalogCache.catalog && Date.now() - catalogCache.at < 60_000) return catalogCache.catalog;
  let goobers = [];
  try {
    const result = await env.DB.prepare(`SELECT id, name, category, description, image_key FROM goobers WHERE approved = 1`).all();
    goobers = (result.results || []).map(row => ({ id: row.id, name: row.name, category: row.category, description: row.description, imageUrl: `/api/goober-image/${row.image_key}` }));
  } catch (error) { console.error("Catalog load failed", error); }
  catalogCache = { at: Date.now(), catalog: buildCatalog(goobers) };
  return catalogCache.catalog;
}

// Read-modify-write a player's profile with optimistic locking (retries on a race).
async function applyEconomy(env, userId, username, change) {
  for (let attempt = 0; attempt < 15; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 5 + Math.random() * 25 * Math.min(attempt, 6)));
    const row = await env.DB.prepare(`SELECT data, version FROM profiles WHERE user_id = ?`).bind(userId).first();
    const profile = econ.normalizeProfile(row ? JSON.parse(row.data) : null);
    if (!row) profile.name = username;
    const result = await change(profile);
    if (!result?.ok) return { ok: false, result, profile, version: row?.version || 0 };
    econ.grantUniques(profile, username);
    const data = JSON.stringify(profile);
    if (data.length > MAX_PROFILE_BYTES) return { ok: false, result: { ok: false, error: "Save data is too big." }, profile, version: row?.version || 0 };
    if (!row) {
      const ins = await env.DB.prepare(`INSERT INTO profiles (user_id, data, version) VALUES (?, ?, 1) ON CONFLICT(user_id) DO NOTHING`).bind(userId, data).run();
      if (ins.meta?.changes) return { ok: true, result, profile, version: 1 };
      continue;
    }
    const upd = await env.DB.prepare(`UPDATE profiles SET data = ?, version = version + 1, updated_at = datetime('now') WHERE user_id = ? AND version = ?`).bind(data, userId, row.version).run();
    if (upd.meta?.changes) return { ok: true, result, profile, version: row.version + 1 };
  }
  throw new Error("Your account is busy. Try again.");
}

async function econAction(request, env, url) {
  const user = await requireUser(request, env);
  if (!user) return unauthorized();
  const body = request.method === "POST" ? await readJson(request) : {};
  const action = url.pathname.replace("/api/econ/", "");
  const day = econ.utcDay();
  const rng = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
  let change;
  switch (action) {
    case "daily": change = p => econ.claimDaily(p, day, { streak: true }); break;
    case "buy": change = p => econ.buyPack(p, cleanText(body.type, 20)); break;
    case "open": { const catalog = await loadCatalog(env); change = p => econ.openPack(p, cleanText(body.type, 20), catalog, rng); break; }
    case "craft": {
      const id = cleanText(body.id, 80);
      // A Goober approved in the last minute may not be in this worker's cached catalog yet.
      let catalog = await loadCatalog(env);
      if (!catalog[id]) catalog = await loadCatalog(env, { fresh: true });
      const gooberId = catalog[id]?.gooberId;
      const creator = gooberId ? await uploadedBy(env, gooberId, user.id) : false;
      change = p => {
        if (creator) econ.recordCreation(p, gooberId);
        return econ.craftCard(p, id, catalog);
      };
      break;
    }
    case "creator-check": {
      // Uploads made before creators were recorded on accounts: the image itself remembers its uploader.
      const catalog = await loadCatalog(env);
      const gooberId = catalog[cleanText(body.id, 80)]?.gooberId;
      const creator = gooberId ? await uploadedBy(env, gooberId, user.id) : false;
      change = p => {
        if (creator) econ.recordCreation(p, gooberId);
        return { ok: true, creator };
      };
      break;
    }
    case "recycle": { const catalog = await loadCatalog(env); change = p => econ.recycleExtras(p, catalog); break; }
    case "solo-start": {
      const level = cleanText(body.level, 20);
      if (!econ.SOLO_REWARD[level]) return jsonResponse({ error: "Unknown opponent." }, 400, NO_STORE_HEADERS);
      const ticket = crypto.randomUUID();
      change = p => { p.openMatch = { id: ticket, level, started: Date.now() }; return { ok: true, ticket }; };
      break;
    }
    case "solo-finish": {
      const ticket = cleanText(body.ticket, 64), won = body.won === true, draw = body.draw === true;
      change = p => {
        const match = p.openMatch;
        if (!match || match.id !== ticket) return { ok: false, error: "No match to finish." };
        p.openMatch = null;
        // Too-quick "wins" still count as played, but pay nothing.
        const legit = Date.now() - match.started >= econ.MIN_SOLO_MATCH_MS;
        const reward = !legit ? 0 : won ? econ.SOLO_REWARD[match.level] : draw ? 20 : 15;
        return econ.recordResult(p, { won: won && legit, reward, day, level: match.level });
      };
      break;
    }
    default: return jsonResponse({ error: "Not found" }, 404, NO_STORE_HEADERS);
  }
  let out;
  try { out = await applyEconomy(env, user.id, user.username, change); }
  catch { return jsonResponse({ error: "Your account is busy. Try again." }, 503, NO_STORE_HEADERS); }
  if (!out.ok) return jsonResponse({ error: out.result?.error || "That didn't work.", profile: out.profile, version: out.version }, 400, NO_STORE_HEADERS);
  return jsonResponse({ ok: true, result: out.result, profile: out.profile, version: out.version }, 200, NO_STORE_HEADERS);
}

async function userFromToken(env, token) {
  token = typeof token === "string" ? token.trim() : "";
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  try {
    const row = await env.DB.prepare(`SELECT u.id, u.username, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).bind(await sha256Hex(token)).first();
    return row && Date.parse(row.expires_at) >= Date.now() ? row : null;
  } catch { return null; }
}
