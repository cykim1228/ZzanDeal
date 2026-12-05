// 짠딜 서비스 워커. 화면(index.html)이 띄운 키워드 알림을 눌렀을 때 원글을 여는 일만 한다.
// 화면이나 데이터는 캐시하지 않는다.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// 알림을 누르면 원글을 연다. 원글 주소가 없으면 짠딜을 연다.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url;
  event.waitUntil(self.clients.openWindow(/^https:\/\//.test(url || "") ? url : self.registration.scope));
});
