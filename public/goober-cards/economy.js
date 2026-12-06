// Goober Cards economy rules: packs, coins, crafting, rewards.
// Pure functions on a profile object, shared by the browser (guest mode) and the
// worker (logged-in players, where the server is the source of truth).
import { MAX_COPIES, RARITIES, HERO_POWERS, isPoolCard, uniquesFor, UNIQUE_IDS } from "./cards.js";

export const PACKS = {
  goober: { id: "goober", name: "Goober Pack", price: 100, size: 5, blurb: "5 cards from the whole set. At least one Rare or better.", color: "#ffd34d", shinyChance: 0.06, onlyGoobers: false },
  gallery: { id: "gallery", name: "Gallery Pack", price: 150, size: 5, blurb: "Only uploaded Goobers. Better odds for shinies and Epics.", color: "#ff8bd1", shinyChance: 0.12, onlyGoobers: true, epicBoost: true }
};

export const RECYCLE_VALUE = { common: 5, rare: 20, epic: 60, legendary: 200 };
export const CRAFT_COST = { common: 40, rare: 100, epic: 300, legendary: 800 };
// Uploading a Goober doesn't hand you its card: you pull it from packs like anyone,
// or craft it at a creator discount off the normal price (which scales with rarity).
export const CREATOR_DISCOUNT = 0.5;
export const PITY_LIMIT = 10;
export const SOLO_REWARD = { sleepy: 25, pup: 40, goodboy: 60, biggoober: 90 };
export const ONLINE_REWARD = { win: 100, loss: 30 };
export const FIRST_WIN_BONUS = 50;
// Solo wins faster than this pay nothing, so fake "wins" can't print coins.
export const MIN_SOLO_MATCH_MS = 40 * 1000;

const STARTER = [
  ["treat-bonk", 2], ["treat-belly-rub", 2], ["treat-snack-time", 2], ["treat-zoomies", 2],
  ["treat-cozy-blanket", 2], ["treat-squeaky-toy", 2], ["cool-goober", 2], ["party-goober", 2], ["cowboy-goober", 1]
];

