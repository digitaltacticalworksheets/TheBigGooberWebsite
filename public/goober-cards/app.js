// Goober Cards app shell: menus, collection, packs, decks, and starting matches.
import { buildCatalog, collectibleIds, playerCardIds, MAX_COPIES, DECK_SIZE, RARITIES, RARITY_LABEL, CATEGORIES, CATEGORY_STYLE, KEYWORDS, STATUS, HERO_POWERS, autoDeck, validateDeck } from "./cards.js";
import { createGame, STARTING_HP, BOARD_LIMIT } from "./engine.js";
import { AI_LEVELS } from "./ai.js";
import { SoloMatch, showTrophyCase } from "./battle.js";
import { TutorialMatch, createTutorialState } from "./tutorial.js";
import { OnlineMatch, createRoom, findMatch, liveGames, roomStatus, hasSeatIn } from "./online.js";
import * as store from "./collection.js";
import { RANK_TIERS, RANK_POINTS, tierFor, nextTier, craftCostFor, isCreator, CREATOR_DISCOUNT, STREAK_BONUS, streakBonus, streakOn, utcDay } from "./economy.js";
import * as account from "./account.js";
import { $, $$, esc, sleep, cardHTML, cardBackHTML, toast, modal, confirmDialog, keywordGlossary, onLongPress, creatorLine } from "./ui.js";
import { sfx, setSoundEnabled, buzz } from "./sound.js";
import { prepareDrawing } from "./image.js";
import { tradesApi } from "./trades.js";
import { friendsApi, startPresence, stopPresence, setPresence, STATUS_LABEL } from "./friends.js";
import { watchForUpdates } from "./updates.js";
import { startChristmasFx, christmasLightsHTML, christmasBannerHTML } from "./christmas.js";
import { trophyProgress, trophySummary, newTrophyTiers, TIER_NAMES, TIER_MEDALS, showcaseFor, readShowcase, SHOWCASE_SIZE } from "./trophies.js";

const app = document.getElementById("app");
const GOOBER_CACHE_KEY = "gooberCardsGoobers";
let catalog = buildCatalog(readCachedGoobers());
let match = null;
let online = null;
let searching = null;
const view = { collection: { rarity: "all", owned: "all", category: "all", search: "" }, builderTab: "deck", solo: { level: "goodboy" } };

const profile = () => store.loadProfile();
setSoundEnabled(profile().settings.sound);

const pick = list => list[Math.floor(Math.random() * list.length)];

// ------------------------------------------------------------------ catalog
function readCachedGoobers() {
  try { return JSON.parse(localStorage.getItem(GOOBER_CACHE_KEY) || "[]"); } catch { return []; }
}

