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
// iPadOS can present desktop Safari while using a touch screen.
const userAgent = navigator.userAgent;
const ios =
  /iPhone|iPad|iPod/.test(userAgent) ||
  (/Macintosh/.test(userAgent) && navigator.maxTouchPoints > 1);
const deviceWallet = ios
  ? "apple"
  : /Android/i.test(userAgent)
    ? "google"
    : null;
const providerName = { apple: "Apple Wallet", google: "Google Wallet" };

function makeOwner() {
  if (secret) return;
  secret = Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
  try {
    localStorage.setItem(storageKey, secret);
  } catch {}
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
  let message = "";
  if (deviceWallet && !wallet[deviceWallet]) {
    message = providerName[deviceWallet] + " está pendiente de activación.";
    if (ios && member) {
      message +=
        " Para volver a este QR en Safari, toca Compartir y luego Agregar a favoritos.";
    }
  } else if (!wallet.apple && !wallet.google) {
    message =
      "El guardado en Apple Wallet y Google Wallet está pendiente de activación.";
  }
  el("native").textContent = message;
  if (!member) return;
  document.dispatchEvent?.(
    new CustomEvent("mh-card-open", { detail: member.code }),
  );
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
  el("apple").hidden = !wallet.apple || deviceWallet === "google";
  el("google").hidden = !wallet.google || deviceWallet === "apple";
  el("backup").hidden = !secret;
}
async function openCard(fromScan = false) {
  let data = await session(!!secret);
  const openWallet =
    fromScan &&
    !recovery &&
    !navigator.standalone &&
    !globalThis.matchMedia?.("(display-mode: standalone)").matches &&
    !(location.search || "").includes("tarjeta=1") &&
    deviceWallet &&
    data.wallet[deviceWallet] &&
    history.state?.mhWallet !== deviceWallet;
  if (openWallet && !data.member) {
    makeOwner();
    data = await session(true);
  }
  if (secret) {
    try {
      localStorage.setItem(storageKey, secret);
    } catch {}
  }
  show(data);
  if (openWallet && data.member && data.wallet[deviceWallet]) {
    // Returning from Wallet must leave the balance and manual add button usable.
    history.replaceState({ ...history.state, mhWallet: deviceWallet }, "");
    location.assign(el(deviceWallet).href);
  }
}
el("join").onclick = async () => {
  el("join").disabled = true;
  makeOwner();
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
function refresh(fromScan = false) {
  openCard(fromScan).catch((e) => {
    el("status").textContent = e.message;
  });
}
refresh(true);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refresh();
});
setInterval(() => {
  if (!document.hidden && !el("card").hidden)
    session()
      .then(show)
      .catch(() => {});
}, 15000);

el("restore").onclick = () => {
  const link = URL.parse(el("restore-value").value);
  if (
    !link ||
    link.origin !== location.origin ||
    link.pathname !== "/fidelidad" ||
    !/^#[a-f0-9]{64}$/.test(link.hash)
  ) {
    el("status").textContent =
      "Pega el enlace privado que guardaste desde tu tarjeta.";
    return;
  }
  location.replace("/fidelidad?tarjeta=1" + link.hash);
};
