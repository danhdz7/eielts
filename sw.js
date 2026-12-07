// Service worker: chạy offline. Tăng số VERSION mỗi lần sửa app để máy cập nhật.
var VERSION = "ielts-v126";
var ICONS3D = ["./bot-fable.webp", "./bot-isabella.webp", "./bot-lewis.webp", "./bot-liam.webp", "./bot-lily.webp", "./bot-nicole.webp", "./bot-nova.webp", "./bot-onyx.webp", "./bot-puck.webp", "./bot-sarah.webp", "./bot-sky.webp", "./i-calendar.webp", "./i-chest.webp", "./i-freeze.webp", "./i-stopwatch.webp", "./i-abc.webp", "./i-arts.webp", "./i-bell.webp", "./i-bolt.webp", "./i-book.webp", "./i-building.webp", "./i-business.webp", "./i-cards.webp", "./i-clothes.webp", "./i-coin.webp", "./i-comm.webp", "./i-compass.webp", "./i-crown.webp", "./i-development.webp", "./i-education.webp", "./i-energy.webp", "./i-environment.webp", "./i-family.webp", "./i-fire.webp", "./i-fit.webp", "./i-flag.webp", "./i-food.webp", "./i-friends.webp", "./i-furniture.webp", "./i-gem.webp", "./i-gift.webp", "./i-glasses.webp", "./i-globe.webp", "./i-grammar.webp", "./i-green.webp", "./i-growing.webp", "./i-h_bubble.webp", "./i-h_earth.webp", "./i-h_mascot.webp", "./i-h_ringed.webp", "./i-headphones.webp", "./i-health.webp", "./i-healthy.webp", "./i-history.webp", "./i-housing.webp", "./i-infotech.webp", "./i-law.webp", "./i-lifestyle.webp", "./i-lock.webp", "./i-lookup.webp", "./i-medal.webp", "./i-media.webp", "./i-medicine.webp", "./i-mega.webp", "./i-mic-v2.webp", "./i-modern.webp", "./i-money.webp", "./i-natural.webp", "./i-notebook.webp", "./i-pairs.webp", "./i-pen.webp", "./i-phrases.webp", "./i-pie.webp", "./i-routine.webp", "./i-shield.webp", "./i-shopping.webp", "./i-space.webp", "./i-speak.webp", "./i-sports.webp", "./i-star.webp", "./i-student.webp", "./i-target.webp", "./i-task1.webp", "./i-technology.webp", "./i-tourism.webp", "./i-transport.webp", "./i-travel.webp", "./i-trophy.webp", "./i-urban.webp", "./i-verbs.webp", "./i-work.webp", "./bot-heart.webp", "./bot-bella.webp", "./bot-emma.webp", "./bot-alice.webp", "./bot-michael.webp", "./bot-adam.webp", "./bot-daniel.webp", "./bot-george.webp"];
var SCENES = ["./sc-s1.webp", "./sc-s2.webp", "./sc-s3.webp", "./sc-s4.webp", "./sc-s5.webp", "./sc-s6.webp", "./sc-d1.webp", "./sc-d2.webp", "./sc-d3.webp", "./sc-d4.webp", "./sc-d5.webp", "./sc-d6.webp", "./sc-d7.webp", "./sc-d8.webp", "./sc-d9.webp", "./sc-d10.webp", "./sc-sb1.webp", "./sc-d11.webp", "./sc-d12.webp", "./sc-d13.webp", "./sc-d14.webp", "./sc-d15.webp", "./sc-d16.webp", "./sc-d17.webp", "./sc-d18.webp", "./mascot-idle.webp", "./mascot-listening.webp", "./mascot-speaking.webp", "./mascot-correct.webp", "./mascot-saved.webp", "./mascot-wrong.webp", "./mascot-celebrate.webp", "./mascot-greet.webp"];
var SHELL = ["./", "./index.html", "./manifest.json", "./questions.json", "./words.json", "./dialogues.json", "./exam.json", "./scenarios.json", "./task1.json", "./grammar.json", "./cefr.json", "./ipa.json", "./lint.json", "./collocations.json", "./shadowing.json", "./ideas.json", "./aud/sets.json", "./aud/order.txt", "./aud/idx_q1.txt", "./aud/order_q1.txt", "./aud/idx_q2.txt", "./aud/order_q2.txt", "./aud/idx_q3.txt", "./aud/order_q3.txt", "./aud/idx_q4.txt", "./aud/order_q4.txt",
  "./icon-192.png", "./icon-512.png", "./apple-touch-icon.png"].concat(ICONS3D).concat(SCENES);

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) {
    return Promise.all(SHELL.map(function (u) { return c.add(u).catch(function () {}); }));
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== VERSION && /^ielts-/.test(k); }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
// Mạng trước nhưng chỉ chờ tối đa 4 giây: mạng yếu thì dùng bản đã lưu ngay, bản mới vẫn tải ngầm để lần sau có.
self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  // Bộ chấm giọng (Whisper, thư viện ONNX): lấy từ máy trước, chưa có thì tải rồi lưu lại
  if (/\/(models\/|ort-wasm|transformers\.min\.js)/.test(new URL(req.url).pathname)) {
    e.respondWith(caches.open("eielts-lib").then(function (c) {
      return c.match(req.url).then(function (hit) {
        return hit || fetch(req.url).then(function (res) { if (res && res.ok) c.put(req.url, res.clone()); return res; });
      });
    }));
    return;
  }
  // Giọng đọc thu sẵn: lấy từ máy trước (phát ngay, dùng offline), chưa có thì tải rồi lưu lại
  if (/\/aud\/[a-z0-9]+\/[0-9a-f]+\.bin$/.test(new URL(req.url).pathname)) {
    e.respondWith(caches.open("eielts-aud").then(function (c) {
      return c.match(req.url).then(function (hit) {
        return hit || fetch(req.url).then(function (res) { if (res && res.ok) c.put(req.url, res.clone()); return res; });
      });
    }));
    return;
  }
  e.respondWith(new Promise(function (resolve) {
    var done = false;
    function give(r) { if (!done && r) { done = true; resolve(r); return true; } return false; }
    var timer = setTimeout(function () { caches.match(req).then(give); }, 4000);
    fetch(req).then(function (res) {
      clearTimeout(timer);
      if (res && res.ok) { var copy = res.clone(); caches.open(VERSION).then(function (c) { c.put(req, copy); }); }
      give(res);
    }).catch(function () {
      clearTimeout(timer);
      caches.match(req).then(function (r) { if (!give(r)) caches.match("./index.html").then(function (f) { if (!give(f)) { done = true; resolve(Response.error()); } }); });
    });
  }));
});
