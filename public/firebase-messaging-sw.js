importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "AIzaSyCDD1t1YWOvlrORayxwA-m9wdJSZyE4HGs",
  authDomain: "configurador-rol.firebaseapp.com",
  projectId: "configurador-rol",
  messagingSenderId: "655993696182",
  appId: "1:655993696182:web:2568ea7fc7b421543ddb17"
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage(payload => {
  const data = payload.data || {};
  const notification = payload.notification || {};
  return self.registration.showNotification(notification.title || data.title || "Calendario actualizado", {
    body: notification.body || data.body || "Hay novedades en uno de tus calendarios.",
    data: { url: data.url || "/" }
  });
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/", self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(clients => {
    const existing = clients.find(client => new URL(client.url).origin === self.location.origin);
    if (existing) {
      existing.navigate(target);
      return existing.focus();
    }
    return self.clients.openWindow(target);
  }));
});
