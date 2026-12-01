const el = (id) => document.getElementById(id);
const keyName = "hesed-booking-admin";
let key = sessionStorage.getItem(keyName) || "",
  current = null,
  policy = null;
const status = (msg) => {
  el("status").textContent = msg;
};
const scanned = () => {
  const value = location.hash.slice(1).toUpperCase();
  if (/^MH-[A-F0-9]{12}$/.test(value)) el("number").value = value;
};
async function api(path, body) {
  const res = await fetch("/api/admin/loyalty/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  if (!res.ok) {
    const error = new Error(
      {
        401: "Comprueba tu clave de acceso.",
        404: "No encontramos esa tarjeta.",
        409: "La tarjeta o el programa ha cambiado. Revisa el saldo actualizado.",
      }[res.status] || "No se pudo completar. Revisa tu conexión.",
    );
    error.status = res.status;
    throw error;
  }
  return res.json();
}
function program(p) {
  policy = p;
  el("configure").hidden = !!p;
  el("policy").textContent = p
    ? "Premio por " +
      p.goal +
      " sellos: " +
      p.reward +
      ". " +
      p.qualifying_visit
    : "";
}
function member(m) {
  current = m;
  el("card").hidden = !m;
  if (m) {
    el("summary").textContent =
      m.stamps + (m.stamps === 1 ? " sello" : " sellos");
    el("detail").textContent = m.code;
    el("redeem").hidden = !policy || m.stamps < policy.goal;
  }
}
async function find() {
  const code = el("number").value.trim().toUpperCase();
  member(null);
  const data = await api(encodeURIComponent(code));
  program(data.program);
  member(data.member);
}
async function enter() {
  const data = await api("program");
  program(data.program);
  sessionStorage.setItem(keyName, key);
  el("key").value = "";
  el("login").hidden = true;
  el("staff").hidden = false;
  scanned();
  if (el("number").value) await find();
}
el("login").onsubmit = async (e) => {
  e.preventDefault();
  key = el("key").value.trim();
  status("");
  try {
    await enter();
  } catch (err) {
    status(err.message);
  }
};
el("logout").onclick = () => {
  sessionStorage.removeItem(keyName);
  location.reload();
};
el("find").onsubmit = async (e) => {
  e.preventDefault();
  status("");
  try {
    await find();
  } catch (err) {
    status(err.message);
  }
};
el("number").oninput = () => member(null);
el("configure").onsubmit = async (e) => {
  e.preventDefault();
  if (!confirm("¿Publicar este premio para las clientas?")) return;
  try {
    const d = await api("program", {
      goal: Number(el("goal").value),
      reward: el("reward").value,
      qualifying_visit: el("rule").value,
    });
    program(d.program);
    member(current);
    status("Premio publicado.");
  } catch (err) {
    status(err.message);
  }
};
async function change(action) {
  if (!current) return;
  if (
    action === "redeem" &&
    !confirm("¿Entregar el premio y descontar " + policy.goal + " sellos?")
  )
    return;
  const code = current.code;
  const buttons = [el("stamp"), el("redeem")];
  buttons.forEach((b) => (b.disabled = true));
  try {
    const d = await api(code + "/" + action, {
      version: current.version,
      requestId: crypto.randomUUID(),
    });
    member(d.member);
    status(action === "visit" ? "Visita registrada." : "Premio canjeado.");
  } catch (err) {
    status(err.message);
    try {
      await find();
    } catch {
      member(null);
    }
  } finally {
    buttons.forEach((b) => (b.disabled = false));
  }
}
el("stamp").onclick = () => change("visit");
el("redeem").onclick = () => change("redeem");
window.addEventListener("hashchange", () => {
  scanned();
  if (!el("staff").hidden) find().catch((err) => status(err.message));
});
scanned();
if (key) enter().catch((err) => status(err.message));
