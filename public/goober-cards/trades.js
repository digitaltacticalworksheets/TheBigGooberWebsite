// Card trades with friends (logged-in players only). The game server checks every
// offer and swaps the cards for both players when one is accepted.
import { sessionToken } from "./account.js";

async function call(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(`/api/trades${path}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${sessionToken()}` },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store"
    });
  } catch {
    return { ok: false, error: "Can't reach the server. Check your connection." };
  }
  const data = await res.json().catch(() => ({}));
  return res.ok ? { ok: true, ...data } : { ok: false, status: res.status, ...data, error: data.error || "That didn't work." };
}

export const tradesApi = {
  list: () => call(""),
  cardsOf: friendId => call(`/cards/${encodeURIComponent(friendId)}`),
  offer: (to, give, want) => call("/offer", { method: "POST", body: { to, give, want } }),
  accept: id => call("/accept", { method: "POST", body: { id } }),
  decline: id => call("/decline", { method: "POST", body: { id } }),
  cancel: id => call("/cancel", { method: "POST", body: { id } })
};
