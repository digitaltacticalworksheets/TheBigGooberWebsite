// December only (the <head> script in index.html adds html.christmas): snowfall, string
// lights, a Santa hat on the logo, and a countdown banner on the home screen.
export const isChristmas = () => document.documentElement.classList.contains("christmas");

// The snow lives outside #app so screen changes don't restart it.
export function startChristmasFx() {
  if (!isChristmas() || document.querySelector(".xmas-fx")) return;
  const fx = document.createElement("div");
  fx.className = "xmas-fx";
  fx.setAttribute("aria-hidden", "true");
  fx.innerHTML = Array.from({ length: 28 }, (_, i) => {
    const d = 9 + ((i * 13) % 12);
    const sway = ((i % 2) ? 1 : -1) * (2 + (i % 5));
    return `<span class="flake" style="--x:${(i * 37) % 100}vw;--s:${(0.6 + ((i * 7) % 10) / 10).toFixed(2)};--d:${d}s;--delay:${-((i * 5.3) % d).toFixed(1)}s;--sway:${sway}vw">${i % 3 ? "❄" : "•"}</span>`;
  }).join("") + `<div class="drift"></div>`;
  document.body.prepend(fx);
}

export function christmasLightsHTML(count = 16) {
  if (!isChristmas()) return "";
  return `<div class="xmas-lights" aria-hidden="true">${Array.from({ length: count }, (_, i) => `<i style="--i:${i}"></i>`).join("")}</div>`;
}

export function christmasBannerHTML() {
  if (!isChristmas()) return "";
  return `<div class="xmas-banner">🎄 <b>Merry Goob-mas!</b> <span>${countdownText()}</span></div>`;
}

function countdownText() {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((new Date(now.getFullYear(), 11, 25) - today) / 86400000);
  if (days > 1) return `${days} sleeps until Christmas. Rip some packs while you wait.`;
  if (days === 1) return "Christmas Eve! One more sleep.";
  if (days === 0) return "It's Christmas! Go open your packs.";
  return "Happy holidays from every Goober.";
}
