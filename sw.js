// 짠딜 서비스 워커. 키워드 알림(푸시)을 받아 띄우는 일만 한다. 화면이나 데이터는 캐시하지 않는다.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// 수집 함수(supabase/functions/zzandeal-collect)가 보내는 내용: { title, body, url, tag }
self.addEventListener("push", (event) => {
  let message = {};
  try { message = event.data ? event.data.json() : {}; } catch { /* 형식이 다르면 기본 문구로 띄운다 */ }
  event.waitUntil(self.registration.showNotification(message.title || "짠딜", {
    body: message.body || "키워드에 맞는 핫딜이 올라왔습니다.",
    tag: message.tag,
    icon: "icon-192.png",
    badge: "icon-192.png",
    data: { url: message.url },
  }));
});

// 알림을 누르면 원글을 연다. 원글 주소가 없으면 짠딜을 연다.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url;
  event.waitUntil(self.clients.openWindow(/^https:\/\//.test(url || "") ? url : self.registration.scope));
});
