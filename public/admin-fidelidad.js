const el = (id) => document.getElementById(id);
const keyName = "hesed-booking-admin";
let services = [];
const groups = {
  corporal: "Corporal",
  facial: "Faciales",
  fibroblast: "Fibroblast",
  cejas: "Cejas, pestañas y depilación",
};
function loadMenu(list) {
  services = list;
  const select = el("service");
  select.replaceChildren(new Option("Selecciona el servicio", ""));
  for (const [id, label] of Object.entries(groups)) {
    const group = document.createElement("optgroup");
    group.label = label;
    for (const s of list.filter((s) => s.category === id))
      group.append(new Option(s.name, s.id));
    select.append(group);
  }
}
function updateSchedule() {
  el("schedule").hidden = !el("agree").checked;
  el("day-label").hidden = el("interval").value !== "date";
}
function resetPlan() {
  const service = services.find((s) => s.id === el("service").value);
  el("variant-label").hidden = !service?.options.length;
  el("variant").replaceChildren(
    new Option("Selecciona una opción", ""),
    ...(service?.options || []).map((o) => new Option(o.name, o.id)),
  );
  el("agree").checked = false;
  el("interval").value = service?.suggested || "date";
  el("day").value = "";
  updateSchedule();
}
el("service").onchange = resetPlan;
el("agree").onchange = el("interval").onchange = updateSchedule;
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
        400: "Comprueba el servicio, la opción y la fecha. Elige un día futuro dentro de los próximos doce meses.",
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
function member(m, visits) {
  current = m;
  el("card").hidden = !m;
  if (m) {
    el("summary").textContent =
      m.stamps + (m.stamps === 1 ? " sello" : " sellos");
    el("detail").textContent = m.code;
    if (visits) {
      const last = visits[0];
      el("last-visit").textContent = last
        ? "Último servicio · " +
          last.service +
          (last.followup
            ? " · Seguimiento " + last.followup.split("-").reverse().join("/")
            : "")
        : "";
      el("service").value = "";
      resetPlan();
    }
    el("redeem").hidden = !policy || m.stamps < policy.goal;
  }
}
async function find() {
  const code = el("number").value.trim().toUpperCase();
  member(null);
  const data = await api(encodeURIComponent(code));
  program(data.program);
  member(data.member, data.visits);
}
async function enter() {
  const [data, menu] = await Promise.all([api("program"), api("services")]);
  loadMenu(menu.services);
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
  const extra = {};
  if (action === "visit") {
    const service = services.find((s) => s.id === el("service").value);
    if (!service) {
      status("Selecciona el servicio que se realizó.");
      el("service").focus();
      return;
    }
    extra.serviceId = service.id;
    if (service.options.length) {
      extra.optionId = el("variant").value;
      if (!extra.optionId) {
        status("Selecciona la opción del servicio.");
        el("variant").focus();
        return;
      }
    }
    if (el("agree").checked) {
      extra.followup = {
        consent: true,
        interval: el("interval").value,
        date: el("day").value,
      };
      if (extra.followup.interval === "date" && !extra.followup.date) {
        status("Selecciona la fecha acordada.");
        el("day").focus();
        return;
      }
    }
  }
  const code = current.code;
  const buttons = [el("stamp"), el("redeem")];
  buttons.forEach((b) => (b.disabled = true));
  try {
    const d = await api(code + "/" + action, {
      ...extra,
      version: current.version,
      requestId: crypto.randomUUID(),
    });
    if (current?.code !== code) return;
    member(d.member, d.visits);
    status(
      action === "visit"
        ? extra.followup
          ? "Visita registrada y seguimiento programado."
          : "Visita registrada."
        : "Premio canjeado.",
    );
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
