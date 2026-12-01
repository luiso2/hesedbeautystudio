self.addEventListener("push", (event) => {
  event.waitUntil(
    self.registration.showNotification("Tu seguimiento con María", {
      body: "Llegó la fecha que acordaste en el estudio. Toca para ver tu tarjeta.",
      tag: "mh-followup",
      icon: "/maria-hesed-icon.png",
    }),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const card = windows.find(
        (w) => new URL(w.url).pathname === "/fidelidad",
      );
      if (card) return card.focus();
      return self.clients.openWindow("/fidelidad?tarjeta=1");
    })(),
  );
});
