// Живая сцена в профиле (новогоднее оформление, см. winter.css). Видео играет, только пока профиль на экране.
(() => {
  if (!document.documentElement.classList.contains("ny")) return;
  // окно выигрыша: подарок, отрендеренный прямо в сцене. a — без снега, b — снег уже осел. Вызывается из core.js (showPrize)
  const slug = (n) => n.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9]+/g, "-");
  window.nyPrize = (box, gift, plain) => {
    const base = `img/winter/gifts/${slug(gift.gift)}`, a = new Image(), b = new Image();
    a.className = "np-a"; b.className = "np-b"; a.alt = b.alt = ""; a.draggable = b.draggable = false;
    box.classList.add("ny-prize"); box.replaceChildren(a, b, document.createElement("i"), document.createElement("i"));
    a.src = base + "-a.webp"; b.src = base + "-b.webp";
    Promise.all([a.decode(), b.decode()]).then(() => { if (a.parentNode === box) { void box.offsetWidth; box.classList.add("go"); } })
      .catch(() => { if (a.parentNode === box) { box.classList.remove("ny-prize"); plain(); } });      // нового подарка ещё нет среди рендеров
  };

  const page = document.getElementById("pageProfile"), box = document.getElementById("nyScene"), duck = document.getElementById("nyDuck");
  if (!page || !box) return;
  const video = box.querySelector("video"), calm = matchMedia("(prefers-reduced-motion: reduce)");
  const still = () => calm.matches || !!(navigator.connection && navigator.connection.saveData);   // тогда остаётся картинка
  box.querySelectorAll("[data-src]").forEach((el) => { if (el.tagName === "IMG") el.src = el.dataset.src; });
  video.poster = video.dataset.poster;
  let seen = true;
  const sync = () => {
    const on = !page.hidden && seen && !document.hidden && !still();
    if (!on) return video.pause();
    if (!video.src) video.src = video.dataset.src;
    video.play().catch(() => {});                    // экономия заряда на айфоне: останется картинка
  };
  new MutationObserver(sync).observe(page, { attributes: true, attributeFilter: ["hidden", "class"] });
  new IntersectionObserver((e) => { seen = e[e.length - 1].isIntersecting; sync(); }).observe(box);
  document.addEventListener("visibilitychange", sync);
  calm.addEventListener && calm.addEventListener("change", sync);
  // нажали на утку: она чихает
  duck.addEventListener("click", () => {
    if (still() || !video.duration || (video.currentTime > 4.4 && video.currentTime < 7)) return;
    video.currentTime = 4.5; video.play().catch(() => {});
    if (window.App && App.hap) setTimeout(() => App.hap._i("light"), 950);
  });
  sync();
})();
