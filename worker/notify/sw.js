self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("push", (e) => {
  const { status, id } = e.data.json();
  const body =
    status === "test"
      ? "테스트 알림이 도착했어요."
      : status === "complete"
        ? "맡겨 주신 작업이 끝났어요."
        : "작업을 마치지 못했어요. 기록을 확인해 주세요.";
  e.waitUntil(
    self.registration.showNotification("햄치", {
      body,
      icon: "/notify/hamchi.png",
      data: { id },
      tag: id || "test",
    }),
  );
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const { id } = e.notification.data;
  e.waitUntil(
    self.clients.openWindow(
      "/notify/" + (/^[a-f0-9-]{36}$/.test(id) ? "#" + id : ""),
    ),
  );
});