export function localDay(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
export function utcDay(date = new Date()) { return date.toISOString().slice(0, 10); }

export function freshProfile() {
  const cards = {};
  for (const [id, n] of STARTER) cards[id] = { n, s: 0 };
  return {
    v: 2,
    name: "",
    coins: 150,
    packs: { goober: 3, gallery: 0 },
    cards,
    newCards: {},
    decks: [],
    activeDeck: null,
    pity: 0,
    stats: { wins: 0, losses: 0, packsOpened: 0, shinies: 0, streak: 0, bestStreak: 0, bossWins: 0, onlineWins: 0, trades: 0 },
    trophiesSeen: {},
    showcase: [],
    tutorialDone: false,
    lastDaily: "",
    streak: { count: 0, best: 0 },
    lastWinDay: "",
    rewardDay: { day: "", solo: 0, online: 0 },
    openMatch: null,
    editsRev: 0,
    paidGames: [],
    creations: [],
    friends: [],
    friendIn: [],
    friendOut: [],
    rank: freshRank(),
    settings: { sound: true, haptics: true },
    tutorialSeen: false,
    created: Date.now()
  };
}

export function normalizeProfile(data) {
  const p = { ...freshProfile(), ...(data && typeof data === "object" ? data : {}) };
  p.settings = { sound: true, haptics: true, ...(p.settings || {}) };
  p.stats = { ...freshProfile().stats, ...(p.stats || {}) };
  p.stats.bestStreak = Math.max(p.stats.bestStreak || 0, p.stats.streak || 0);
  p.trophiesSeen = p.trophiesSeen && typeof p.trophiesSeen === "object" ? p.trophiesSeen : {};
  // Trophies the player chose to show off online (checked against what they've earned when shown).
  p.showcase = Array.isArray(p.showcase) ? p.showcase.filter(id => typeof id === "string" && /^[a-z-]{1,24}$/.test(id)).slice(0, 3) : [];
  p.packs = { goober: 0, gallery: 0, ...(p.packs || {}) };
  p.cards = p.cards && typeof p.cards === "object" ? p.cards : {};
  p.decks = Array.isArray(p.decks) ? p.decks : [];
  p.newCards = p.newCards && typeof p.newCards === "object" ? p.newCards : {};
  p.rewardDay = { day: "", solo: 0, online: 0, ...(p.rewardDay || {}) };
  p.coins = Math.max(0, Math.floor(Number(p.coins) || 0));
  p.pity = Math.max(0, Math.floor(Number(p.pity) || 0));
  p.editsRev = Math.max(0, Math.floor(Number(p.editsRev) || 0));
  p.paidGames = Array.isArray(p.paidGames) ? p.paidGames.slice(-30) : [];
  p.creations = Array.isArray(p.creations) ? p.creations.filter(id => typeof id === "string").slice(-200) : [];
  // Friends and friend requests: [{ id, name, at }]. Only the server changes these.
  const people = list => (Array.isArray(list) ? list.filter(f => f && typeof f.id === "string" && typeof f.name === "string").map(f => ({ id: f.id, name: f.name.slice(0, 24), at: Number(f.at) || 0 })) : []);
  p.friends = people(p.friends).slice(0, FRIEND_LIMIT);
  p.friendIn = people(p.friendIn).slice(-FRIEND_REQUEST_LIMIT);
  p.friendOut = people(p.friendOut).slice(-FRIEND_REQUEST_LIMIT);
  // Daily streak: only the server changes it (a device save can't).
  const st = p.streak && typeof p.streak === "object" ? p.streak : {};
  p.streak = { count: Math.max(0, Math.floor(Number(st.count) || 0)), best: Math.max(0, Math.floor(Number(st.best) || 0)) };
  p.rank = { ...freshRank(), ...(p.rank && typeof p.rank === "object" ? p.rank : {}) };
  p.rank.rp = Math.max(0, Math.floor(Number(p.rank.rp) || 0));
  return p;
}

export const FRIEND_LIMIT = 100;
export const FRIEND_REQUEST_LIMIT = 50;

// --- Ranked (Find a Match only, logged-in players on both sides) -----------
// Rank Points climb through bread tiers. You can't drop out of a tier once you reach it.
export const RANK_TIERS = [
  { id: "crumb", name: "Crumb", icon: "🌾", min: 0 },
  { id: "toast", name: "Toast", icon: "🍞", min: 100 },
  { id: "bagel", name: "Bagel", icon: "🥯", min: 200 },
  { id: "croissant", name: "Croissant", icon: "🥐", min: 325 },
  { id: "baguette", name: "Baguette", icon: "🥖", min: 475 },
  { id: "golden", name: "Golden Loaf", icon: "👑", min: 650 }
];
export const RANK_POINTS = { win: 25, loss: 15, streakBonus: 5, maxStreakBonus: 15 };

function freshRank() { return { rp: 0, best: 0, wins: 0, losses: 0, streak: 0 }; }

export function tierFor(rp) {
  let tier = RANK_TIERS[0];
  for (const t of RANK_TIERS) if ((rp || 0) >= t.min) tier = t;
  return tier;
}

export function nextTier(rp) { return RANK_TIERS.find(t => t.min > (rp || 0)) || null; }

// Apply one ranked result. Draws change nothing.
export function recordRanked(p, { won, draw = false }) {
  const r = p.rank;
  const before = r.rp;
  if (!draw) {
    if (won) {
      r.streak += 1;
      r.wins += 1;
      const bonus = Math.min(RANK_POINTS.maxStreakBonus, Math.max(0, r.streak - 2) * RANK_POINTS.streakBonus);
      r.rp += RANK_POINTS.win + bonus;
    } else {
      r.streak = 0;
      r.losses += 1;
      r.rp = Math.max(tierFor(before).min, r.rp - RANK_POINTS.loss);
    }
  }
  r.best = Math.max(r.best, r.rp);
  const from = tierFor(before), to = tierFor(r.rp);
  return { before, after: r.rp, delta: r.rp - before, tier: to.id, promoted: to.min > from.min, streak: r.streak };
}

export const ownedCount = (p, id) => p.cards[id]?.n || 0;

function addCard(p, id, shiny) {
  const entry = p.cards[id] || { n: 0, s: 0 };
  if (!entry.n) p.newCards[id] = true;
  entry.n += 1;
  if (shiny) { entry.s += 1; p.stats.shinies += 1; }
  p.cards[id] = entry;
}

// Daily streak (logged-in players; the game server keeps it): claiming the daily drop on
// back-to-back days grows the streak, and a missed day starts it again at 1. On top of
// the free pack, each day of a repeating 7-day cycle adds a bonus.
export const STREAK_BONUS = [
  { coins: 0, packs: 0 },   // day 1: just the free pack
  { coins: 25, packs: 0 },
  { coins: 50, packs: 0 },
  { coins: 0, packs: 1 },
  { coins: 75, packs: 0 },
  { coins: 100, packs: 0 },
  { coins: 150, packs: 1 }  // day 7, then the cycle starts over
];
export const streakBonus = count => STREAK_BONUS[(Math.max(1, count) - 1) % STREAK_BONUS.length];

// The day before a "YYYY-MM-DD" day.
export function dayBefore(day) {
  const [y, m, d] = String(day).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

// The streak as of `day`: still alive if the last claim was today or yesterday.
export function streakOn(p, day) {
  const alive = p.lastDaily === day || p.lastDaily === dayBefore(day);
  return { count: alive ? p.streak.count : 0, best: p.streak.best, claimedToday: p.lastDaily === day };
}

// One free Goober Pack per day, plus the streak bonus when `streak` is on.
export function claimDaily(p, day, { streak = false } = {}) {
  if (p.lastDaily === day) return { ok: false, error: "Already claimed today." };
  const continues = p.lastDaily === dayBefore(day);
  const lost = !continues && p.streak.count > 1 ? p.streak.count : 0;
  p.lastDaily = day;
  p.packs.goober = (p.packs.goober || 0) + 1;
  if (!streak) return { ok: true, packs: 1 };
  p.streak.count = continues ? p.streak.count + 1 : 1;
  p.streak.best = Math.max(p.streak.best, p.streak.count);
  const bonus = streakBonus(p.streak.count);
  p.coins += bonus.coins;
  p.packs.goober += bonus.packs;
  return { ok: true, packs: 1 + bonus.packs, coins: bonus.coins, streak: p.streak.count, best: p.streak.best, lost };
}

export function buyPack(p, type) {
  const def = PACKS[type];
  if (!def) return { ok: false, error: "Unknown pack." };
  if (p.coins < def.price) return { ok: false, error: `You need ${def.price - p.coins} more coins.` };
  p.coins -= def.price;
  p.packs[type] = (p.packs[type] || 0) + 1;
  return { ok: true };
}

// Chance (in %) of each rarity for one card slot. The pack screen's odds list reads
// this too, so what players are told is always what the roll uses.
export function rarityOdds(def) {
  const legendary = 2.5;
  const epic = def.epicBoost ? 12 : 7;
  const rare = 30 - legendary - epic;
  return { legendary, epic, rare, common: 100 - legendary - epic - rare };
}

function rollRarity(rng, guaranteeRare, def, forceLegendary) {
  if (forceLegendary) return "legendary";
  const odds = rarityOdds(def);
  const r = rng() * 100;
  if (r < odds.legendary) return "legendary";
  if (r < odds.legendary + odds.epic) return "epic";
  if (r < odds.legendary + odds.epic + odds.rare || guaranteeRare) return "rare";
  return "common";
}

// Open one pack. Returns { ok, cards: [{id, shiny, isNew, rarity}] }.
export function openPack(p, type, catalog, rng = Math.random) {
  const def = PACKS[type];
  if (!def || !(p.packs[type] > 0)) return { ok: false, error: "No packs of that kind to open." };
  const pool = {};
  for (const r of RARITIES) pool[r] = [];
  for (const card of Object.values(catalog)) {
    if (!isPoolCard(card)) continue;
    if (def.onlyGoobers && card.type !== "minion") continue;
    pool[card.rarity].push(card.id);
  }
  if (!RARITIES.some(r => pool[r].length)) return { ok: false, error: "No cards available for this pack yet." };

  p.packs[type] -= 1;
  const results = [];
  let gotRarePlus = false, gotLegendary = false;
  const forceLegendary = p.pity + 1 >= PITY_LIMIT;
  for (let slot = 0; slot < def.size; slot++) {
    const last = slot === def.size - 1;
    let rarity = rollRarity(rng, last && !gotRarePlus, def, last && forceLegendary && !gotLegendary);
    // Fall back to the nearest rarity that actually has cards.
    let idx = RARITIES.indexOf(rarity);
    while (idx >= 0 && !pool[RARITIES[idx]].length) idx--;
    if (idx < 0) idx = RARITIES.findIndex(r => pool[r].length);
    rarity = RARITIES[idx];
    const list = pool[rarity];
    const id = list[Math.floor(rng() * list.length)];
    const shiny = rng() < def.shinyChance + (rarity === "legendary" ? 0.1 : 0);
    const isNew = !ownedCount(p, id) && !results.some(r => r.id === id);
    addCard(p, id, shiny);
    if (rarity !== "common") gotRarePlus = true;
    if (rarity === "legendary") gotLegendary = true;
    results.push({ id, shiny, isNew, rarity });
  }
  p.pity = gotLegendary ? 0 : p.pity + 1;
  p.stats.packsOpened += 1;
  return { ok: true, cards: results };
}

export function extrasOf(p, id, catalog) {
  const card = catalog[id];
  return card ? Math.max(0, ownedCount(p, id) - MAX_COPIES[card.rarity]) : 0;
}

export function recycleExtras(p, catalog) {
  let coins = 0, count = 0;
  for (const [id, entry] of Object.entries(p.cards)) {
    const card = catalog[id];
    if (!card) continue;
    const extra = Math.max(0, entry.n - MAX_COPIES[card.rarity]);
    if (!extra) continue;
    // Keep shinies when possible: recycle plain copies first.
    const plainOut = Math.min(extra, entry.n - entry.s);
    const shinyOut = extra - plainOut;
    coins += plainOut * RECYCLE_VALUE[card.rarity] + shinyOut * RECYCLE_VALUE[card.rarity] * 2;
    entry.n -= extra;
    entry.s -= shinyOut;
    count += extra;
  }
  p.coins += coins;
  return { ok: true, coins, count };
}

// Whether this player uploaded the Goober behind a card.
export const isCreator = (p, card) => Boolean(card?.gooberId && p.creations.includes(card.gooberId));

export function craftCostFor(p, card) {
  const base = CRAFT_COST[card.rarity];
  return isCreator(p, card) ? Math.round((base * CREATOR_DISCOUNT) / 5) * 5 : base;
}

// Server only: remember an upload so its card gets the creator price.
export function recordCreation(p, gooberId) {
  if (!p.creations.includes(gooberId)) p.creations = [...p.creations, gooberId].slice(-200);
  return { ok: true };
}

export function craftCard(p, id, catalog) {
  const card = catalog[id];
  if (!isPoolCard(card)) return { ok: false, error: "That card can't be crafted." };
  if (ownedCount(p, id) >= MAX_COPIES[card.rarity]) return { ok: false, error: "You already have the max playable copies." };
  const cost = craftCostFor(p, card);
  if (p.coins < cost) return { ok: false, error: `You need ${cost - p.coins} more coins.` };
  p.coins -= cost;
  addCard(p, id, false);
  delete p.newCards[id];
  return { ok: true };
}

// Apply a finished match: pay the reward (plus the first-win bonus) and update stats.
// `level` is the solo opponent ("biggoober" = Final Boss); `online` marks online matches.
export function recordResult(p, { won, reward, day, level = null, online = false }) {
  let coins = Math.max(0, Math.floor(reward) || 0);
  let firstWin = false;
  if (won) {
    p.stats.wins += 1;
    p.stats.streak += 1;
    p.stats.bestStreak = Math.max(p.stats.bestStreak || 0, p.stats.streak);
    if (level === "biggoober") p.stats.bossWins = (p.stats.bossWins || 0) + 1;
    if (online) p.stats.onlineWins = (p.stats.onlineWins || 0) + 1;
    if (p.lastWinDay !== day) { p.lastWinDay = day; coins += FIRST_WIN_BONUS; firstWin = true; }
  } else {
    p.stats.losses += 1;
    p.stats.streak = 0;
  }
  p.coins += coins;
  return { ok: true, coins, firstWin };
}

// Fields a logged-in player's device may change directly. Everything else
// (coins, packs, cards, pity, stats, rewards) only changes through server actions.
// "New" badges are added by the server (pack opens) and cleared by the device
// through `seenQueue`, so neither side can wipe out the other's changes.
function applyEditableFields(p, c) {
  if (Array.isArray(c.decks)) {
    p.decks = c.decks.slice(0, 6).map(d => ({
      id: String(d?.id || "").slice(0, 40),
      name: String(d?.name || "Deck").slice(0, 24),
      cards: Array.isArray(d?.cards) ? d.cards.slice(0, 40).map(x => String(x).slice(0, 80)) : [],
      updated: Number(d?.updated) || Date.now(),
      ...(d?.curve2 ? { curve2: true } : {}),
      ...(HERO_POWERS[d?.power] ? { power: d.power } : {})
    })).filter(d => d.id);
  }
  if (typeof c.activeDeck === "string" || c.activeDeck === null) p.activeDeck = c.activeDeck ? c.activeDeck.slice(0, 40) : null;
  if (c.settings && typeof c.settings === "object") p.settings = { sound: c.settings.sound !== false, haptics: c.settings.haptics !== false };
  if (typeof c.hero === "string" && ownedCount(p, c.hero)) p.hero = c.hero;
  if (typeof c.tutorialSeen === "boolean") p.tutorialSeen = c.tutorialSeen;
  if (typeof c.tutorialDone === "boolean") p.tutorialDone = p.tutorialDone || c.tutorialDone;
  // Trophies picked to show off (cosmetic: only earned ones are ever shown).
  if (Array.isArray(c.showcase)) p.showcase = [...new Set(c.showcase.filter(id => typeof id === "string" && /^[a-z-]{1,24}$/.test(id)))].slice(0, 3);
  // Which trophy tiers the player has already been told about (cosmetic, so the device may set it).
  if (c.trophiesSeen && typeof c.trophiesSeen === "object") {
    p.trophiesSeen = Object.fromEntries(Object.entries(c.trophiesSeen).slice(0, 60).filter(([k, v]) => /^[a-z-]{1,24}$/.test(k) && Number.isInteger(v) && v >= 0 && v <= 3));
  }
}

const seenList = c => (Array.isArray(c?.seenQueue) ? c.seenQueue.slice(0, 500).map(String) : []);

// Server side of a device save: apply the device's edits and badge clears.
export function mergeClientEdits(server, client, { username } = {}) {
  const p = normalizeProfile(server);
  const c = client && typeof client === "object" ? client : {};
  applyEditableFields(p, c);
  for (const id of seenList(c)) delete p.newCards[id];
  delete p.seenQueue;
  if (username) p.name = username;
  return p;
}

// Device side: take the server's profile but keep this device's unsaved edits
// and badge clears (they'll be sent on the next save).
export function adoptOnDevice(server, local) {
  const p = normalizeProfile(server);
  const c = local && typeof local === "object" ? local : {};
  applyEditableFields(p, c);
  const seen = seenList(c);
  for (const id of seen) delete p.newCards[id];
  p.seenQueue = seen;
  return p;
}

// Guest progress brought into a new account. The guest save lives on the device and can
// be edited, so only a small, fixed allowance comes along (roughly the free starting
// packs): no card beyond deck limits, at most one Legendary, a few shinies, capped coins.
export const GUEST_IMPORT = { extraCards: 20, legendaries: 1, shinies: 3, coins: 500, packs: 3 };

export function importGuestProfile(guest, catalog) {
  const g = normalizeProfile(guest);
  const p = freshProfile();
  let budget = GUEST_IMPORT.extraCards, legendaries = 0, shinies = 0;
  for (const [id, entry] of Object.entries(g.cards)) {
    const card = catalog[id];
    if (!isPoolCard(card)) continue;
    const have = p.cards[id]?.n || 0;
    const want = Math.min(Math.floor(entry?.n || 0), MAX_COPIES[card.rarity]);
    let extra = Math.min(Math.max(0, want - have), budget);
    if (card.rarity === "legendary") { extra = Math.min(extra, GUEST_IMPORT.legendaries - legendaries); legendaries += Math.max(0, extra); }
    if (extra <= 0) continue;
    budget -= extra;
    const n = have + extra;
    const s = Math.min(n, Math.max(0, Math.floor(entry?.s || 0)), GUEST_IMPORT.shinies - shinies);
    shinies += s;
    p.cards[id] = { n, s };
  }
  p.coins = Math.min(g.coins, GUEST_IMPORT.coins);
  p.packs = { goober: Math.min(g.packs.goober || 0, GUEST_IMPORT.packs), gallery: Math.min(g.packs.gallery || 0, GUEST_IMPORT.packs) };
  p.lastDaily = g.lastDaily;
  applyEditableFields(p, g);
  return p;
}

// Server only: Unique cards belong to one account each. Their owner always has exactly
// one copy (it can't be recycled, traded, or lost) and nobody else can hold one.
export function grantUniques(p, username) {
  const mine = new Set(uniquesFor(username));
  let changed = false;
  for (const id of UNIQUE_IDS) {
    const n = p.cards[id]?.n || 0;
    if (mine.has(id) && n !== 1) {
      if (!n) p.newCards[id] = true;
      p.cards[id] = { n: 1, s: Math.min(1, p.cards[id]?.s || 0) };
      changed = true;
    } else if (!mine.has(id) && (n || p.cards[id])) {
      delete p.cards[id];
      delete p.newCards[id];
      if (p.hero === id) p.hero = null;
      changed = true;
    }
  }
  return { ok: true, changed };
}

// ---------------------------------------------------------------- trading
// Friends can trade cards: any mix both players agree to, up to TRADE_MAX_CARDS each
// way (a gift has nothing coming back). The game server checks and swaps both profiles
// in one go when the offer is accepted.
export const TRADE_MAX_CARDS = 5;
export const TRADE_MAX_OPEN = 10;
export const TRADE_EXPIRE_DAYS = 7;

// A clean list of tradeable card ids, or null if it isn't one.
export function tradeList(list, catalog) {
  if (!Array.isArray(list) || list.length > TRADE_MAX_CARDS) return null;
  const ids = list.map(id => String(id || "").slice(0, 80));
  return ids.every(id => isPoolCard(catalog[id])) ? ids : null;
}

const countIds = ids => ids.reduce((m, id) => ((m[id] = (m[id] || 0) + 1), m), {});

// The first card in `ids` that `p` doesn't have enough copies of, or null.
export function missingForTrade(p, ids) {
  for (const [id, n] of Object.entries(countIds(ids))) if (ownedCount(p, id) < n) return id;
  return null;
}

// Move one copy of a card (plain copies first, so shinies are kept when possible).
// Traded cards don't count toward pull stats like Shiny Hunter.
function moveCard(from, to, id) {
  const e = from.cards[id];
  const shiny = e.n <= (e.s || 0);
  e.n -= 1;
  if (shiny) e.s -= 1;
  const t = to.cards[id] || { n: 0, s: 0 };
  if (!t.n) to.newCards[id] = true;
  t.n += 1;
  if (shiny) t.s = (t.s || 0) + 1;
  to.cards[id] = t;
}

// `a` gives `give` to `b` and gets `want` back. Returns { ok } or { ok: false, who: "a"|"b", id }.
export function applyTrade(a, b, give, want) {
  const aMissing = missingForTrade(a, give);
  if (aMissing) return { ok: false, who: "a", id: aMissing };
  const bMissing = missingForTrade(b, want);
  if (bMissing) return { ok: false, who: "b", id: bMissing };
  for (const id of give) moveCard(a, b, id);
  for (const id of want) moveCard(b, a, id);
  a.stats.trades = (a.stats.trades || 0) + 1;
  b.stats.trades = (b.stats.trades || 0) + 1;
  return { ok: true };
}