async function refreshCatalog({ rerender = true } = {}) {
  try {
    const res = await fetch("/api/goobers", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const goobers = await res.json();
    if (!Array.isArray(goobers)) return;
    try { localStorage.setItem(GOOBER_CACHE_KEY, JSON.stringify(goobers)); } catch { /* storage full */ }
    const before = collectibleIds(catalog).length;
    catalog = buildCatalog(goobers);
    if (rerender && collectibleIds(catalog).length !== before && !match && !online) route();
  } catch (error) {
    console.warn("Using cached Goobers:", error.message);
  }
}

function heroArt(id) {
  const card = catalog[id];
  return card?.art?.image || "/assets/original-goober.jpg";
}

// ------------------------------------------------------------------ router
function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
window.addEventListener("hashchange", () => route());

function route() {
  if (match || online?.battle) return;
  stopSearching();
  if (!online) setPresence("online");
  const [name, arg] = location.hash.replace(/^#/, "").split("/");
  document.body.classList.remove("in-battle");
  document.querySelectorAll(".modal, .opening").forEach(el => el.remove());
  document.body.style.overflow = "";
  // A new version came out while this was open: moving between screens is a safe moment.
  if (name !== "draw") updates?.maybeReload();
  window.scrollTo(0, 0);
  switch (name) {
    case "solo": return renderSolo();
    case "online": return renderOnline(arg);
    case "watch": return renderOnline("", arg);
    case "challenge": return renderChallenge(arg);
    case "login": case "signup": return renderAuthLink(name, arg);
    case "draw": return renderDraw();
    case "friends": return renderFriends();
    case "packs": return renderPacks();
    case "collection": return renderCollection();
    case "decks": return renderDecks();
    case "deck": return renderBuilder(arg);
    case "trophies": return renderTrophies();
    case "trades": return renderTrades();
    case "trade": return renderTradeBuilder(arg);
    default: return renderHome();
  }
}

// Toast any trophy tiers reached since the player last looked. A big batch (e.g. the
// first time trophies show up for a veteran) becomes one summary toast.
function announceTrophies() {
  const fresh = newTrophyTiers(profile(), catalog);
  if (!fresh.length) return;
  store.saveProfile();
  sfx.shiny?.();
  if (fresh.length > 2) { toast(`🏆 ${fresh.length} trophies unlocked! Check the Trophy Room.`, "good"); return; }
  for (const t of fresh) toast(`${TIER_MEDALS[t.tier]} Trophy: ${t.name}${t.goals.length > 1 ? ` (${TIER_NAMES[t.tier]})` : ""}`, "good");
}

// ------------------------------------------------------------------ trophy room
function renderTrophies() {
  const list = trophyProgress(profile(), catalog);
  const sum = trophySummary(list);
  newTrophyTiers(profile(), catalog);
  store.saveProfile();
  app.innerHTML = `<div class="screen">
    ${topbar("Trophy Room")}
    <div class="trophy-summary">
      <div><b>${sum.score}</b><small>/ ${sum.max} trophy points</small></div>
      <span>🥇 ${sum.gold}</span><span>🥈 ${sum.silver}</span><span>🥉 ${sum.bronze}</span>
    </div>
    ${showOffHTML()}
    <div class="trophy-shelf">${list.map(t => {
      const pct = t.nextGoal === null ? 100 : Math.min(100, Math.round((t.value / t.nextGoal) * 100));
      const steps = t.goals.length > 1 ? `<div class="trophy-steps">${t.goals.map((g, i) => `<i class="${t.tier > i ? "on" : ""}" title="${TIER_NAMES[i + 1]}: ${esc(t.goal(g))}">${TIER_MEDALS[i + 1]}</i>`).join("")}</div>` : "";
      const picked = profile().showcase.includes(t.id);
      return `<div class="trophy tier-${t.tier}${picked ? " picked" : ""}">
        <div class="trophy-icon"><span>${t.icon}</span><em>${TIER_MEDALS[t.tier]}</em></div>
        <div class="trophy-body">
          <b>${esc(t.name)}${t.tier ? `<button class="show-off-btn" data-pick="${t.id}" aria-pressed="${picked}">${picked ? "★ Showing off" : "☆ Show off"}</button>` : ""}</b>
          <small>${t.nextGoal === null ? `✅ ${esc(t.goal(t.goals[t.goals.length - 1]))}` : `Next: ${esc(t.text)}`}</small>
          <div class="trophy-bar"><i style="width:${pct}%"></i><span>${t.nextGoal === null ? "Maxed" : `${t.value} / ${t.nextGoal}`}</span></div>
          ${steps}
        </div>
      </div>`;
    }).join("")}</div>
  </div>`;
  $$("[data-pick]", app).forEach(b => b.onclick = () => {
    const p = profile();
    const id = b.dataset.pick;
    if (p.showcase.includes(id)) p.showcase = p.showcase.filter(x => x !== id);
    else if (p.showcase.length >= SHOWCASE_SIZE) { toast(`You can show off ${SHOWCASE_SIZE}. Unpick one first.`, "bad"); return; }
    else p.showcase = [...p.showcase, id];
    store.saveProfile();
    sfx.play();
    renderTrophies();
  });
}

// What other players see in online matches: your picks, then your best other trophies.
function showOffHTML() {
  const mine = readShowcase(showcaseFor(profile(), catalog));
  const slots = Array.from({ length: SHOWCASE_SIZE }, (_, i) => mine.featured[i]);
  return `<div class="show-off">
    <div class="show-off-slots">${slots.map(t => t ? `<span class="slot tier-${t.tier}" title="${esc(t.name)} (${t.tierName})">${t.icon}<em>${t.medal}</em></span>` : `<span class="slot empty">?</span>`).join("")}</div>
    <div><b>Show off online</b><small>${account.currentUser()
      ? "Other players see these when you play online. Tap ☆ Show off on any trophy you've earned to pick it, or your best ones are shown."
      : "Log in so other players can see your trophies in online matches."}</small></div>
  </div>`;
}

// The Goober coin, used wherever coins are shown.
const COIN = `<img class="coin-icon" src="/assets/goober-coin.png" alt="coins" draggable="false">`;

function topbar(title, back = "#home", right = "") {
  return `<div class="topbar"><a class="icon-btn" href="${back}" aria-label="Back">←</a><h2>${esc(title)}</h2>${right}<span class="pill coins-pill">${COIN}${profile().coins}</span></div>`;
}

// ------------------------------------------------------------------ home
function renderHome() {
  const p = profile();
  const ids = collectibleIds(catalog);
  const discovered = ids.filter(id => store.owned(id) > 0).length;
  const packCount = Object.values(p.packs).reduce((a, b) => a + b, 0);
  const newCount = Object.keys(p.newCards).filter(id => catalog[id]).length;
  const showcase = ids.map(id => catalog[id]).filter(c => c.type === "minion").sort((a, b) => RARITIES.indexOf(b.rarity) - RARITIES.indexOf(a.rarity)).slice(0, 3);
  app.innerHTML = `
  <div class="screen home">
    <div class="home-top">
      <a class="icon-btn" href="/" aria-label="Back to The Big Goober Website">🏠</a>
      <div class="spacer"></div>
      ${account.currentUser() ? `<a class="icon-btn friends-btn" href="#friends" aria-label="Friends">👥${friendBadge.requests ? `<em class="badge">${friendBadge.requests}</em>` : ""}</a>` : ""}
      ${accountChipHTML()}
      <span class="pill coins-pill">${COIN}${p.coins}</span>
      <button class="icon-btn" data-settings aria-label="Settings">⚙️</button>
    </div>
    <div class="logo">
      <img src="/assets/original-goober.jpg" alt="">
      <h1>Goober Cards<small>Collect Goobers. Farm aura. Bonk your friends.</small></h1>
    </div>
    ${christmasBannerHTML()}
    ${account.currentUser() || !store.hasProgress() ? "" : `<button class="save-nudge" data-save-nudge>☁️ <b>Don't lose your cards.</b> Make a free account to save them and start a daily streak. <span>Sign up →</span></button>`}
    ${account.currentUser() ? streakStripHTML(p) : ""}
    <section class="home-hero">
      ${christmasLightsHTML()}
      <div>
        <h2>Lock in, ${esc(p.name || "Goober Fan")}.</h2>
        <p>${p.stats.wins} wins · ${p.stats.losses} losses${account.currentUser() && p.rank?.wins + p.rank?.losses > 0 ? ` · ${rankLabel(p.rank.rp)}` : ""}${p.stats.streak > 1 ? ` · 🔥 ${p.stats.streak} win streak. You're cooking.` : ""}</p>
        <div class="row"><a class="btn big primary" href="#solo">▶ Play</a><a class="btn blue" href="#online">🌐 Online</a><button class="btn pink" data-challenge>⚔️ Challenge</button></div>
      </div>
      <div class="fan">${showcase.map(c => cardHTML(c)).join("")}</div>
    </section>
    <div class="tiles">
      <a class="tile pink" href="#packs"><span class="ico">🎁</span><b>Open Packs</b><span>${packCount ? `${packCount} waiting!` : "Buy with coins"}</span>${packCount ? `<em class="badge">${packCount}</em>` : ""}</a>
      <a class="tile yellow" href="#collection"><span class="ico">📚</span><b>Collection</b><span>${discovered}/${ids.length} found</span>${newCount ? `<em class="badge">${newCount}</em>` : ""}</a>
      <a class="tile green" href="#decks"><span class="ico">🃏</span><b>My Decks</b><span>${p.decks.length} deck${p.decks.length === 1 ? "" : "s"}</span></a>
      <button class="tile blue" data-rules><span class="ico">📖</span><b>How to Play</b><span>Read this or get cooked</span></button>
      <a class="tile orange" href="#draw"><span class="ico">✏️</span><b>Draw a Goober</b><span>${account.currentUser() ? "Your drawing becomes a card" : "Log in to upload yours"}</span></a>
      <button class="tile white" data-hero><span class="ico">🖼️</span><b>My Portrait</b><span>Pick your main</span></button>
      <a class="tile purple" href="#trades"><span class="ico">🔄</span><b>Trades</b><span>${!account.currentUser() ? "Log in to trade" : tradeBadge.incoming ? `${tradeBadge.incoming} offer${tradeBadge.incoming === 1 ? "" : "s"} waiting!` : "Swap cards with friends"}</span>${tradeBadge.incoming ? `<em class="badge">${tradeBadge.incoming}</em>` : ""}</a>
      <a class="tile gold" href="#trophies"><span class="ico">🏆</span><b>Trophy Room</b><span>${(() => { const s = trophySummary(trophyProgress(p, catalog)); return `${s.score}/${s.max} trophy points · 🥇 ${s.gold}`; })()}</span></a>
    </div>
    <div class="home-foot">
      <span class="muted">${account.currentUser() ? "☁️ Your cards are saved to your account." : "Playing as a guest: cards only live on this device."}</span>
      <a href="/">← The Big Goober Website</a>
    </div>
  </div>`;
  $("[data-rules]", app).onclick = showRules;
  $("[data-settings]", app).onclick = showSettings;
  $("[data-account]", app).onclick = () => showAccount();
  $("[data-challenge]", app).onclick = e => challengeFriend(e.currentTarget);
  const nudge = $("[data-save-nudge]", app);
  if (nudge) nudge.onclick = () => showAccount("signup");
  $("[data-hero]", app).onclick = pickPortrait;
  const streak = $("[data-streak]", app);
  if (streak) streak.onclick = showStreak;
  if (!p.name) askName();
  else { maybeDaily(); announceTrophies(); }
}

// First visit: make an account, log in, or play as a guest.
function askName(then) {
  const m = modal(`<h2>Goober Cards 💨</h2><p>Every Goober drawn on this site is a card. Rip packs, build a deck, and humble your friends.</p>
    <div class="welcome-actions">
      <button class="btn primary big" data-signup>Make an account</button>
      <button class="btn blue" data-login>I have an account</button>
      <button class="btn ghost" data-guest>Play as guest</button>
    </div>
    <p class="muted" style="font-size:.9rem">No email needed. An account keeps your cards safe and lets you play on any device.</p>`, { dismissable: false });
  const done = async () => {
    if (then) { then(); return; }
    await account.econ.claimDaily();
    toast("4 free packs just dropped. 🎁", "good");
    renderHome();
    if (!profile().tutorialSeen) offerTutorial();
  };
  $("[data-signup]", m.el).onclick = () => { m.close(); showAccount("signup", { onDone: done, onCancel: () => askName(then) }); };
  $("[data-login]", m.el).onclick = () => { m.close(); showAccount("login", { onDone: () => { if (!profile().name) profile().name = account.currentUser()?.username || "Goober Fan"; if (then) then(); else renderHome(); }, onCancel: () => askName(then) }); };
  $("[data-guest]", m.el).onclick = () => { m.close(); askGuestName(done); };
}

function askGuestName(done) {
  const m = modal(`<h2>Guest mode</h2><p>What's your gamertag?</p><input type="text" maxlength="20" placeholder="Gamertag" data-name><div class="actions"><button class="btn primary" data-save>Let's cook</button></div>`, { dismissable: false });
  const input = $("[data-name]", m.el);
  setTimeout(() => input.focus(), 50);
  const save = () => {
    profile().name = input.value.trim().slice(0, 20) || "Goober Fan";
    store.saveProfile();
    m.close();
    done();
  };
  $("[data-save]", m.el).onclick = save;
  input.addEventListener("keydown", e => { if (e.key === "Enter") save(); });
}

function accountChipHTML() {
  const user = account.currentUser();
  return user
    ? `<button class="pill account-pill" data-account title="Account">👤 ${esc(user.username)} <span data-sync>☁️</span></button>`
    : `<button class="btn small pink" data-account>Log in</button>`;
}

// Log in / sign up / account screen.
// ------------------------------------------------------------------ friends
// Logged-in players stay connected while the game is open, so friends see them
// online and invites arrive instantly.
const friendBadge = { requests: 0 };
const tradeBadge = { incoming: 0 };

function syncPresence() {
  if (account.currentUser()) { startPresence(onFriendEvent); refreshFriendBadge(); }
  else { stopPresence(); friendBadge.requests = 0; tradeBadge.incoming = 0; }
}

async function refreshFriendBadge() {
  const [res, trades] = await Promise.all([friendsApi.list(), tradesApi.list()]);
  if (!res.ok) return;
  const before = friendBadge.requests + tradeBadge.incoming;
  friendBadge.requests = res.incoming.length;
  if (trades.ok) tradeBadge.incoming = trades.incoming.length;
  if (before !== friendBadge.requests + tradeBadge.incoming && location.hash.replace(/^#/, "").split("/")[0] === "home" && !match && !online) route();
}

function onFriendEvent(msg) {
  const name = esc(msg.from?.name || "A friend");
  if (msg.type === "invite") {
    sfx.turn();
    buzz([40, 30, 40]);
    if (match || online?.battle) { toast(`⚔️ ${msg.from?.name} invited you to battle. Finish this match first!`); return; }
    const m = modal(`<h2>⚔️ Invite!</h2><p><b>${name}</b> wants to battle you right now.</p>
      <div class="actions"><button class="btn" data-close>Nah</button><button class="btn primary" data-join-invite>Let's go</button></div>`);
    $("[data-join-invite]", m.el).onclick = () => {
      m.close();
      stopSearching();
      history.replaceState(null, "", "#online");
      renderOnline();
      joinOnline(msg.roomCode);
    };
    return;
  }
  if (msg.type === "trade-offer" || msg.type === "trade-accepted" || msg.type === "trade-declined") {
    const who = msg.from?.name || "A friend";
    if (msg.type === "trade-offer") { tradeBadge.incoming += 1; toast(`🔄 ${who} sent you a trade offer!`, "good"); sfx.turn(); }
    else if (msg.type === "trade-accepted") { toast(`🔄 ${who} accepted your trade! Check your Collection.`, "good"); sfx.coins(); }
    else toast(`🔄 ${who} said no to your trade.`);
    const refresh = msg.type === "trade-accepted" ? account.econ.refresh() : Promise.resolve();
    refresh.then(() => {
      const screen = location.hash.replace(/^#/, "").split("/")[0];
      if (match || online?.battle) return;
      if (screen === "trades" || screen === "home") route();
    });
    return;
  }
  if (msg.type === "friend-request") {
    toast(`👥 ${msg.from?.name} sent you a friend request!`, "good");
    friendBadge.requests += 1;
  } else if (msg.type === "friend-accepted") {
    toast(`👥 You and ${msg.from?.name} are friends now!`, "good");
  } else return;
  if ($("[data-friends-body]", app)) loadFriends();
  else if (location.hash.replace(/^#/, "").split("/")[0] === "home" && !match && !online) route();
}

let friendsTimer = null;

// ------------------------------------------------------------------ trades
// "2× Bonk, Cool Goober" for a list of card ids.
const cardNames = ids => {
  const counts = {};
  for (const id of ids) counts[id] = (counts[id] || 0) + 1;
  return Object.entries(counts).map(([id, n]) => `${n > 1 ? `${n}× ` : ""}${catalog[id]?.name || "Unknown card"}`).join(", ") || "nothing";
};
const miniCardsHTML = ids => ids.length
  ? `<div class="trade-cards">${ids.map(id => (catalog[id] ? `<div class="trade-mini">${cardHTML(catalog[id])}</div>` : "")).join("")}</div>`
  : `<div class="trade-nothing">Nothing (it's a gift)</div>`;

function tradeLoginHTML(what) {
  return `<div class="online-card" style="text-align:center">
    <b>🔄 ${what} needs a free Goober Cards account.</b>
    <p class="muted">Add friends, then swap cards with them. Every trade is checked by the server, so nobody can trick it.</p>
    <div class="row" style="justify-content:center"><button class="btn primary" data-trade-login>Log in</button><button class="btn pink" data-trade-signup>Make an account</button></div>
  </div>`;
}
function bindTradeLogin(again) {
  const open = mode => showAccount(mode, { onDone: again });
  $("[data-trade-login]", app).onclick = () => open("login");
  $("[data-trade-signup]", app).onclick = () => open("signup");
}

async function renderTrades() {
  if (!account.currentUser()) { app.innerHTML = `<div class="screen">${topbar("Trades")}${tradeLoginHTML("Trading")}</div>`; bindTradeLogin(renderTrades); return; }
  app.innerHTML = `<div class="screen">${topbar("Trades")}<div data-trades><div class="online-card"><div class="spinner" style="margin:auto"></div></div></div></div>`;
  const [res, friends] = await Promise.all([tradesApi.list(), friendsApi.list()]);
  const box = $("[data-trades]", app);
  if (!box) return;
  if (!res.ok) { box.innerHTML = `<div class="online-card"><p class="muted">${esc(res.error)}</p></div>`; return; }
  tradeBadge.incoming = res.incoming.length;
  const me = account.currentUser().id;
  const offer = (t, actions) => {
    const mine = t.from.id === me;
    const other = mine ? t.to.name : t.from.name;
    const get = mine ? t.want : t.give, give = mine ? t.give : t.want;
    return `<div class="trade-offer" data-trade-id="${esc(t.id)}">
      <div class="trade-head"><b>${mine ? `To ${esc(other)}` : `From ${esc(other)}`}</b><div class="row">${actions}</div></div>
      <div class="trade-sides">
        <div><span class="field-label">You get</span>${miniCardsHTML(get)}</div>
        <div class="trade-arrow">⇄</div>
        <div><span class="field-label">You give</span>${miniCardsHTML(give)}</div>
      </div>
    </div>`;
  };
  const statusLabel = t => ({ accepted: "✅ Traded", declined: "❌ Declined", cancelled: "↩️ Cancelled", failed: "⚠️ Cards were gone" })[t.status] || t.status;
  const friendList = friends.ok ? friends.friends : [];
  box.innerHTML = `
    <div class="online-card">
      <b>🔄 Start a trade</b>
      ${friendList.length
        ? `<div class="trade-friends">${friendList.map(f => `<a class="btn small" href="#trade/${esc(f.id)}"><span class="dot ${f.online ? "on" : ""}"></span>${esc(f.name)}</a>`).join("")}</div>`
        : `<p class="muted">You can trade with friends. <a href="#friends">Add some friends →</a></p>`}
      <small class="muted">Up to 5 cards each way. Offers last 7 days.</small>
    </div>
    <div class="online-card"><b>📨 Offers for you</b>${res.incoming.length ? res.incoming.map(t => offer(t, `<button class="btn small" data-decline-trade>No thanks</button><button class="btn small primary" data-accept-trade>Accept</button>`)).join("") : `<p class="muted">No offers right now.</p>`}</div>
    ${res.outgoing.length ? `<div class="online-card"><b>⏳ Waiting for them</b>${res.outgoing.map(t => offer(t, `<button class="btn small" data-cancel-trade>Cancel</button>`)).join("")}</div>` : ""}
    ${res.recent.length ? `<div class="online-card"><b>📜 Recent</b>${res.recent.map(t => `<div class="trade-recent"><span>${statusLabel(t)}</span><span>${t.from.id === me ? `You → ${esc(t.to.name)}` : `${esc(t.from.name)} → you`}: you got <b>${esc(cardNames(t.from.id === me ? t.want : t.give))}</b>, gave <b>${esc(cardNames(t.from.id === me ? t.give : t.want))}</b></span></div>`).join("")}</div>` : ""}`;
  const all = [...res.incoming, ...res.outgoing];
  box.addEventListener("click", async e => {
    const button = e.target.closest("button");
    const t = all.find(x => x.id === e.target.closest("[data-trade-id]")?.dataset.tradeId);
    if (!button || !t) return;
    if (button.hasAttribute("data-accept-trade")) {
      const inDecks = [...new Set(t.want)].filter(id => profile().decks.some(d => d.cards.includes(id)) && store.owned(id) - t.want.filter(x => x === id).length < profile().decks.reduce((m, d) => Math.max(m, d.cards.filter(x => x === id).length), 0));
      const ok = await confirmDialog("Accept this trade?", `You give ${t.from.name}: ${cardNames(t.want)}. You get: ${cardNames(t.give)}.${inDecks.length ? ` Heads up: ${cardNames(inDecks)} ${inDecks.length === 1 ? "is" : "are"} in one of your decks.` : ""}`, { yes: "Trade!" });
      if (!ok) return;
      button.disabled = true;
      const r = await tradesApi.accept(t.id);
      if (!r.ok) { toast(r.error, "bad"); sfx.error(); renderTrades(); return; }
      await account.econ.refresh();
      sfx.coins(); buzz([40, 30, 40]);
      toast(`🔄 Traded with ${t.from.name}! Your new cards are in your Collection.`, "good");
      renderTrades();
      return;
    }
    const act = button.hasAttribute("data-decline-trade") ? tradesApi.decline : button.hasAttribute("data-cancel-trade") ? tradesApi.cancel : null;
    if (!act) return;
    button.disabled = true;
    const r = await act(t.id);
    if (!r.ok) toast(r.error, "bad");
    renderTrades();
  });
}

// Pick cards to give and to ask for, then send the offer.
async function renderTradeBuilder(friendId) {
  if (!account.currentUser()) { app.innerHTML = `<div class="screen">${topbar("Trade", "#trades")}${tradeLoginHTML("Trading")}</div>`; bindTradeLogin(() => renderTradeBuilder(friendId)); return; }
  app.innerHTML = `<div class="screen">${topbar("Trade", "#trades")}<div class="online-card"><div class="spinner" style="margin:auto"></div></div></div>`;
  const res = await tradesApi.cardsOf(friendId || "");
  if (location.hash !== `#trade/${friendId}`) return;
  if (!res.ok) { app.innerHTML = `<div class="screen">${topbar("Trade", "#trades")}<div class="online-card"><p class="muted">${esc(res.error)}</p><a class="btn" href="#trades">Back to Trades</a></div></div>`; return; }
  const friend = res.friend, theirs = res.cards;
  const MAX = 5;
  const state = { give: [], want: [], tab: "mine", search: "" };
  const order = ids => ids.filter(id => catalog[id] && !catalog[id].token).sort((a, b) => RARITIES.indexOf(catalog[b].rarity) - RARITIES.indexOf(catalog[a].rarity) || catalog[a].name.localeCompare(catalog[b].name));
  const pool = () => state.tab === "mine"
    ? order(Object.keys(profile().cards).filter(id => store.owned(id) > 0)).map(id => [id, store.owned(id)])
    : order(Object.keys(theirs)).map(id => [id, theirs[id]]);
  const list = () => (state.tab === "mine" ? state.give : state.want);
  app.innerHTML = `<div class="screen trade-builder">
    ${topbar(`Trade with ${friend.name}`, "#trades")}
    <div class="trade-summary">
      <div class="tray" data-tray="give"></div>
      <div class="trade-arrow">⇄</div>
      <div class="tray" data-tray="want"></div>
    </div>
    <div class="row trade-send"><span class="muted" data-trade-hint></span><button class="btn primary" data-send-trade>Send offer</button></div>
    <div class="trade-tabs"><button class="btn small" data-tab="mine">Your cards</button><button class="btn small" data-tab="theirs">${esc(friend.name)}'s cards</button></div>
    <input type="search" data-trade-search placeholder="Search cards" autocomplete="off">
    <div class="card-grid trade-grid" data-trade-grid></div>
  </div>`;
  const draw = () => {
    for (const side of ["give", "want"]) {
      const ids = state[side];
      $(`[data-tray="${side}"]`, app).innerHTML = `<span class="field-label">${side === "give" ? "You give" : "You get"} <small>${ids.length}/${MAX}</small></span>
        ${ids.length ? `<div class="trade-cards">${ids.map((id, i) => `<button class="trade-mini" data-untake="${side}:${i}" aria-label="Remove ${esc(catalog[id].name)}">${cardHTML(catalog[id])}<span class="x">✕</span></button>`).join("")}</div>` : `<div class="trade-nothing">${side === "give" ? "Tap your cards below to add them" : `Tap ${esc(friend.name)}'s cards to ask for them`}</div>`}`;
    }
    $$("[data-tab]", app).forEach(b => b.classList.toggle("primary", b.dataset.tab === state.tab));
    const q = state.search.trim().toLowerCase();
    const cells = pool().filter(([id]) => !q || catalog[id].name.toLowerCase().includes(q));
    $("[data-trade-grid]", app).innerHTML = cells.length ? cells.map(([id, n]) => {
      const left = n - list().filter(x => x === id).length;
      return `<button class="grid-cell ${left ? "" : "maxed"}" data-take="${esc(id)}" ${left ? "" : "disabled"}>${cardHTML(catalog[id])}<span class="count">×${left}</span></button>`;
    }).join("") : `<div class="empty-note">${q ? "No cards match." : state.tab === "mine" ? "You don't have any cards yet." : `${esc(friend.name)} doesn't have any cards yet.`}</div>`;
    const total = state.give.length + state.want.length;
    $("[data-send-trade]", app).disabled = !total;
    $("[data-trade-hint]", app).textContent = !total ? "Pick at least one card." : !state.want.length ? "A gift! You get nothing back." : !state.give.length ? "You're asking for a gift." : "";
  };
  app.addEventListener("click", function onClick(e) {
    if (!$(".trade-builder", app)) { app.removeEventListener("click", onClick); return; }
    const take = e.target.closest("[data-take]")?.dataset.take;
    if (take) {
      if (list().length >= MAX) { toast(`Up to ${MAX} cards each way.`, "bad"); return; }
      list().push(take); sfx.play(); draw(); return;
    }
    const untake = e.target.closest("[data-untake]")?.dataset.untake;
    if (untake) { const [side, i] = untake.split(":"); state[side].splice(Number(i), 1); draw(); return; }
    const tab = e.target.closest("[data-tab]")?.dataset.tab;
    if (tab) { state.tab = tab; draw(); }
  });
  $("[data-trade-search]", app).addEventListener("input", e => { state.search = e.target.value; draw(); });
  $("[data-send-trade]", app).onclick = async e => {
    const ok = await confirmDialog(`Send to ${friend.name}?`, `You give: ${cardNames(state.give)}. You get: ${cardNames(state.want)}. Nothing moves until ${friend.name} accepts.`, { yes: "Send offer" });
    if (!ok) return;
    e.target.disabled = true;
    const r = await tradesApi.offer(friend.id, state.give, state.want);
    if (!r.ok) { toast(r.error, "bad"); sfx.error(); e.target.disabled = false; return; }
    toast(`🔄 Offer sent to ${friend.name}!`, "good");
    location.hash = "#trades";
  };
  draw();
}

function renderFriends() {
  clearInterval(friendsTimer);
  if (!account.currentUser()) {
    app.innerHTML = `<div class="screen">${topbar("Friends")}
      <div class="online-card" style="text-align:center">
        <b>👥 Friends need a free Goober Cards account.</b>
        <p class="muted">Add friends by username, see who's online, and invite them to battle.</p>
        <div class="row" style="justify-content:center"><button class="btn primary" data-friends-login>Log in</button><button class="btn pink" data-friends-signup>Make an account</button></div>
      </div></div>`;
    const open = mode => showAccount(mode, { onDone: () => { if (!profile().name) { profile().name = account.currentUser()?.username || "Goober Fan"; store.saveProfile(); } renderFriends(); } });
    $("[data-friends-login]", app).onclick = () => open("login");
    $("[data-friends-signup]", app).onclick = () => open("signup");
    return;
  }
  app.innerHTML = `<div class="screen">${topbar("Friends")}
    <form class="online-card friend-add" data-friend-add>
      <b>Add a friend</b>
      <div class="row"><input name="username" maxlength="20" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Their username" required><button class="btn blue" type="submit">Send</button></div>
      <small class="muted">Your username is <b>${esc(account.currentUser().username)}</b>. Tell your friends!</small>
    </form>
    <div data-friends-body><div class="online-card"><div class="spinner" style="margin:auto"></div></div></div>
    ${account.currentUser().admin ? `<div class="online-card admin-players"><b>🛡️ All players <span class="muted" data-admin-count></span></b><input type="search" data-admin-search placeholder="Search usernames" autocomplete="off" autocapitalize="off" spellcheck="false"><div data-admin-list><div class="spinner" style="margin:auto"></div></div></div>` : ""}
  </div>`;
  const adminSearch = $("[data-admin-search]", app);
  if (adminSearch) adminSearch.addEventListener("input", renderAdminPlayers);
  const form = $("[data-friend-add]", app);
  form.addEventListener("submit", async e => {
    e.preventDefault();
    const button = form.querySelector("button");
    button.disabled = true;
    const res = await friendsApi.request(form.username.value.trim());
    button.disabled = false;
    if (!res.ok) { toast(res.error, "bad"); sfx.error(); return; }
    toast(res.friends ? `You and ${res.name || "them"} are friends now!` : `Friend request sent to ${res.name}!`, "good");
    form.reset();
    loadFriends();
  });
  $("[data-friends-body]", app).addEventListener("click", onFriendsClick);
  loadFriends();
  loadAdminPlayers();
  friendsTimer = setInterval(() => { if ($("[data-friends-body]", app)) { loadFriends(); loadAdminPlayers(); } else clearInterval(friendsTimer); }, 10000);
}

let adminPlayers = null;

async function loadAdminPlayers() {
  if (!account.currentUser()?.admin || !$("[data-admin-list]", app)) return;
  const res = await friendsApi.all();
  if (!$("[data-admin-list]", app)) return;
  if (!res.ok) { $("[data-admin-list]", app).innerHTML = `<p class="muted">${esc(res.error)}</p>`; return; }
  adminPlayers = res;
  renderAdminPlayers();
}

function timeAgo(when) {
  const t = Date.parse(String(when).replace(" ", "T") + (String(when).includes("Z") ? "" : "Z"));
  if (!t) return "never";
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 2) return "just now";
  if (mins < 60) return `${mins}m ago`;
  if (mins < 60 * 48) return `${Math.round(mins / 60)}h ago`;
  return `${Math.round(mins / 1440)}d ago`;
}

function renderAdminPlayers() {
  const list = $("[data-admin-list]", app);
  if (!list || !adminPlayers) return;
  const q = ($("[data-admin-search]", app)?.value || "").trim().toLowerCase();
  const shown = adminPlayers.players.filter(p => !q || p.name.toLowerCase().includes(q));
  $("[data-admin-count]", app).textContent = `${adminPlayers.onlineCount} online · ${adminPlayers.total} registered`;
  list.innerHTML = shown.length ? shown.slice(0, 300).map(p => `<div class="friend-row"><span class="dot ${p.online ? "on" : ""}"></span><div><b>${esc(p.name)}</b><small>${p.online ? esc(STATUS_LABEL[p.status] || "Online") : `Last active ${timeAgo(p.lastActive)}`} · joined ${esc(String(p.joined).slice(0, 10))}</small></div></div>`).join("")
    + (shown.length > 300 ? `<p class="muted">Showing 300 of ${shown.length}. Search to narrow it down.</p>` : "")
    : `<p class="muted">No players match.</p>`;
}

let friendsData = null;

async function loadFriends() {
  const res = await friendsApi.list();
  const body = $("[data-friends-body]", app);
  if (!body) return;
  if (!res.ok) { body.innerHTML = `<div class="online-card"><p class="muted">${esc(res.error)}</p></div>`; return; }
  friendsData = res;
  friendBadge.requests = res.incoming.length;
  const onlineCount = res.friends.filter(f => f.online).length;
  const row = (f, actions, sub) => `<div class="friend-row" data-friend="${esc(f.id)}"><span class="dot ${f.online ? "on" : ""}"></span><div><b>${esc(f.name)}</b><small>${sub}</small></div><div class="friend-actions">${actions}</div></div>`;
  body.innerHTML = `
    ${res.incoming.length ? `<div class="online-card"><b>📨 Friend requests</b>${res.incoming.map(f => row({ ...f, online: false }, `<button class="btn small primary" data-accept>Accept</button><button class="btn small" data-decline>✕</button>`, "wants to be friends")).join("")}</div>` : ""}
    <div class="online-card">
      <b>👥 Friends <span class="muted">${res.friends.length ? `${onlineCount} online` : ""}</span></b>
      ${res.friends.length ? res.friends.map(f => row(f, [
        f.online && !["playing", "watching"].includes(f.status) ? `<button class="btn small pink" data-invite>⚔️ Invite</button>` : "",
        f.roomCode && ["playing", "watching"].includes(f.status) ? `<button class="btn small blue" data-watch-friend="${esc(f.roomCode)}">👀 Watch</button>` : "",
        `<a class="btn small" href="#trade/${esc(f.id)}">🔄 Trade</a>`,
        `<button class="btn small ghost" data-remove aria-label="Remove friend">⋯</button>`
      ].join(""), STATUS_LABEL[f.status] || "Offline")).join("") : `<p class="muted">No friends yet. Add someone by their username above.</p>`}
    </div>
    ${res.outgoing.length ? `<div class="online-card"><b>⏳ Sent requests</b>${res.outgoing.map(f => row({ ...f, online: false }, `<button class="btn small" data-cancel-request>Cancel</button>`, "waiting for them to accept")).join("")}</div>` : ""}`;
}

async function onFriendsClick(e) {
  const rowEl = e.target.closest("[data-friend]");
  if (!rowEl || !friendsData) return;
  const id = rowEl.dataset.friend;
  const friend = [...friendsData.friends, ...friendsData.incoming, ...friendsData.outgoing].find(f => f.id === id);
  const button = e.target.closest("button");
  if (!button || !friend) return;
  const act = async (fn, ok) => {
    button.disabled = true;
    const res = await fn(id);
    if (!res.ok) { toast(res.error, "bad"); sfx.error(); button.disabled = false; return; }
    if (ok) toast(ok, "good");
    loadFriends();
  };
  if (button.hasAttribute("data-accept")) return act(friendsApi.accept, `You and ${friend.name} are friends now!`);
  if (button.hasAttribute("data-decline")) return act(friendsApi.decline);
  if (button.hasAttribute("data-cancel-request")) return act(friendsApi.cancel);
  if (button.hasAttribute("data-remove")) {
    if (await confirmDialog(`Remove ${friend.name}?`, "You'll stop seeing each other in your friends lists.", { yes: "Remove", danger: true })) act(friendsApi.remove);
    return;
  }
  if (button.dataset.watchFriend) { history.replaceState(null, "", `#watch/${button.dataset.watchFriend}`); renderOnline("", button.dataset.watchFriend); return; }
  if (button.hasAttribute("data-invite")) inviteFriend(friend, button);
}

// Make a private room, sit in it, and ping the friend: they get a Join pop-up.
async function inviteFriend(friend, button) {
  if (button) button.disabled = true;
  let roomCode;
  try { ({ roomCode } = await createRoom()); }
  catch (error) { toast(error.message, "bad"); if (button) button.disabled = false; return; }
  clearInterval(friendsTimer);
  history.replaceState(null, "", "#online");
  renderOnline();
  joinOnline(roomCode, { challenge: true });
  const res = await friendsApi.invite(friend.id, roomCode);
  if (res.ok) toast(`⚔️ Invite sent to ${friend.name}!`, "good");
  else toast(res.offline ? `${friend.name} just went offline. Send them the link instead.` : res.error, "bad");
}

// ------------------------------------------------------------------ draw a goober
// Upload right here (not on the main site), so it works inside the installed app too,
// which keeps its own login separate from the browser's.
function renderDraw() {
  const user = account.currentUser();
  if (!user) {
    app.innerHTML = `<div class="screen">${topbar("Draw a Goober")}
      <div class="online-card" style="text-align:center">
        <b>✏️ Adding a Goober needs a free Goober Cards account.</b>
        <p class="muted">No email needed. Once the auto-mod approves your drawing it becomes a card, and you can craft it at ${Math.round(CREATOR_DISCOUNT * 100)}% off.</p>
        <div class="row" style="justify-content:center"><button class="btn primary" data-draw-login>Log in</button><button class="btn pink" data-draw-signup>Make an account</button></div>
      </div></div>`;
    const open = mode => showAccount(mode, { onDone: () => { if (!profile().name) { profile().name = account.currentUser()?.username || "Goober Fan"; store.saveProfile(); } renderDraw(); } });
    $("[data-draw-login]", app).onclick = () => open("login");
    $("[data-draw-signup]", app).onclick = () => open("signup");
    return;
  }
  app.innerHTML = `<div class="screen">${topbar("Draw a Goober")}
    <p class="muted">Uploading as <b>${esc(user.username)}</b>. Keep it funny, not gross-gross: no swearing, nothing inappropriate, no real people's photos or personal info. The auto-mod checks every upload.</p>
    <form class="online-card draw-form" data-draw>
      <label>Goober name<input type="text" name="name" maxlength="80" required placeholder="Wizard Goober"></label>
      <label>Category<select name="category">${CATEGORIES.map(c => `<option value="${c}">${CATEGORY_STYLE[c]?.icon || ""} ${c[0].toUpperCase() + c.slice(1)}</option>`).join("")}</select></label>
      <label>Description<textarea name="description" maxlength="280" required placeholder="A loaf-shaped Goober with suspicious magical powers."></textarea></label>
      <label>Drawing<input type="file" name="image" accept="image/png,image/jpeg,image/webp,image/gif" required></label>
      <div class="draw-preview" data-preview>Your drawing shows up here</div>
      <button class="btn big primary" type="submit">Upload Goober</button>
      <p class="draw-status" data-draw-status></p>
    </form>
    <div data-draw-result></div>
  </div>`;
  const form = $("[data-draw]", app), status = $("[data-draw-status]", app), preview = $("[data-preview]", app);
  // Trim the drawing as soon as it's picked, and preview exactly what gets uploaded.
  let prepared = null;
  form.image.addEventListener("change", async () => {
    const file = form.image.files[0];
    prepared = null;
    if (!file) { preview.textContent = "Your drawing shows up here"; return; }
    preview.textContent = "Getting your drawing ready…";
    const ready = prepareDrawing(file);
    prepared = ready;
    const out = await ready;
    if (prepared !== ready) return;
    preview.innerHTML = `<img src="${URL.createObjectURL(out)}" alt="Your drawing">`;
  });
  form.addEventListener("submit", async e => {
    e.preventDefault();
    const file = form.image.files[0];
    const name = form.name.value.trim(), description = form.description.value.trim();
    if (!file || !file.type.startsWith("image/")) { status.textContent = "Pick an image of your drawing first."; return; }
    if (!name || !description) { status.textContent = "Give your Goober a name and a description."; return; }
    const submit = form.querySelector("[type=submit]");
    submit.disabled = true;
    status.textContent = "Getting your Goober ready…";
    const body = new FormData();
    body.append("name", name);
    body.append("category", form.category.value);
    body.append("description", description);
    body.append("image", await (prepared || prepareDrawing(file)));
    status.textContent = "Uploading… the auto-mod is taking a look.";
    let res, result;
    try {
      res = await fetch("/api/goobers", { method: "POST", headers: { authorization: `Bearer ${account.sessionToken()}` }, body, cache: "no-store" });
      result = await res.json().catch(() => ({}));
    } catch {
      status.textContent = "Couldn't reach the server. Check your connection and try again.";
      submit.disabled = false;
      return;
    }
    submit.disabled = false;
    if (res.status === 401) {
      status.textContent = "Your login expired. Log in again, then hit Upload.";
      showAccount("login", { onDone: () => { status.textContent = "Logged back in. Hit Upload again."; } });
      return;
    }
    if (!res.ok) {
      status.textContent = result.moderation === "blocked" ? `🚫 Auto-mod said no: ${result.reason || "that Goober isn't allowed"}. Try a different drawing or description.` : result.error || "Upload failed.";
      sfx.error();
      return;
    }
    form.reset();
    prepared = null;
    preview.textContent = "Your drawing shows up here";
    status.textContent = "";
    await account.econ.refresh?.();
    showDrawResult(result);
  });
}

// After an upload: the card isn't given away. Show it, with the creator price to craft it.
async function showDrawResult(result) {
  const box = $("[data-draw-result]", app);
  if (!box) return;
  const price = result.card ? `${COIN}${result.card.creatorCost}` : "";
  if (result.moderation !== "approved") {
    box.innerHTML = `<div class="online-card" style="text-align:center"><b>⏳ ${esc(result.name)} is waiting for a mod.</b><p class="muted">Once it's approved it becomes a card. Craft it from your Collection at the creator price${price ? ` (${price})` : ""}, or pull it from packs.</p></div>`;
    return;
  }
  sfx.shiny();
  await refreshCatalog({ rerender: false });
  if (!box.isConnected) return;
  const card = catalog[result.card?.id];
  if (!card) {
    box.innerHTML = `<div class="online-card" style="text-align:center"><b>✅ ${esc(result.name)} is live!</b><p class="muted">Its card shows up in your Collection in a moment. Craft it there at the creator price${price ? ` (${price})` : ""}.</p></div>`;
    return;
  }
  const cost = craftCostFor(profile(), card);
  box.innerHTML = `<div class="online-card draw-result">
    <b>✅ ${esc(card.name)} is a card now!</b>
    <div class="draw-card">${cardHTML(card)}</div>
    <p class="muted">It's a <b>${RARITY_LABEL[card.rarity]}</b>. Uploading doesn't give you the card, but you get the creator price: ${Math.round(CREATOR_DISCOUNT * 100)}% off crafting. Or try your luck in a Gallery Pack.</p>
    <div class="row" style="justify-content:center">${store.owned(card.id) < MAX_COPIES[card.rarity] ? `<button class="btn primary" data-draw-craft>🔨 Craft it (${COIN}${cost})</button>` : ""}<a class="btn" href="#packs">🎁 Packs</a></div>
  </div>`;
  const craft = $("[data-draw-craft]", box);
  if (craft) craft.onclick = async () => {
    craft.disabled = true;
    const res = await account.econ.craftCard(card.id, catalog);
    craft.disabled = false;
    if (!res.ok) { toast(res.error, "bad"); sfx.error(); return; }
    sfx.flip(card.rarity);
    toast(`Crafted ${card.name}!`, "good");
    showDrawResult(result);
  };
}

// Links from the main site (#login/upload, #signup/upload): log in here, then go back.
function renderAuthLink(mode, next) {
  const back = next === "upload" ? "/#upload" : null;
  const leave = () => { if (back) location.href = back; else { history.replaceState(null, "", "#home"); route(); } };
  if (account.currentUser()) { leave(); return; }
  app.innerHTML = `<div class="screen">${topbar(mode === "signup" ? "Sign up" : "Log in")}
    <div class="online-card" style="text-align:center">
      <b>${back ? "✏️ Adding Goobers to the site needs a free Goober Cards account." : "Log in to save your cards on any device."}</b>
      <p class="muted">No email needed. Your uploads become cards you can collect and play.</p>
      <div class="row" style="justify-content:center"><button class="btn primary" data-open-auth>${mode === "signup" ? "Make an account" : "Log in"}</button>${back ? `<a class="btn" href="${back}">Back to the site</a>` : ""}</div>
    </div></div>`;
  const open = () => showAccount(mode, {
    onDone: () => {
      if (!profile().name) { profile().name = account.currentUser()?.username || "Goober Fan"; store.saveProfile(); }
      leave();
    }
  });
  $("[data-open-auth]", app).onclick = open;
  open();
}

function showAccount(mode = "login", { onDone, onCancel } = {}) {
  const user = account.currentUser();
  if (user) {
    const m = modal(`<h2>👤 ${esc(user.username)}</h2>
      <p>You're logged in. Your cards, coins, and decks save to your account automatically, so you can log in on any phone or tablet.</p>
      <div class="actions"><button class="btn danger" data-logout>Log out</button><button class="btn primary" data-close>Done</button></div>`);
    $("[data-logout]", m.el).onclick = async () => {
      if (!(await confirmDialog("Log out?", "Your progress is saved to your account. This device will go back to a fresh guest.", { yes: "Log out" }))) return;
      m.close();
      await account.logout();
      syncPresence();
      toast("Logged out. See you soon.", "good");
      location.hash = "#home";
      route();
    };
    return;
  }
  const signingUp = mode === "signup";
  let finished = false;
  const m = modal(`<form class="auth-form" data-auth>
      <div class="tabs"><button type="button" class="${signingUp ? "" : "on"}" data-mode="login">Log in</button><button type="button" class="${signingUp ? "on" : ""}" data-mode="signup">Sign up</button></div>
      <label>Username<input type="text" name="username" maxlength="20" autocomplete="username" autocapitalize="off" spellcheck="false" required placeholder="3-20 letters, numbers, _"></label>
      <label>Password<input type="password" name="password" maxlength="200" autocomplete="${signingUp ? "new-password" : "current-password"}" required placeholder="At least 6 characters"></label>
      ${signingUp ? `<label>Password again<input type="password" name="password2" maxlength="200" autocomplete="new-password" required></label>
      <p class="muted" style="font-size:.9rem">No email, so write your password down somewhere safe. ${store.hasProgress() ? "Your current cards and coins move into the new account." : ""}</p>` : `<p class="muted" style="font-size:.9rem">Logging in loads your account's cards onto this device.</p>`}
      <p class="auth-error" data-error hidden></p>
      <div class="actions"><button type="button" class="btn" data-cancel>Cancel</button><button type="submit" class="btn primary">${signingUp ? "Create account" : "Log in"}</button></div>
    </form>`, { onClose: () => { if (!finished) onCancel?.(); } });
  const form = $("[data-auth]", m.el);
  setTimeout(() => form.username.focus(), 50);
  $$("[data-mode]", m.el).forEach(b => b.onclick = () => { finished = true; m.close(); showAccount(b.dataset.mode, { onDone, onCancel }); });
  $("[data-cancel]", m.el).onclick = () => m.close();
  form.addEventListener("submit", async e => {
    e.preventDefault();
    const err = $("[data-error]", m.el);
    const submit = form.querySelector("[type=submit]");
    const username = form.username.value.trim(), password = form.password.value;
    if (signingUp && password !== form.password2.value) { err.hidden = false; err.textContent = "Those passwords don't match."; return; }
    submit.disabled = true;
    err.hidden = true;
    try {
      const u = signingUp ? await account.signup(username, password) : await account.login(username, password);
      finished = true;
      m.close();
      sfx.coins();
      toast(signingUp ? `Account made. Welcome, ${u.username}! ☁️` : `Welcome back, ${u.username}!`, "good");
      syncPresence();
      if (onDone) onDone(); else route();
    } catch (error) {
      err.hidden = false;
      err.textContent = error.message || "Something went wrong.";
      submit.disabled = false;
      sfx.error();
    }
  });
}

// --- Daily streak (logged-in players; the server keeps count in UTC days) -------
const rewardLabel = b => [`🎁 ${1 + b.packs} pack${b.packs ? "s" : ""}`, b.coins ? `${COIN}${b.coins}` : ""].filter(Boolean).join(" + ");

// Hours until the next UTC day starts (when the next daily drop unlocks).
function hoursToNextDay() {
  const now = new Date();
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 3600000));
}

// The 7 days of the current cycle: done, today, and what's coming.
function streakTrackHTML(count, claimedToday = true) {
  const at = count > 0 ? ((count - 1) % STREAK_BONUS.length) + 1 : 0;
  const cycleStart = count > 0 ? count - at : 0;
  return `<div class="streak-track">${STREAK_BONUS.map((b, i) => {
    const day = i + 1;
    const state = day < at || (day === at && claimedToday) ? "done" : day === at || (!claimedToday && day === at + 1) ? "today" : "";
    return `<div class="streak-day ${state} ${day === STREAK_BONUS.length ? "big" : ""}"><small>Day ${cycleStart + day}</small><span>${state === "done" ? "✅" : b.packs ? "🎁" : b.coins ? "🪙" : "📦"}</span><em>${[b.packs ? "+🎁" : "", b.coins ? `+${b.coins}` : ""].filter(Boolean).join("<br>") || "🎁"}</em></div>`;
  }).join("")}</div>`;
}

function streakStripHTML(p) {
  const s = streakOn(p, utcDay());
  const next = streakBonus(s.claimedToday ? s.count + 1 : s.count + 1);
  const line = s.claimedToday
    ? `Next drop in ${hoursToNextDay()}h: <b>${rewardLabel(next)}</b>. Miss a day and it resets.`
    : `Your daily drop is ready.`;
  return `<button class="streak-strip" data-streak>
    <span class="flame">🔥</span>
    <span class="txt"><b>${s.count ? `${s.count}-day streak` : "Start a daily streak"}</b><small>${line}</small></span>
    <span class="best">Best<br><b>${s.best}</b></span>
  </button>`;
}

function showStreak() {
  const s = streakOn(profile(), utcDay());
  modal(`<div style="text-align:center"><div style="font-size:3.4rem">🔥</div><h2>${s.count ? `${s.count}-Day Streak` : "Daily Streak"}</h2>
    <p>Grab your free daily drop every day to grow your streak. Each day of the week adds a bonus, and day 7 is the big one. Miss a day and it starts again at day 1.</p>
    ${streakTrackHTML(s.count, s.claimedToday)}
    <p class="muted">${s.claimedToday ? `Next drop in ${hoursToNextDay()}h.` : "Today's drop is waiting."} Best streak: ${s.best} day${s.best === 1 ? "" : "s"}.</p>
    <div class="actions" style="justify-content:center"><button class="btn primary" data-close>Nice</button></div></div>`);
}

// The claimed gift stays until its pop-up is closed: a screen refresh right after
// loading (e.g. when the login check finishes) would otherwise wipe it unseen.
let dailyGift = null, dailyClaiming = false;
async function maybeDaily() {
  if (!dailyGift && !dailyClaiming && !(account.currentUser() && streakOn(profile(), utcDay()).claimedToday)) {
    dailyClaiming = true;
    try { dailyGift = await account.econ.claimDaily(); } finally { dailyClaiming = false; }
    if (dailyGift) sfx.coins();
  }
  const gift = dailyGift;
  if (!gift || gift.popup?.isConnected || !location.hash.match(/^(#home)?$/)) return;
  const done = () => { dailyGift = null; renderHome(); };
  if (!gift.streak) {
    // Guests: just the pack (streaks need an account so they can't be faked).
    gift.popup = modal(`<div style="text-align:center"><div style="font-size:4rem">🎁</div><h2>Daily Drop</h2><p>Free Goober Pack. Come back tomorrow for another one.</p><p class="muted">🔥 Log in to build a daily streak for bonus coins and packs.</p><div class="actions" style="justify-content:center"><button class="btn" data-close>Later</button><a class="btn primary" href="#packs" data-close>Rip it</a></div></div>`, { onClose: done }).el;
    return;
  }
  const b = streakBonus(gift.streak);
  const title = gift.streak === 1 ? "Daily Drop" : `🔥 ${gift.streak}-Day Streak!`;
  const lost = gift.lost ? `<p class="muted">Your ${gift.lost}-day streak ended. Back to day 1. Don't miss tomorrow.</p>` : "";
  gift.popup = modal(`<div style="text-align:center"><div style="font-size:4rem">${gift.streak % 7 === 0 ? "🏆" : "🎁"}</div><h2>${title}</h2>
    <p>Today: <b>${rewardLabel(b)}</b>${gift.streak % 7 === 0 ? ". Big day!" : "."}</p>
    ${lost}
    ${streakTrackHTML(gift.streak)}
    <p class="muted">Come back tomorrow for <b>${rewardLabel(streakBonus(gift.streak + 1))}</b>.</p>
    <div class="actions" style="justify-content:center"><button class="btn" data-close>Later</button><a class="btn primary" href="#packs" data-close>Rip it</a></div></div>`, { onClose: done }).el;
}

function showSettings() {
  const p = profile();
  const user = account.currentUser();
  const m = modal(`<h2>Settings</h2>
    <p><b>${user ? "Username" : "Gamertag"}</b></p><input type="text" maxlength="20" value="${esc(user ? user.username : p.name)}" data-name ${user ? "readonly" : ""}>
    <div class="row" style="margin-top:14px">
      <button class="btn small" data-sound>${p.settings.sound ? "🔊 Sound on" : "🔇 Sound off"}</button>
      <button class="btn small" data-haptics>${p.settings.haptics ? "📳 Buzz on" : "📴 Buzz off"}</button>
    </div>
    <p class="muted">${user ? "☁️ Your cards, coins, and decks save to your account." : "Guest mode: your cards live in this browser only. Make an account to keep them safe."}</p>
    ${user ? "" : `<button class="btn small pink" data-make-account>☁️ Make an account</button>`}
    <div class="actions"><button class="btn danger" data-reset>Reset progress</button><button class="btn primary" data-close>Done</button></div>`, {
    onClose: () => { if (!user) p.name = $("[data-name]", m.el).value.trim().slice(0, 20) || p.name; store.saveProfile(); renderHome(); }
  });
  const make = $("[data-make-account]", m.el);
  if (make) make.onclick = () => { m.close(); showAccount("signup"); };
  $("[data-sound]", m.el).onclick = e => { e.target.textContent = toggleSound() ? "🔊 Sound on" : "🔇 Sound off"; };
  $("[data-haptics]", m.el).onclick = e => { p.settings.haptics = !p.settings.haptics; store.saveProfile(); e.target.textContent = p.settings.haptics ? "📳 Buzz on" : "📴 Buzz off"; };
  $("[data-reset]", m.el).onclick = async () => {
    const warning = user ? "All cards, coins, and decks on your account will be erased. This can't be undone." : "All cards, coins, and decks on this device will be erased.";
    if (!(await confirmDialog("Reset everything?", warning, { yes: "Erase", danger: true }))) return;
    const fresh = store.resetProfile();
    if (user) { fresh.name = user.username; store.saveProfile(); await account.flush(); }
    location.hash = "";
    location.reload();
  };
}

function toggleSound() {
  const p = profile();
  p.settings.sound = !p.settings.sound;
  setSoundEnabled(p.settings.sound);
  store.saveProfile();
  return p.settings.sound;
}

function pickPortrait() {
  const options = playerCardIds(catalog, store.owned).map(id => catalog[id]).filter(c => c.type === "minion" && c.art?.image && store.owned(c.id) > 0);
  const current = profile().hero || "original-goober";
  const m = modal(`<h2>Pick your portrait</h2><p>Any Goober you own can be your hero.</p>
    <div class="card-grid" style="grid-template-columns:repeat(auto-fill,minmax(80px,1fr))">${options.map(c => `<button class="grid-cell" data-pick="${esc(c.id)}" style="border-radius:50%;overflow:hidden;aspect-ratio:1;border:4px solid ${c.id === current ? "#ffd34d" : "#1f1f1f"};background:#fff url('${esc(c.art.image)}') center/cover"><span style="position:absolute;left:0;right:0;bottom:0;background:rgba(0,0,0,.6);color:#fff;font-size:.7rem;font-weight:800;padding:2px">${esc(c.name)}</span></button>`).join("") || "<p>Open some packs to unlock portraits!</p>"}</div>
    <div class="actions"><button class="btn primary" data-close>Done</button></div>`);
  m.el.addEventListener("click", e => {
    const id = e.target.closest("[data-pick]")?.dataset.pick;
    if (!id) return;
    profile().hero = id;
    store.saveProfile();
    toast(`${catalog[id].name} is your hero now!`, "good");
    m.close();
  });
}

function offerTutorial() {
  profile().tutorialSeen = true;
  store.saveProfile();
  const m = modal(`<h2>New here?</h2><p>Play a quick guided match. It shows you every button and ability in a few turns.</p>
    <div class="actions"><button class="btn" data-skip>Just the rules</button><button class="btn primary" data-go>▶ Tutorial</button></div>`);
  $("[data-go]", m.el).onclick = () => { m.close(); startTutorial(); };
  $("[data-skip]", m.el).onclick = () => { m.close(); showRules(); };
}

function startTutorial() {
  document.querySelectorAll(".modal").forEach(el => el.remove());
  if (match || online) return;
  history.pushState(null, "", "#battle");
  setPresence("solo");
  match = new TutorialMatch({
    catalog, state: createTutorialState(profile().name),
    heroArt: [heroArt(profile().hero), "/assets/lil-goober.jpg"],
    showRules, toggleSound, soundOn: () => profile().settings.sound,
    onExit: () => exitMatch(),
    onEnd: ({ won }) => {
      profile().tutorialDone = true;
      store.saveProfile();
      if (won) confetti();
      const m = modal(`<div class="result ${won ? "win" : "lose"}"><h2>${won ? "Tutorial done! 🎓" : "Close one."}</h2>
        <p>${won ? "You know the basics. Now go farm some aura." : "That's the tutorial. Try it again, or jump into a real match."}</p>
        <div class="actions" style="justify-content:center"><button class="btn" data-home>Home</button>${won ? "" : `<button class="btn" data-again>Try again</button>`}<button class="btn primary" data-play>▶ Play for real</button></div></div>`, { dismissable: false });
      $("[data-home]", m.el).onclick = () => { m.close(); exitMatch(); };
      const again = $("[data-again]", m.el);
      if (again) again.onclick = () => { m.close(); exitMatch(false); startTutorial(); };
      $("[data-play]", m.el).onclick = () => { m.close(); exitMatch(false); history.replaceState(null, "", "#solo"); route(); };
    }
  });
}

export function showRules() {
  profile().tutorialSeen = true;
  store.saveProfile();
  const rules = modal(`<div class="rules">
    <h2>How to Play</h2>
    ${match || online ? "" : `<button class="btn primary" data-tutorial style="width:100%;margin-bottom:10px">▶ Play the guided tutorial</button>`}
    <p>Take your opponent's hero from <b>${STARTING_HP}</b> Health to 0. Take turns playing cards and bonking with your Goobers. That's it. That's the game.</p>
    <h3>✨ Aura</h3>
    <ul><li>Cards cost Aura (the number in the top-left).</li><li>You get 2 Aura on your first turn, +1 each turn after, up to 10. It refills every turn.</li><li>Whoever goes second gets <b>Bonus Aura</b>: one free extra Aura, once.</li><li>At the start, you can swap up to 4 cards from your starting hand.</li><li>Tap any card to read it, even ones you can\'t afford yet.</li></ul>
    <h3>🐶 Goobers (minions)</h3>
    <ul><li>Tap a card, then tap the table to play it (or drag it up).</li><li>New Goobers need a turn before they can attack (unless they have Speedrun).</li><li>Tap one of your glowing Goobers, then tap an enemy to attack. Or drag an arrow!</li><li>When Goobers fight, both deal their Attack (yellow) to each other's Health (red).</li><li>Up to ${BOARD_LIMIT} Goobers fit on your side of the table.</li></ul>
    <h3>⚡ Spells</h3>
    <ul><li>One-time effects. Some need you to pick a target.</li></ul>
    <h3>💨 Hero power</h3>
    <ul><li>Once per turn, tap the button next to your hero to use it. Each deck picks its flavor in My Decks:</li>${Object.values(HERO_POWERS).map(hp => `<li>${hp.icon} <b>${esc(hp.name)}</b> (${hp.cost} Aura, ${hp.role}): ${esc(hp.text)}</li>`).join("")}</ul>
    <h3>✨ Keywords</h3>
    <ul>${Object.values(KEYWORDS).map(k => `<li>${k.icon} <b>${k.label}:</b> ${k.text}</li>`).join("")}
    <li>📣 <b>Entrance:</b> Happens when you play it.</li><li>☠️ <b>Last Words:</b> Happens when it gets knocked out.</li>${Object.values(STATUS).map(s => `<li>${s.icon} <b>${s.label}:</b> ${s.text}</li>`).join("")}</ul>
    <h3>🏆 Ranked</h3>
    <ul><li>Find a Match is ranked when both players are logged in. Friend rooms and rematches aren't.</li><li>Win: +${RANK_POINTS.win} Rank Points, plus a streak bonus from your 3rd win in a row. Loss: -${RANK_POINTS.loss}.</li><li>Climb ${RANK_TIERS.map(t => `${t.icon} ${t.name}`).join(" → ")}. Once you reach a tier you can't drop out of it.</li></ul>
    <h3>🎁 Collecting</h3>
    <ul><li>Win games to earn coins. Rip packs. Pull rare and ✨shiny✨ Goobers.</li><li>Every Goober uploaded to the site becomes a card with its own stats and rarity. Upload one and you can craft its card at ${Math.round(CREATOR_DISCOUNT * 100)}% off (or pull it from packs).</li><li>Decks have exactly ${DECK_SIZE} cards: max 2 copies of a card (1 for Legendaries).</li><li>Press and hold any card to read it up close.</li></ul>
    <div class="actions"><button class="btn primary" data-close>Bet</button></div></div>`);
  const tut = $("[data-tutorial]", rules.el);
  if (tut) tut.onclick = () => { rules.close(); startTutorial(); };
}

// ------------------------------------------------------------------ deck picker
function deckPickerHTML(selectedId) {
  const decks = store.getDecks();
  if (!decks.length) return `<p class="muted">You'll use an auto-built Starter Deck. Build your own in <a href="#decks" style="color:var(--yellow)">My Decks</a>.</p>`;
  return `<div class="deck-pick">${decks.map(d => {
    const bad = store.deckProblems(d, catalog).length > 0;
    return `<button class="deck-chip ${d.id === selectedId ? "selected" : ""}" data-deck="${esc(d.id)}"><b>${esc(d.name)}</b><small>${bad ? "⚠️ Needs fixing" : `${d.cards.length} cards`}</small></button>`;
  }).join("")}</div>`;
}

function bindDeckPicker(root, onPick) {
  root.addEventListener("click", e => {
    const id = e.target.closest("[data-deck]")?.dataset.deck;
    if (!id) return;
    const deck = store.getDeck(id);
    if (store.deckProblems(deck, catalog).length) { toast("That deck needs fixing first.", "bad"); go(`#deck/${id}`); return; }
    profile().activeDeck = id;
    store.saveProfile();
    onPick?.(id);
  });
}

// ------------------------------------------------------------------ solo
const AI_ART = { sleepy: "/assets/lil-goober.jpg", pup: "/assets/Party Goober.jpg", goodboy: "/assets/cowboy-goober.jpg", biggoober: "/assets/spider-goober.jpg" };

function renderSolo() {
  const level = view.solo.level;
  app.innerHTML = `<div class="screen">
    ${topbar("Solo Battle")}
    <span class="field-label">Pick your opponent</span>
    <div class="choice-list four">${Object.entries(AI_LEVELS).map(([key, l]) => `
      <button class="choice ${key === level ? "selected" : ""}" data-level="${key}"><img src="${AI_ART[key]}" alt=""><div><b>${l.name}</b><small>${l.blurb}</small><br><small>${COIN}Win: +${l.reward}</small></div></button>`).join("")}
    </div>
    <span class="field-label">Your deck</span>
    ${deckPickerHTML(profile().activeDeck)}
    <div class="sticky-go"><button class="btn big primary" data-start>⚔️ Run it</button></div>
  </div>`;
  $$("[data-level]", app).forEach(b => b.onclick = () => { view.solo.level = b.dataset.level; renderSolo(); });
  bindDeckPicker(app.firstElementChild, () => renderSolo());
  $("[data-start]", app).onclick = () => startSolo(view.solo.level);
}

function aiDeck(level) {
  if (level === "biggoober") return autoDeck(catalog, null, () => Math.random() * 0.5 + 0.5);
  // Sleepy only brings cheap commons.
  if (level === "sleepy") {
    const counts = {};
    for (const id of collectibleIds(catalog)) counts[id] = catalog[id].rarity === "common" && catalog[id].cost <= 4 ? 2 : 0;
    const deck = autoDeck(catalog, counts);
    if (deck.length === DECK_SIZE) return deck;
  }
  if (level === "pup" || level === "sleepy") {
    const counts = {};
    for (const id of collectibleIds(catalog)) counts[id] = catalog[id].rarity === "common" || catalog[id].rarity === "rare" ? 2 : 0;
    const deck = autoDeck(catalog, counts);
    return deck.length === DECK_SIZE ? deck : autoDeck(catalog);
  }
  return autoDeck(catalog);
}

function startSolo(level) {
  const { deck, entries } = store.playableDeck(catalog);
  const oppDeck = aiDeck(level).map(id => ({ id, shiny: level === "biggoober" && Math.random() < 0.15 }));
  const powerIds = Object.keys(HERO_POWERS);
  const oppPower = level === "sleepy" ? "classic" : powerIds[Math.floor(Math.random() * powerIds.length)];
  const state = createGame({ decks: [entries, oppDeck], names: [profile().name || "You", AI_LEVELS[level].name], seed: (Math.random() * 2 ** 32) >>> 0, powers: [deck.power, oppPower] });
  // Some opponents start ahead: extra cards in hand and/or Drip (armor).
  const opp = state.players[1];
  for (let i = 0; i < (AI_LEVELS[level].startCards || 0) && opp.deck.length; i++) opp.hand.push(opp.deck.shift());
  if (AI_LEVELS[level].startArmor) opp.hero.armor = AI_LEVELS[level].startArmor;
  history.pushState(null, "", "#battle");
  setPresence("solo");
  // Logged-in players get a server ticket so the win can be paid out.
  const ticket = account.econ.startSolo(level);
  match = new SoloMatch({
    catalog, state, level,
    heroArt: [heroArt(profile().hero), AI_ART[level]],
    showRules, toggleSound, soundOn: () => profile().settings.sound,
    onExit: () => exitMatch(),
    onEnd: async ({ won, draw }) => {
      const reward = won ? AI_LEVELS[level].reward : draw ? 20 : 15;
      const result = await account.econ.finishSolo({ ticket: await ticket, won, draw, reward, level });
      showResult({ won, draw, coins: result.coins, firstWin: result.firstWin, again: () => { exitMatch(false); startSolo(level); }, deckName: deck.name });
    }
  });
}

function exitMatch(goHome = true) {
  match?.destroy();
  match = null;
  if (online) { online.close(); online = null; }
  document.querySelectorAll(".modal").forEach(el => el.remove());
  if (goHome) { history.replaceState(null, "", "#home"); route(); }
}

window.addEventListener("popstate", async () => {
  if (!match && !online?.battle) return;
  const state = match?.state || null;
  if ((state && state.over) || online?.spectating) { exitMatch(); return; }
  history.pushState(null, "", "#battle");
  if (await confirmDialog("Leave the battle?", "Leaving now counts as giving up.", { yes: "Leave", danger: true })) {
    if (match) await match.act({ type: "concede" });
    else online?.send({ type: "action", action: { type: "concede" } });
    exitMatch();
  }
});

function confetti(count = 90) {
  const colors = ["#ffd34d", "#ff5fc8", "#9b6bff", "#45c8ff", "#5cf08a", "#ff9f45"];
  for (let i = 0; i < count; i++) {
    const c = document.createElement("i");
    c.className = "confetti";
    c.style.left = `${Math.random() * 100}vw`;
    c.style.background = colors[i % colors.length];
    c.style.animationDuration = `${1.8 + Math.random() * 1.8}s`;
    c.style.animationDelay = `${Math.random() * 0.6}s`;
    c.style.borderRadius = Math.random() < 0.4 ? "50%" : "2px";
    document.body.appendChild(c);
    setTimeout(() => c.remove(), 4400);
  }
}

function showResult({ won, draw, coins, firstWin, again, onlineRoom, rank }) {
  if (won) { sfx.win(); buzz([60, 40, 60]); confetti(); } else sfx.lose();
  const title = draw ? "Draw??" : won ? "W" : "L";
  const m = modal(`<div class="result ${won ? "win" : "lose"}">
      <h2>${title}</h2>
      <div class="portrait" style="background-image:url('${esc(heroArt(profile().hero))}')"></div>
      ${coins ? `<div class="reward">${COIN}+${coins}</div>` : ""}
      ${rank ? `<div class="reward rank-reward">${rankLabel(rank.after)} · ${rank.delta >= 0 ? "+" : ""}${rank.delta} RP</div>` : ""}
      ${rank?.promoted ? `<p><b>Promoted to ${esc(tierFor(rank.after).name)}! ${tierFor(rank.after).icon}</b></p>` : ""}
      ${rank && !won && !draw && rank.delta === 0 ? `<p class="muted">Tier protected. You can't drop out of ${esc(tierFor(rank.after).name)}.</p>` : ""}
      ${firstWin ? `<p><b>First win of the day bonus included!</b></p>` : ""}
      <p>${won ? pick(["+1000 aura.", "Absolutely cooked them.", "Built different.", "They're gonna need a minute."]) : draw ? "Nobody wins. Awkward." : pick(["Skill issue.", "-500 aura.", "You got cooked.", "It's giving… defeat."])}</p>
      <div class="actions" style="justify-content:center">
        <button class="btn" data-home>Home</button>
        ${profile().coins >= 100 || Object.values(profile().packs).some(n => n > 0) ? `<button class="btn pink" data-packs>🎁 Packs</button>` : ""}
        <button class="btn primary" data-again>${onlineRoom ? "Rematch" : "Run it back"}</button>
      </div></div>`, { className: `result ${won ? "win" : "lose"}`, dismissable: false });
  $("[data-home]", m.el).onclick = () => { m.close(); exitMatch(); };
  const packs = $("[data-packs]", m.el);
  if (packs) packs.onclick = () => { m.close(); exitMatch(false); history.replaceState(null, "", "#packs"); route(); };
  $("[data-again]", m.el).onclick = () => { m.close(); again(); };
  if (coins) sfx.coins();
  setTimeout(announceTrophies, 1200);
}

// ------------------------------------------------------------------ online
function renderOnline(code, watchCode = "") {
  const p = profile();
  app.innerHTML = `<div class="screen">
    ${topbar("Online Battle")}
    <p class="muted">Get matched with a random Goober fan, or make a room and send a friend the code.</p>
    <span class="field-label">Your deck</span>
    ${deckPickerHTML(p.activeDeck)}
    <div class="online-card" data-quick>
      ${rankCardHTML()}
      <button class="btn big primary" data-find>🔎 Find a Match</button>
      <div class="muted" style="text-align:center;font-weight:800">${account.currentUser() ? "Ranked when your opponent is logged in too. Rematches don't count." : "Plays a random opponent who's searching right now. Log in to play ranked."}</div>
    </div>
    <div class="online-card">
      <button class="btn big pink" data-create>⚔️ Challenge a Friend</button>
      ${account.currentUser() ? `<a class="btn" href="#friends">👥 Invite from your Friends list</a>` : ""}
      <div class="muted" style="text-align:center;font-weight:800">Makes a private room and sends them a link. Or type a code to join or watch:</div>
      <div class="row"><input data-code maxlength="8" placeholder="CODE" value="${esc(code || "")}" autocomplete="off" autocapitalize="characters" style="flex:1;min-width:140px"><button class="btn blue" data-join>Join</button><button class="btn" data-watch-code>👀 Watch</button></div>
    </div>
    <div data-lobby></div>
    <div class="online-card live-card">
      <div class="live-head"><b>👀 Watch live</b><span class="muted" data-live-note></span></div>
      <div class="live-list" data-live><div class="muted">Loading…</div></div>
    </div>
  </div>`;
  watchLiveList();
  bindDeckPicker(app.firstElementChild, () => { stopSearching(); renderOnline($("[data-code]", app).value); });
  $("[data-find]", app).onclick = () => startSearching();
  $("[data-create]", app).onclick = e => challengeFriend(e.currentTarget);
  const typedCode = () => $("[data-code]", app).value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  $("[data-join]", app).onclick = () => {
    stopSearching();
    const c = typedCode();
    if (c.length < 4) { toast("Enter the room code from your friend.", "bad"); return; }
    joinOnline(c);
  };
  $("[data-watch-code]", app).onclick = () => {
    stopSearching();
    const c = typedCode();
    if (c.length < 4) { toast("Enter the room code of the match you want to watch.", "bad"); return; }
    joinOnline(c, { watch: true });
  };
  $("[data-live]", app).addEventListener("click", e => {
    const c = e.target.closest("[data-watch]")?.dataset.watch;
    if (c) { stopSearching(); joinOnline(c, { watch: true }); }
  });
  if (watchCode && watchCode.length >= 4) joinOnline(watchCode.toUpperCase(), { watch: true });
  else if (code && code.length >= 4) joinOnline(code.toUpperCase());
}

// Refresh the Watch Live list every 10 seconds while the Online screen is up.
let liveTimer = null;
function watchLiveList() {
  clearInterval(liveTimer);
  const load = async () => {
    const list = $("[data-live]", app);
    if (!list) { clearInterval(liveTimer); return; }
    try {
      const { games, searching } = await liveGames();
      if (!list.isConnected) return;
      const note = $("[data-live-note]", app);
      if (note) note.textContent = searching ? `${searching} searching now` : "";
      const tierIcon = t => (t ? `${RANK_TIERS.find(x => x.id === t)?.icon || ""} ` : "");
      list.innerHTML = games.length
        ? games.map(g => `<div class="live-row"><div><b>${tierIcon(g.players[0]?.tier)}${esc(g.players[0]?.name || "?")} <span class="muted">vs</span> ${tierIcon(g.players[1]?.tier)}${esc(g.players[1]?.name || "?")}</b><small>${g.ranked ? "🏆 Ranked · " : ""}${Math.max(1, Math.round((Date.now() - g.started) / 60000))} min in</small></div><button class="btn small blue" data-watch="${esc(g.code)}">Watch</button></div>`).join("")
        : `<div class="muted">No Find a Match games right now. Friend rooms aren't listed, but you can watch one with its code.</div>`;
    } catch {
      if (list.isConnected) list.innerHTML = `<div class="muted">Couldn't load live matches.</div>`;
    }
  };
  load();
  liveTimer = setInterval(load, 10000);
}

const rankLabel = rp => { const t = tierFor(rp); return `${t.icon} ${t.name}`; };

function rankCardHTML() {
  if (!account.currentUser()) return "";
  const r = profile().rank || { rp: 0, wins: 0, losses: 0 };
  const tier = tierFor(r.rp), next = nextTier(r.rp);
  const pct = next ? Math.round(((r.rp - tier.min) / (next.min - tier.min)) * 100) : 100;
  return `<div class="rank-card">
    <span class="rank-icon">${tier.icon}</span>
    <div><b>${esc(tier.name)}</b><small>${r.rp} RP${next ? ` · ${next.min - r.rp} to ${esc(next.name)}` : " · Top tier"} · ${r.wins}W ${r.losses}L</small>
    <div class="rank-bar"><i style="width:${pct}%"></i></div></div>
  </div>`;
}

function startSearching() {
  stopSearching();
  setPresence("searching");
  if (online) { online.close(); online = null; }
  const box = $("[data-quick]", app);
  const started = Date.now();
  let count = 1;
  box.innerHTML = `<div class="row" style="justify-content:center"><div class="spinner"></div><b data-search-status>Looking for an opponent…</b></div>
    <div class="muted" style="text-align:center;font-weight:800" data-search-info>0:00</div>
    <button class="btn" data-cancel>Cancel</button>`;
  const info = $("[data-search-info]", box);
  const tick = () => {
    if (!info.isConnected) { stopSearching(); return; }
    const secs = Math.floor((Date.now() - started) / 1000);
    const time = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
    const others = count > 1 ? ` · ${count - 1} other${count > 2 ? "s" : ""} searching` : "";
    info.textContent = secs >= 45 && count < 2 ? `${time} · Quiet right now. Keep waiting, or battle a bot in Solo.` : time + others;
  };
  const timer = setInterval(tick, 1000);
  const ticket = findMatch({
    onQueue: n => { count = n; tick(); },
    onMatched: (roomCode, ranked) => {
      stopSearching();
      sfx.turn();
      buzz([40, 30, 40]);
      toast(ranked ? "Opponent found! Ranked match." : "Opponent found!", "good");
      renderOnline();
      $("[data-quick]", app).innerHTML = `<div class="row" style="justify-content:center"><div class="spinner"></div><b>Opponent found! Joining room ${esc(roomCode)}…</b></div>`;
      joinOnline(roomCode);
    },
    onError: message => { stopSearching(); toast(message, "bad"); if (box.isConnected) renderOnline(); }
  }, account.sessionToken());
  searching = { cancel: () => { clearInterval(timer); ticket.cancel(); } };
  $("[data-cancel]", box).onclick = () => { stopSearching(); renderOnline(); };
}

function stopSearching() {
  searching?.cancel();
  searching = null;
}

// A room seat's showcased trophies, as a tappable row of icons.
function seatTrophiesHTML(seat, i) {
  const showcase = readShowcase(seat?.trophies);
  if (!showcase) return "";
  return `<button class="seat-trophies" data-seat-trophies="${i}" aria-label="See ${esc(seat.name)}'s trophies">${showcase.featured.map(t => t.icon).join("") || "🏆"}${showcase.gold ? ` 🥇${showcase.gold}` : ""}</button>`;
}

function bindSeatTrophies(el, room) {
  $$("[data-seat-trophies]", el).forEach(b => b.onclick = () => {
    const s = room.seats[Number(b.dataset.seatTrophies)];
    showTrophyCase(s?.name || "Player", readShowcase(s?.trophies));
  });
}

// ------------------------------------------------------------------ challenges
const challengeLink = code => `${location.origin}/goober-cards/#challenge/${code}`;

async function shareChallenge(code) {
  const link = challengeLink(code);
  const text = `⚔️ ${profile().name || "A Goober fan"} challenged you to Goober Cards. Scared?`;
  if (navigator.share) {
    try { await navigator.share({ title: "Goober Cards challenge", text, url: link }); return; }
    catch (error) { if (error?.name === "AbortError") return; }
  }
  await copyText(link, "Challenge link copied! Send it to your friend.");
}

// Make a private room, sit in it, and send the link (share sheet on phones, clipboard elsewhere).
async function challengeFriend(button) {
  stopSearching();
  if (button) button.disabled = true;
  let roomCode;
  try { ({ roomCode } = await createRoom()); }
  catch (error) { toast(error.message, "bad"); if (button) button.disabled = false; return; }
  if (location.hash.split("/")[0] !== "#online") { history.replaceState(null, "", "#online"); renderOnline(); }
  joinOnline(roomCode, { challenge: true });
  shareChallenge(roomCode);
}

// A friend opened a challenge link: show who's calling them out before joining.
async function renderChallenge(code) {
  code = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length < 4) { history.replaceState(null, "", "#online"); renderOnline(); return; }
  // Your own challenge (you already have a seat): straight back to the room.
  if (hasSeatIn(code)) { history.replaceState(null, "", "#online"); renderOnline(); joinOnline(code, { challenge: true }); return; }
  if (!profile().name) { askName(() => renderChallenge(code)); return; }
  app.innerHTML = `<div class="screen">${topbar("Challenge")}<div class="online-card challenge-card"><div class="spinner" style="margin:auto"></div></div></div>`;
  let status;
  try { status = await roomStatus(code); }
  catch { status = null; }
  if (location.hash !== `#challenge/${code}`) return;
  const [host, guest] = status?.players || [];
  const card = $(".challenge-card", app);
  if (!host) {
    card.innerHTML = `<h2>Challenge expired</h2><p class="muted">This challenge link doesn't lead anywhere anymore. Send your friend one back!</p>
      <div class="row" style="justify-content:center"><button class="btn pink" data-back-challenge>⚔️ Challenge them</button><a class="btn" href="#online">Online</a></div>`;
    $("[data-back-challenge]", card).onclick = e => challengeFriend(e.currentTarget);
    return;
  }
  if (guest || status.phase !== "lobby") {
    card.innerHTML = `<h2>Already taken</h2><p class="muted">Someone already accepted ${esc(host.name)}'s challenge.</p>
      <div class="row" style="justify-content:center"><button class="btn blue" data-watch-challenge>👀 Watch it</button><button class="btn pink" data-own-challenge>⚔️ Make your own</button></div>`;
    $("[data-watch-challenge]", card).onclick = () => { history.replaceState(null, "", `#watch/${code}`); renderOnline("", code); };
    $("[data-own-challenge]", card).onclick = e => challengeFriend(e.currentTarget);
    return;
  }
  card.innerHTML = `<div class="challenge-head"><span>⚔️</span><div><small>You've been challenged by</small><h2>${esc(host.name)}</h2><small>${host.connected ? "🟢 Waiting in the room right now" : "⚪ Not in the room right now, but you can join and wait"}</small></div></div>
    <span class="field-label">Your deck</span>
    ${deckPickerHTML(profile().activeDeck)}
    <div class="row" style="justify-content:center"><a class="btn" href="#home">Nah</a><button class="btn big primary" data-accept>Accept</button></div>`;
  bindDeckPicker(card, () => renderChallenge(code));
  $("[data-accept]", card).onclick = () => { sfx.turn(); history.replaceState(null, "", "#online"); renderOnline(); joinOnline(code); };
}

function joinOnline(code, { watch = false, challenge = false } = {}) {
  if (online) online.close();
  setPresence(watch ? "watching" : "playing", code);
  const { entries, deck } = store.playableDeck(catalog);
  history.replaceState(null, "", `#${watch ? "watch" : "online"}/${code}`);
  const lobby = $("[data-lobby]", app);
  const link = challengeLink(code);
  const watchLink = `${location.origin}/goober-cards/#watch/${code}`;
  online = new OnlineMatch({
    code, name: profile().name || "Goober Fan", auth: account.sessionToken(), heroId: profile().hero || "original-goober", deck: entries, power: deck.power, catalog,
    heroArtFor: heroArt, showRules, toggleSound, soundOn: () => profile().settings.sound, watch,
    onExit: () => exitMatch(),
    onWatchEnd: (room, game) => {
      const winner = game.winner === "draw" ? null : room.seats[game.winner]?.name || game.players[game.winner]?.name;
      sfx.win();
      const m = modal(`<div class="result win"><h2>${winner ? "GG" : "Draw"}</h2><p><b>${winner ? `${esc(winner)} wins.` : "Nobody wins. Awkward."}</b></p><p class="muted">Stick around in case they run it back.</p>
        <div class="actions" style="justify-content:center"><button class="btn" data-leave>Stop watching</button><button class="btn primary" data-close>Keep watching</button></div></div>`, { className: "result win" });
      $("[data-leave]", m.el).onclick = () => { m.close(); exitMatch(); };
    },
    onLobby: (room, seat, status) => {
      if (status === "watching") {
        if (!lobby.isConnected) return;
        lobby.innerHTML = `<div class="online-card" style="border-style:solid;text-align:center">
          <div style="font-weight:800">👀 Watching${room.ranked ? " a ranked match" : ""} · Room ${esc(room.code)}</div>
          <div class="seat-list">${[0, 1].map(i => { const s = room.seats[i]; return `<div class="seat"><span class="dot ${s?.connected ? "on" : ""}"></span>${s?.tier ? `${RANK_TIERS.find(t => t.id === s.tier)?.icon || ""} ` : ""}${s ? esc(s.name) : "Empty seat"}${s?.ready ? " ✅" : ""}${seatTrophiesHTML(s, i)}</div>`; }).join("")}</div>
          <div class="row" style="justify-content:center"><div class="spinner"></div><span class="muted">${room.phase === "over" ? "Match over. Waiting to see if they rematch." : "The match starts when both players are ready."}</span></div>
          <button class="btn" data-leave-watch>Stop watching</button>
        </div>`;
        bindSeatTrophies(lobby, room);
        $("[data-leave-watch]", lobby).onclick = () => { online?.close(); online = null; history.replaceState(null, "", "#online"); renderOnline(); };
        return;
      }
      if (status === "over") { if (room.rematch?.[seat === 0 ? 1 : 0] && !room.rematch?.[seat]) toast(`${room.seats[seat === 0 ? 1 : 0]?.name || "Your opponent"} wants a rematch!`, "good"); return; }
      if (online?.battle && status !== "rematch") return;
      if (status === "full" || status === "disconnected") { online?.close(); online = null; if (lobby.isConnected) lobby.innerHTML = `<p class="muted">${status === "full" ? "That room already has two players." : "Couldn't reach the room."}</p>`; return; }
      if (status === "rematch") {
        const other = room.seats[seat === 0 ? 1 : 0];
        const statusEl = $("[data-status]", app);
        if (statusEl) statusEl.textContent = other?.connected ? "Waiting for your opponent to say yes…" : "Your opponent left the room.";
        return;
      }
      if (!lobby.isConnected) return;
      lobby.innerHTML = `<div class="online-card" style="border-style:solid">
        ${challenge && !room.seats[seat === 0 ? 1 : 0] ? `<div class="challenge-sent"><b>⚔️ Challenge sent!</b><span>Waiting for your friend to open the link and accept.</span></div>` : ""}
        <div style="text-align:center;font-weight:800">${room.ranked ? "🏆 Ranked match · " : ""}Room code</div>
        <div class="code-box">${esc(room.code)}</div>
        <div class="row" style="justify-content:center"><button class="btn small" data-share>📤 ${challenge ? "Send again" : "Share invite"}</button><button class="btn small" data-copy>📋 Copy link</button><button class="btn small" data-copy-watch>👀 Watch link</button></div>
        <div class="seat-list">${[0, 1].map(i => { const s = room.seats[i]; return `<div class="seat"><span class="dot ${s?.connected ? "on" : ""}"></span>${s?.tier ? `${RANK_TIERS.find(t => t.id === s.tier)?.icon || ""} ` : ""}${s ? esc(s.name) : "Waiting for someone brave…"}${i === seat ? " (you)" : ""}${s?.ready ? " ✅" : ""}${seatTrophiesHTML(s, i)}</div>`; }).join("")}</div>
        <div class="row" style="justify-content:center"><div class="spinner"></div><span class="muted">Starts when both players join.</span></div>
      </div>`;
      bindSeatTrophies(lobby, room);
      $("[data-share]", lobby).onclick = () => shareChallenge(room.code);
      $("[data-copy]", lobby).onclick = () => copyText(link, "Challenge link copied!");
      $("[data-copy-watch]", lobby).onclick = () => copyText(watchLink);
    },
    onEnd: async ({ won, draw }) => {
      // Logged in: the game server pays out. Guests: record it on this device.
      let result;
      if (account.econ.isServer()) {
        for (let i = 0; i < 10 && !online?.lastReward; i++) await sleep(200);
        result = online?.lastReward || { coins: 0 };
        await account.econ.refresh();
      } else {
        result = store.recordResult({ won, reward: won ? 100 : 30, online: true });
      }
      showResult({
        won, draw, coins: result.coins, firstWin: result.firstWin, onlineRoom: true, rank: result.rank,
        again: () => { const { entries: fresh, deck: freshDeck } = store.playableDeck(catalog); online?.rematch(fresh, freshDeck.power); renderRematchWait(code); }
      });
    }
  });
}

function renderRematchWait(code) {
  history.replaceState(null, "", "#home");
  app.innerHTML = `<div class="screen">
    <div class="topbar"><h2>Rematch</h2><span class="pill coins-pill">${COIN}${profile().coins}</span></div>
    <div class="online-card" style="border-style:solid;text-align:center">
      <div class="code-box">${esc(code)}</div>
      <div class="row" style="justify-content:center"><div class="spinner"></div><span class="muted" data-status>Waiting for your opponent to say yes…</span></div>
      <button class="btn" data-leave>Leave room</button>
    </div></div>`;
  $("[data-leave]", app).onclick = () => exitMatch();
}

async function copyText(text, message = "Link copied!") {
  try { await navigator.clipboard.writeText(text); toast(message, "good"); }
  catch { prompt("Copy this link:", text); }
}

// ------------------------------------------------------------------ packs
function renderPacks() {
  const p = profile();
  const gooberCount = collectibleIds(catalog).filter(id => catalog[id].gooberId).length;
  app.innerHTML = `<div class="screen">
    ${topbar("Packs")}
    <div class="pack-grid">${Object.values(store.PACKS).map(pack => {
      const locked = pack.onlyGoobers && gooberCount < 3;
      const n = p.packs[pack.id] || 0;
      return `<div class="pack-tile">
        <div class="pack-art" style="--pc:${pack.color}"><img src="/assets/original-goober.jpg" alt=""><div class="label">${esc(pack.name)}</div></div>
        <div><h3>${esc(pack.name)}</h3><p>${esc(pack.blurb)}</p>
          <div class="row">
            <button class="btn ${n ? "primary" : ""}" data-open="${pack.id}" ${n && !locked ? "" : "disabled"}>Open${n ? ` (${n})` : ""}</button>
            <button class="btn small" data-buy="${pack.id}" ${locked ? "disabled" : ""}>${COIN}${pack.price}</button>
            <button class="btn small ghost" data-odds="${pack.id}" aria-label="${esc(pack.name)} odds">📊 Odds</button>
          </div>
          ${locked ? `<p>Needs more uploaded Goobers first!</p>` : ""}
        </div></div>`;
    }).join("")}</div>
    <div class="pity">🌟 Legendary guaranteed within <b>${store.PITY_LIMIT - p.pity}</b> pack${store.PITY_LIMIT - p.pity === 1 ? "" : "s"}<div class="bar"><i style="width:${(p.pity / store.PITY_LIMIT) * 100}%"></i></div></div>
    <p class="muted">Earn coins by winning battles (+50 bonus for your first win each day). Extra copies you can't use can be recycled for coins in your Collection.</p>
  </div>`;
  $$("[data-buy]", app).forEach(b => b.onclick = async () => {
    b.disabled = true;
    const res = await account.econ.buyPack(b.dataset.buy);
    b.disabled = false;
    if (!res.ok) { toast(res.error, "bad"); sfx.error(); return; }
    sfx.coins();
    renderPacks();
  });
  $$("[data-open]", app).forEach(b => b.onclick = () => openPackFlow(b.dataset.open));
  $$("[data-odds]", app).forEach(b => b.onclick = () => showPackOdds(b.dataset.odds));
}

// What's in a pack: the chance of each rarity per card, shinies, and the guarantees.
function showPackOdds(type) {
  const pack = store.PACKS[type];
  const odds = store.rarityOdds(pack);
  const pct = n => `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
  const rows = RARITIES.slice().reverse().map(r => `<li class="odds-row ${r}">
      <span class="gem"></span><b>${RARITY_LABEL[r]}</b>
      <span class="odds-bar"><i style="width:${Math.max(odds[r], 1.5)}%"></i></span><em>${pct(odds[r])}</em></li>`).join("");
  const pityLeft = store.PITY_LIMIT - profile().pity;
  modal(`<h2>📊 ${esc(pack.name)} odds</h2>
    <p class="muted">Chance for each of the ${pack.size} cards in the pack:</p>
    <ul class="odds-list">${rows}</ul>
    <ul class="odds-notes">
      <li>✨ <b>Shiny:</b> ${pct(pack.shinyChance * 100)} per card (${pct((pack.shinyChance + 0.1) * 100)} for Legendaries)</li>
      <li>🎯 <b>At least one Rare or better</b> in every pack</li>
      <li>🌟 <b>Legendary guaranteed</b> if you go ${store.PITY_LIMIT} packs without one (${pityLeft} pack${pityLeft === 1 ? "" : "s"} to go)</li>
      ${pack.onlyGoobers ? "<li>🖼️ Only uploaded Goobers: no spells</li>" : ""}
    </ul>
    <div class="actions"><button class="btn primary" data-close>Got it</button></div>`, { className: "odds-sheet" });
}

function openPackFlow(type) {
  const pack = store.PACKS[type];
  const el = document.createElement("div");
  el.className = "opening";
  el.innerHTML = `<div class="title">${esc(pack.name)}</div><div class="stage"><div class="rays"></div><div class="pack-art" style="--pc:${pack.color}"><img src="/assets/original-goober.jpg" alt=""><div class="label">Tap to rip</div></div></div><div class="actions"><button class="btn small ghost" data-odds>📊 Odds</button></div>`;
  document.body.appendChild(el);
  $("[data-odds]", el).onclick = () => showPackOdds(type);
  document.body.style.overflow = "hidden";
  const art = $(".pack-art", el);
  let opened = false;
  const close = () => { el.remove(); document.body.style.overflow = ""; renderPacks(); };
  art.onclick = async () => {
    if (opened) return;
    opened = true;
    sfx.packShake(); buzz(20);
    art.classList.add("shake");
    // The server rolls the cards for logged-in players; the shake covers the wait.
    const [res] = await Promise.all([account.econ.openPack(type, catalog), sleep(500)]);
    if (!res.ok) { toast(res.error, "bad"); sfx.error(); close(); return; }
    sfx.packOpen(); buzz(50);
    art.classList.remove("shake");
    art.classList.add("burst");
    await sleep(420);
    showPulls(el, res.cards, type, close);
  };
}

function showPulls(el, pulls, type, close) {
  const stage = $(".stage", el);
  const order = [...pulls].sort((a, b) => RARITIES.indexOf(a.rarity) - RARITIES.indexOf(b.rarity));
  stage.innerHTML = `<div class="rays"></div><div class="pull-grid">${order.map((pull, i) => `
    <div class="flip ${pull.rarity}" data-i="${i}" style="animation-delay:${i * 90}ms">
      <div class="inner"><div class="face back">${cardBackHTML()}</div><div class="face front">${cardHTML(catalog[pull.id], { shiny: pull.shiny })}</div></div>
      ${pull.isNew ? `<span class="tag-new">NEW!</span>` : ""}
    </div>`).join("")}</div>`;
  $(".title", el).textContent = "Tap to flip. No peeking.";
  const actions = $(".actions", el);
  let flipped = 0;
  const reveal = flip => {
    if (flip.classList.contains("flipped")) return;
    flip.classList.add("flipped");
    const pull = order[Number(flip.dataset.i)];
    sfx.flip(pull.rarity);
    if (pull.shiny) setTimeout(() => sfx.shiny(), 250);
    if (pull.rarity === "legendary" || pull.shiny) {
      const flash = document.createElement("div");
      flash.className = "legend-flash";
      document.body.appendChild(flash);
      setTimeout(() => flash.remove(), 900);
      buzz([30, 30, 80]);
    }
    flipped += 1;
    if (flipped === order.length) done();
  };
  const done = () => {
    const left = profile().packs[type] || 0;
    const best = order[order.length - 1];
    $(".title", el).textContent = best.rarity === "legendary" ? "INSANE PULL 😱" : best.rarity === "epic" ? "W pull 🔥" : order.some(p => p.shiny) ? "Shiny?? W ✨" : "Mid pack. It happens.";
    actions.innerHTML = `<button class="btn" data-done>Done</button>${left ? `<button class="btn primary" data-more>Open another (${left})</button>` : ""}`;
    $("[data-done]", actions).onclick = close;
    const more = $("[data-more]", actions);
    if (more) more.onclick = () => { el.remove(); openPackFlow(type); };
  };
  stage.addEventListener("click", e => { const flip = e.target.closest(".flip"); if (flip) reveal(flip); });
  actions.innerHTML = `<button class="btn" data-all>Flip all</button>`;
  $("[data-all]", actions).onclick = async () => { for (const f of $$(".flip", stage)) { reveal(f); await sleep(180); } };
}

// ------------------------------------------------------------------ collection
function filteredCards(filters, { ownedOnly = false } = {}) {
  const q = filters.search.trim().toLowerCase();
  return playerCardIds(catalog, store.owned).map(id => catalog[id]).filter(card => {
    if (filters.rarity !== "all" && card.rarity !== filters.rarity) return false;
    if (filters.category !== "all") {
      if (filters.category === "treat" ? card.type !== "spell" : card.category !== filters.category) return false;
    }
    const n = store.owned(card.id);
    if ((ownedOnly || filters.owned === "owned") && !n) return false;
    if (filters.owned === "missing" && n) return false;
    if (q && !`${card.name} ${card.text} ${card.category}`.toLowerCase().includes(q)) return false;
    return true;
  }).sort((a, b) => a.cost - b.cost || RARITIES.indexOf(a.rarity) - RARITIES.indexOf(b.rarity) || a.name.localeCompare(b.name));
}

function filterBarHTML(f, { showOwned = true } = {}) {
  const cats = ["all", "treat", ...CATEGORIES, ...(playerCardIds(catalog, store.owned).some(id => catalog[id].unique) ? ["unique"] : [])];
  return `<div class="filters">
    <input type="search" placeholder="Search cards…" value="${esc(f.search)}" data-search>
    <div class="chips">${["all", ...RARITIES].map(r => `<button class="chip ${r} ${f.rarity === r ? "on" : ""}" data-rarity="${r}">${r === "all" ? "All" : RARITY_LABEL[r]}</button>`).join("")}
    ${showOwned ? ["all", "owned", "missing"].map(o => `<button class="chip ${f.owned === o ? "on" : ""}" data-owned="${o}">${{ all: "Everything", owned: "Owned", missing: "Missing" }[o]}</button>`).join("") : ""}</div>
    <div class="chips">${cats.map(c => `<button class="chip ${f.category === c ? "on" : ""}" data-cat="${c}">${c === "all" ? "All types" : c === "treat" ? "⚡ Spells" : `${CATEGORY_STYLE[c].icon} ${c}`}</button>`).join("")}</div>
  </div>`;
}

function bindFilters(root, f, rerender) {
  const search = $("[data-search]", root);
  let t = null;
  search.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => { f.search = search.value; rerender(true); }, 200); });
  root.addEventListener("click", e => {
    const r = e.target.closest("[data-rarity]")?.dataset.rarity;
    const o = e.target.closest("[data-owned]")?.dataset.owned;
    const c = e.target.closest("[data-cat]")?.dataset.cat;
    if (r) f.rarity = r; else if (o) f.owned = o; else if (c) f.category = c; else return;
    rerender(false);
  });
}

function renderCollection() {
  const f = view.collection;
  const ids = collectibleIds(catalog);
  const discovered = ids.filter(id => store.owned(id) > 0).length;
  const shinies = ids.filter(id => store.ownedShiny(id) > 0).length;
  const extras = ids.reduce((sum, id) => sum + store.extrasOf(id, catalog) * store.RECYCLE_VALUE[catalog[id].rarity], 0);
  app.innerHTML = `<div class="screen">
    ${topbar("Collection")}
    <div class="progress-line"><span class="pill">📚 ${discovered}/${ids.length} found</span><span class="pill">✨ ${shinies} shiny</span>${extras ? `<button class="btn small" data-recycle>♻️ Recycle extras (+${extras})</button>` : ""}</div>
    ${filterBarHTML(f)}
    <div class="card-grid" data-grid></div>
  </div>`;
  const fillGrid = () => {
    const cards = filteredCards(f);
    const newCards = profile().newCards;
    $("[data-grid]", app).innerHTML = cards.length ? cards.map(card => {
      const n = store.owned(card.id), s = store.ownedShiny(card.id);
      return `<button class="grid-cell" data-card="${esc(card.id)}">${cardHTML(card, { shiny: s > 0, extraClass: n ? "" : "locked" })}${n ? `<span class="count">×${n}${s ? ` ✨${s}` : ""}</span>` : `<span class="count">${isCreator(profile(), card) ? "✏️ " : ""}${COIN}${craftCostFor(profile(), card)}</span>`}${newCards[card.id] ? `<span class="new">NEW</span>` : ""}</button>`;
    }).join("") : `<div class="empty-note">No cards match those filters.</div>`;
  };
  fillGrid();
  bindFilters(app.firstElementChild, f, keepFocus => {
    if (keepFocus) fillGrid();
    else { const y = window.scrollY; renderCollection(); window.scrollTo(0, y); }
  });
  const recycle = $("[data-recycle]", app);
  if (recycle) recycle.onclick = async () => {
    if (!(await confirmDialog("Recycle extras?", "Copies beyond what a deck can use (2, or 1 for Legendaries) turn into coins. Shinies are kept when possible.", { yes: "Recycle" }))) return;
    const res = await account.econ.recycleExtras(catalog);
    if (!res.ok) { toast(res.error, "bad"); sfx.error(); return; }
    sfx.coins();
    toast(`Recycled ${res.count} cards for ${res.coins} coins!`, "good");
    renderCollection();
  };
  $("[data-grid]", app).addEventListener("click", e => {
    const id = e.target.closest("[data-card]")?.dataset.card;
    if (id) showCardDetail(id, () => { const y = window.scrollY; renderCollection(); window.scrollTo(0, y); });
  });
}

// Cards whose creator we've already asked the server about this visit.
const creatorChecked = new Set();

function showCardDetail(id, refresh) {
  const card = catalog[id];
  if (card?.gooberId && account.currentUser() && !isCreator(profile(), card) && !creatorChecked.has(id)) {
    creatorChecked.add(id);
    account.econ.checkCreator(id).then(res => {
      if (!res.ok || !res.creator) return;
      toast("✏️ That's your Goober! Creator price unlocked.", "good");
      const open = document.querySelector(".modal [data-card-detail]");
      if (open?.dataset.cardDetail === id) { open.closest(".modal")?.remove(); showCardDetail(id, refresh); }
    });
  }
  const n = store.owned(id), s = store.ownedShiny(id);
  store.markSeen(id);
  const canCraft = n < MAX_COPIES[card.rarity];
  const cost = craftCostFor(profile(), card);
  const mine = isCreator(profile(), card);
  const m = modal(`<div class="inspect" data-card-detail="${esc(id)}">${cardHTML(card, { shiny: s > 0 })}
    <div class="details">
      ${mine ? `<p class="creator-note">✏️ <b>You drew this Goober.</b> Creator price: ${Math.round(CREATOR_DISCOUNT * 100)}% off crafting.</p>` : ""}
      <p><b>${RARITY_LABEL[card.rarity]}</b> · ${card.type === "spell" ? "Spell" : `${CATEGORY_STYLE[card.category]?.icon || ""} ${esc(card.category)} Goober`} · You own <b>${n}</b>${s ? ` (✨${s} shiny)` : ""}</p>
      ${card.flavor ? `<p><i>${esc(card.flavor)}</i></p>` : ""}${creatorLine(card)}
      ${keywordGlossary(card.keywords, card)}
      <div class="row" style="margin-top:10px">
        ${canCraft ? `<button class="btn small primary" data-craft>🔨 Craft (${COIN}${cost})</button>` : ""}
        ${card.type === "minion" && card.art?.image && n ? `<button class="btn small" data-portrait>🖼️ Use as portrait</button>` : ""}
      </div>
      ${card.gooberId && account.currentUser()?.admin ? `<div class="row admin-row"><button class="btn small danger" data-admin-delete>🗑️ Delete Goober (admin)</button></div>` : ""}
    </div>
    <button class="btn primary" data-close>Close</button></div>`, { bare: true, onClose: refresh });
  const craft = $("[data-craft]", m.el);
  if (craft) craft.onclick = async () => {
    craft.disabled = true;
    const res = await account.econ.craftCard(id, catalog);
    craft.disabled = false;
    if (!res.ok) { toast(res.error, "bad"); sfx.error(); return; }
    sfx.flip(card.rarity);
    toast(`Crafted ${card.name}!`, "good");
    m.close();
  };
  const adminDelete = $("[data-admin-delete]", m.el);
  if (adminDelete) adminDelete.onclick = async () => {
    if (!(await confirmDialog(`Delete ${card.name}?`, "It leaves the gallery and Goober Cards for everyone, and its image is removed. This can't be undone.", { yes: "Delete", danger: true }))) return;
    adminDelete.disabled = true;
    try {
      const res = await fetch(`/api/goobers/${encodeURIComponent(card.gooberId)}`, { method: "DELETE", headers: { authorization: `Bearer ${account.sessionToken()}` }, cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Delete failed.");
      toast(`Deleted ${card.name}.`, "good");
      m.close();
      await refreshCatalog();
    } catch (error) {
      toast(error.message, "bad");
      adminDelete.disabled = false;
    }
  };
  const portrait = $("[data-portrait]", m.el);
  if (portrait) portrait.onclick = () => { profile().hero = id; store.saveProfile(); toast(`${card.name} is your hero now!`, "good"); };
}

// ------------------------------------------------------------------ decks
function deckCover(deck) {
  const cards = deck.cards.map(id => catalog[id]).filter(Boolean).sort((a, b) => RARITIES.indexOf(b.rarity) - RARITIES.indexOf(a.rarity) || b.cost - a.cost);
  return cards.find(c => c.art?.image) || cards[0] || null;
}

function renderDecks() {
  const p = profile();
  const decks = store.getDecks();
  app.innerHTML = `<div class="screen">
    ${topbar("My Decks")}
    <div class="deck-list">
      ${decks.map(d => {
        const problems = store.deckProblems(d, catalog);
        const cover = deckCover(d);
        return `<div class="deck-tile ${d.id === p.activeDeck ? "active" : ""}">
          <div class="cover" style="${cover?.art?.image ? `background-image:url('${esc(cover.art.image)}')` : ""}">${cover?.art?.image ? "" : "🃏"}</div>
          <div><b>${esc(d.name)}</b><small>${problems.length ? `⚠️ ${esc(problems[0])}` : `${d.cards.length} cards · ready`}${d.id === p.activeDeck ? " · ⭐ in use" : ""}</small>
            <div class="row"><a class="btn small" href="#deck/${esc(d.id)}">✏️ Edit</a>${d.id !== p.activeDeck && !problems.length ? `<button class="btn small go" data-use="${esc(d.id)}">Use</button>` : ""}</div>
          </div></div>`;
      }).join("")}
      ${decks.length < store.MAX_DECKS ? `<button class="deck-tile new" data-new><b>＋ New deck</b></button>` : ""}
    </div>
    ${decks.length ? "" : `<p class="muted">No decks yet. Make one, or just hit Play and we'll build a Starter Deck for you.</p>`}
  </div>`;
  $$("[data-use]", app).forEach(b => b.onclick = () => { p.activeDeck = b.dataset.use; store.saveProfile(); renderDecks(); });
  const add = $("[data-new]", app);
  if (add) add.onclick = () => {
    const deck = store.createDeck(catalog, `Deck ${decks.length + 1}`, []);
    if (deck) go(`#deck/${deck.id}`);
  };
}

function renderBuilder(id) {
  const deck = store.getDeck(id);
  if (!deck) { go("#decks"); return; }
  const f = view.deckFilters || (view.deckFilters = { rarity: "all", owned: "owned", category: "all", search: "" });
  const counts = {};
  for (const cid of deck.cards) counts[cid] = (counts[cid] || 0) + 1;
  const curve = Array.from({ length: 8 }, (_, i) => deck.cards.filter(cid => catalog[cid] && Math.min(7, catalog[cid].cost) === i).length);
  const maxCurve = Math.max(1, ...curve);
  const problems = store.deckProblems(deck, catalog);
  const tab = view.builderTab;
  const rows = Object.entries(counts).map(([cid, n]) => ({ card: catalog[cid], id: cid, n })).sort((a, b) => (a.card?.cost ?? 99) - (b.card?.cost ?? 99) || (a.card?.name || "").localeCompare(b.card?.name || ""));
  app.innerHTML = `<div class="screen">
    <div class="topbar"><a class="icon-btn" href="#decks" aria-label="Back">←</a><input class="name-input" value="${esc(deck.name)}" maxlength="24" data-name aria-label="Deck name"><span class="pill ${deck.cards.length === DECK_SIZE ? "" : "coins-pill"}">${deck.cards.length}/${DECK_SIZE}</span></div>
    <div class="builder split">
      <div class="builder-head">
        <div class="curve" title="Aura curve">${curve.map((n, i) => `<div><span>${n || ""}</span><i style="height:${(n / maxCurve) * 70}%"></i><span>${i === 7 ? "7+" : i}</span></div>`).join("")}</div>
        <div class="row">
          <button class="btn small" data-auto>✨ Auto-fill</button>
          <button class="btn small" data-clear>🧹 Clear</button>
          <button class="btn small danger" data-delete>🗑️ Delete</button>
          ${problems.length ? `<span class="muted">⚠️ ${esc(problems[0])}</span>` : `<span class="muted">✅ Ready. Go cook.</span>`}
        </div>
        <div class="power-pick" role="radiogroup" aria-label="Hero power">${Object.values(HERO_POWERS).map(hp => `<button type="button" role="radio" aria-checked="${(deck.power || "classic") === hp.id}" class="${(deck.power || "classic") === hp.id ? "on" : ""}" data-power-pick="${hp.id}" title="${esc(hp.text)}"><span>${hp.icon}</span><b>${esc(hp.name)}</b><small>${hp.cost} Aura · ${hp.role}</small></button>`).join("")}</div>
        <p class="muted power-text">${(() => { const hp = HERO_POWERS[deck.power] || HERO_POWERS.classic; return `${hp.icon} <b>${esc(hp.name)}:</b> ${esc(hp.text)}`; })()}</p>
        <div class="tabs"><button class="${tab === "deck" ? "on" : ""}" data-tab="deck">In deck (${deck.cards.length})</button><button class="${tab === "add" ? "on" : ""}" data-tab="add">Add cards</button></div>
      </div>
      <div class="pane deck" ${tab === "deck" ? "" : "hidden"}>
        <div class="deck-rows">${rows.length ? rows.map(r => {
          const bad = !r.card || r.n > store.owned(r.id);
          return `<button class="deck-row ${r.card?.rarity || ""} ${bad ? "bad" : ""}" data-remove="${esc(r.id)}"><span class="c">${r.card?.cost ?? "?"}</span><span class="n">${esc(r.card?.name || "Missing card")}</span><span class="x">${r.n > 1 ? `×${r.n}` : r.card?.rarity === "legendary" ? "★" : ""}</span>${r.card?.art?.image ? `<span class="bg" style="background-image:url('${esc(r.card.art.image)}')"></span>` : ""}</button>`;
        }).join("") : `<div class="empty-note">Empty deck. Tap cards in "Add cards" or hit Auto-fill.</div>`}</div>
        <p class="muted" style="font-size:.85rem">Tap a row to remove one copy.</p>
      </div>
      <div class="pane add" ${tab === "add" ? "" : "hidden"}>
        ${filterBarHTML(f)}
        <div class="card-grid" data-grid></div>
      </div>
    </div>
  </div>`;
  const fillGrid = () => {
    const cards = filteredCards(f);
    $("[data-grid]", app).innerHTML = cards.length ? cards.map(card => {
      const n = store.owned(card.id), inDeck = counts[card.id] || 0;
      const max = Math.min(n, MAX_COPIES[card.rarity]);
      return `<button class="grid-cell ${inDeck >= max ? "maxed" : ""}" data-add="${esc(card.id)}">${cardHTML(card, { shiny: store.ownedShiny(card.id) > 0, extraClass: n ? "" : "locked" })}${inDeck ? `<span class="in-deck">${inDeck}/${max}</span>` : ""}<span class="count">${n ? `own ×${n}` : "not owned"}</span></button>`;
    }).join("") : `<div class="empty-note">No cards match. Try "Everything" to see cards you can craft.</div>`;
  };
  fillGrid();
  const save = () => { store.saveDeck(deck); };
  const rerender = () => { const y = window.scrollY; renderBuilder(id); window.scrollTo(0, y); };
  $("[data-name]", app).addEventListener("change", e => { deck.name = e.target.value.trim().slice(0, 24) || deck.name; save(); });
  $$("[data-tab]", app).forEach(b => b.onclick = () => { view.builderTab = b.dataset.tab; rerender(); });
  $$("[data-power-pick]", app).forEach(b => b.onclick = () => { deck.power = b.dataset.powerPick; save(); sfx.tap(); rerender(); });
  bindFilters($(".pane.add", app), f, keepFocus => (keepFocus ? fillGrid() : rerender()));
  $("[data-auto]", app).onclick = () => {
    const owned = store.ownedCounts();
    const remaining = { ...owned };
    for (const cid of deck.cards) remaining[cid] = (remaining[cid] || 0) - 1;
    const extra = autoDeck(catalog, Object.fromEntries(Object.entries(remaining).map(([k, v]) => [k, Math.max(0, Math.min(v, MAX_COPIES[catalog[k]?.rarity || "common"] - (counts[k] || 0)))])));
    const filled = [...deck.cards];
    for (const cid of extra) { if (filled.length >= DECK_SIZE) break; filled.push(cid); }
    deck.cards = filled.filter(cid => catalog[cid]).sort((a, b) => catalog[a].cost - catalog[b].cost);
    save();
    if (deck.cards.length < DECK_SIZE) toast("Not enough cards to fill it. Open more packs!", "bad");
    rerender();
  };
  $("[data-clear]", app).onclick = async () => { if (await confirmDialog("Clear deck?", "Remove every card from this deck?", { yes: "Clear" })) { deck.cards = []; save(); rerender(); } };
  $("[data-delete]", app).onclick = async () => {
    if (!(await confirmDialog("Delete deck?", `Delete "${deck.name}" forever?`, { yes: "Delete", danger: true }))) return;
    store.deleteDeck(deck.id);
    go("#decks");
  };
  app.querySelector(".pane.deck").addEventListener("click", e => {
    const rid = e.target.closest("[data-remove]")?.dataset.remove;
    if (!rid) return;
    const i = deck.cards.indexOf(rid);
    if (i >= 0) deck.cards.splice(i, 1);
    sfx.tap();
    save();
    rerender();
  });
  const grid = $("[data-grid]", app);
  onLongPress(grid, "[data-add]", el => showCardDetail(el.dataset.add, rerender));
  grid.addEventListener("click", e => {
    const aid = e.target.closest("[data-add]")?.dataset.add;
    if (!aid) return;
    const card = catalog[aid];
    const n = store.owned(aid), inDeck = counts[aid] || 0;
    if (!n) { showCardDetail(aid, rerender); return; }
    if (deck.cards.length >= DECK_SIZE) { toast(`Decks are ${DECK_SIZE} cards. Remove one first.`, "bad"); sfx.error(); return; }
    if (inDeck >= Math.min(n, MAX_COPIES[card.rarity])) { toast(inDeck >= MAX_COPIES[card.rarity] ? `Max ${MAX_COPIES[card.rarity]} ${card.rarity === "legendary" ? "copy" : "copies"} per deck.` : `You only own ${n}.`, "bad"); sfx.error(); return; }
    deck.cards.push(aid);
    deck.cards.sort((a, b) => (catalog[a]?.cost ?? 99) - (catalog[b]?.cost ?? 99));
    sfx.play();
    save();
    if (deck.cards.length === DECK_SIZE && validateDeck(catalog, deck.cards).ok) toast("Deck complete! ✅", "good");
    rerender();
  });
}

// ------------------------------------------------------------------ boot
// Reload into a new release when it's safe: not in a match, a search, a room, a pop-up,
// or halfway through uploading a drawing.
let updates = null;
const safeToReload = () => !match && !online && !searching && !document.querySelector(".modal, .opening") && location.hash.replace(/^#/, "").split("/")[0] !== "draw";

function boot() {
  startChristmasFx();
  updates = watchForUpdates({ canReload: safeToReload });
  const params = new URLSearchParams(location.search);
  const room = params.get("room");
  if (room) { history.replaceState(null, "", `${location.pathname}#challenge/${room.toUpperCase()}`); }
  if (location.hash === "#battle") history.replaceState(null, "", "#home");
  account.onAccountEvents({
    status: state => { const el = document.querySelector("[data-sync]"); if (el) el.textContent = { saving: "⏳", saved: "☁️", offline: "⚠️" }[state] || "☁️"; },
    replaced: () => { toast("Loaded newer progress from your other device."); if (!match && !online) route(); },
    expired: () => { toast("You got logged out. Log in again to keep saving.", "bad"); if (!match && !online) route(); }
  });
  route();
  refreshCatalog();
  account.resume().then(user => {
    syncPresence(); if (user && !match && !online) route(); });
  // An installed app can sit in the background for days without reloading: when it comes
  // back, pull the latest save and cards (new uploads, creator prices, coins from elsewhere).
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", async () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (!hiddenAt || Date.now() - hiddenAt < 30_000) return;
    hiddenAt = 0;
    await Promise.all([account.econ.refresh(), refreshCatalog({ rerender: false })]);
    if (!match && !online && !document.querySelector(".modal")) route();
  });
}

boot();
