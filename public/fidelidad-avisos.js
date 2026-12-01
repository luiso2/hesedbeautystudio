const el = (id) => document.getElementById(id);
const applePhone =
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const homeScreen =
  navigator.standalone || matchMedia("(display-mode: standalone)").matches;
const day = (iso) =>
  new Intl.DateTimeFormat("es-US", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(iso + "T12:00:00Z"));
let registration,
  subscription,
  publicKey,
  rendered,
  busy = false,
  loading = false;
async function api(path, body) {
  const result = await fetch(
    "/api/loyalty/" + path,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : { cache: "no-store" },
  );
  if (!result.ok) throw Error("unavailable");
  return result.json();
}
function render(visits) {
  const serialized = JSON.stringify(visits);
  if (serialized === rendered) return;
  rendered = serialized;
  el("my-last").textContent = visits.length
    ? "Último servicio · " + visits[0].service
    : "Tus servicios aparecerán aquí cuando María registre una visita.";
  const items = [];
  for (const visit of visits
    .filter((v) => v.followup)
    .sort((a, b) => a.followup.localeCompare(b.followup))) {
    const li = document.createElement("li");
    li.append(visit.service + " · " + day(visit.followup));
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "secondary";
    cancel.textContent = "Cancelar este aviso";
    cancel.onclick = async () => {
      cancel.disabled = true;
      try {
        render((await api("followups/cancel", { id: visit.id })).visits);
        el("push-status").textContent = "Aviso cancelado.";
      } catch {
        el("push-status").textContent =
          "No pudimos cancelar el aviso. Inténtalo de nuevo.";
        cancel.disabled = false;
      }
    };
    li.append(cancel);
    items.push(li);
  }
  el("my-dates").replaceChildren(...items);
}
function pushControls() {
  if (!publicKey) return;
  if (applePhone && !homeScreen) {
    el("push-help").textContent =
      "Para recibir avisos en iPhone, abre esta tarjeta en Safari, toca Compartir y «Añadir a pantalla de inicio». Abre el icono y activa los avisos. Guarda primero tu enlace privado por si necesitas recuperar la tarjeta.";
    return;
  }
  if (
    !registration ||
    !("PushManager" in window) ||
    !("Notification" in window)
  )
    return;
  el("push-help").textContent =
    "Puedes recibir un aviso en este dispositivo el día que acuerdes con María.";
  el("push-toggle").hidden = false;
  el("push-toggle").textContent = subscription
    ? "Desactivar avisos en este dispositivo"
    : "Activar avisos en este dispositivo";
}
document.addEventListener("mh-card-open", async () => {
  if (loading || busy) return;
  loading = true;
  try {
    const data = await api("followups");
    render(data.visits);
    publicKey = data.pushKey;
    if (
      publicKey &&
      (!applePhone || homeScreen) &&
      "serviceWorker" in navigator &&
      "PushManager" in window
    ) {
      if (!registration) {
        await navigator.serviceWorker.register("/fidelidad-sw.js", {
          scope: "/fidelidad",
        });
        registration = await navigator.serviceWorker.ready;
      }
      subscription = await registration.pushManager.getSubscription();
    }
    pushControls();
  } catch {
    el("push-status").textContent =
      "No pudimos actualizar los datos de seguimiento.";
  } finally {
    loading = false;
  }
});
el("push-toggle").onclick = async () => {
  if (!registration || busy) return;
  busy = true;
  el("push-toggle").disabled = true;
  try {
    if (subscription) {
      await api("device", { enabled: false, endpoint: subscription.endpoint });
      await subscription.unsubscribe();
      subscription = null;
      el("push-status").textContent =
        "Avisos desactivados en este dispositivo.";
    } else {
      if ((await Notification.requestPermission()) !== "granted") {
        el("push-status").textContent =
          "Para recibir avisos, permite las notificaciones en los ajustes de este dispositivo.";
        return;
      }
      const key = Uint8Array.from(
        atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")),
        (c) => c.charCodeAt(0),
      );
      const device = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key,
      });
      try {
        await api("device", { enabled: true, endpoint: device.endpoint });
      } catch (error) {
        await device.unsubscribe();
        throw error;
      }
      subscription = device;
      el("push-status").textContent =
        "Listo. Recibirás los recordatorios que acuerdes con María.";
    }
  } catch {
    el("push-status").textContent =
      "No pudimos cambiar los avisos. Revisa tu conexión y vuelve a intentarlo.";
  } finally {
    busy = false;
    el("push-toggle").disabled = false;
    pushControls();
  }
};
