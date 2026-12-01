const el = (id) => document.getElementById(id);
const storageKey = "mh-fidelity-key";
let secret = "";
try {
  secret = localStorage.getItem(storageKey) || "";
} catch {}
const recovery = location.hash.slice(1);
if (/^[a-f0-9]{64}$/.test(recovery)) {
  secret = recovery;
  history.replaceState(null, "", location.pathname);
}
async function session(create = false) {
  const options = create
    ? {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ owner: secret }),
      }
    : {};
  const res = await fetch("/api/loyalty/session", {
    ...options,
    cache: "no-store",
  });
  if (!res.ok)
    throw Error(
      res.status === 429
        ? "Demasiados intentos. Vuelve a intentarlo en un minuto."
        : "No pudimos abrir la tarjeta. Vuelve a intentarlo.",
    );
  return res.json();
}
function show(data) {
  const { member, program, wallet } = data;
  el("welcome").hidden = !!member;
  el("card").hidden = !member;
  el("status").textContent = "";
  if (!member) return;
  el("balance").textContent = member.stamps;
  el("code").textContent = member.code;
  if (!el("qr").getAttribute("src")) el("qr").src = "/api/loyalty/qr";
  el("reward").textContent = program
    ? program.reward + " · " + program.goal + " sellos"
    : "";
  el("rules").textContent = program
    ? program.qualifying_visit
    : "Presenta este QR en el estudio para registrar tu visita.";
  el("ready").hidden = !program || member.stamps < program.goal;
  el("ready").textContent =
    "Tienes un premio disponible. Pídelo en el estudio.";
  const dots = el("dots");
  dots.replaceChildren();
  if (program)
    for (let i = 0; i < program.goal; i++) {
      const dot = document.createElement("i");
      if (i < member.stamps) dot.className = "on";
      dots.append(dot);
    }
  el("apple").hidden = !wallet.apple;
  el("google").hidden = !wallet.google;
  el("native").textContent =
    !wallet.apple && !wallet.google
      ? "Tu tarjeta ya funciona aquí. El guardado en Apple Wallet y Google Wallet está pendiente de activación."
      : "";
  el("backup").hidden = !secret;
}
async function openCard() {
  const data = await session(!!secret);
  if (secret) {
    try {
      localStorage.setItem(storageKey, secret);
    } catch {}
  }
  show(data);
}
el("join").onclick = async () => {
  el("join").disabled = true;
  if (!secret) {
    secret = Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) =>
      v.toString(16).padStart(2, "0"),
    ).join("");
    try {
      localStorage.setItem(storageKey, secret);
    } catch {}
  }
  try {
    await openCard();
  } catch (e) {
    el("status").textContent = e.message;
  } finally {
    el("join").disabled = false;
  }
};
el("backup").onclick = async () => {
  const link = location.origin + "/fidelidad#" + secret;
  try {
    await navigator.clipboard.writeText(link);
    el("status").textContent =
      "Enlace privado copiado. Guárdalo para recuperar esta tarjeta.";
  } catch {
    el("recovery").hidden = false;
    el("recovery").value = link;
    el("recovery").select();
  }
};
function refresh() {
  openCard().catch((e) => {
    el("status").textContent = e.message;
  });
}
refresh();
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refresh();
});
setInterval(() => {
  if (!document.hidden && !el("card").hidden)
    session()
      .then(show)
      .catch(() => {});
}, 15000);
