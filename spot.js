/*
 * 광고 칸. 짠딜·짠내항공이 같은 파일을 쓴다(모여락은 lib/ads.ts + components/AdSlot.tsx, components/Mascot.tsx).
 *
 * 광고는 통짜 이미지 배너다. 크기는 가장 흔한 규격을 쓴다.
 *   넓은 화면: 728×90 (리더보드)   좁은 화면(760px 미만): 320×100 (큰 모바일 배너)
 * 이미지는 선명하게 두 배 크기(1456×180, 640×200)로 받는다. 모든 배너 오른쪽 위에 「광고」 표시가 붙는다
 * (배너 그림이 그 자리를 쓰면 광고마다 tag728: "bottom-left" 로 왼쪽 아래에 붙인다).
 *
 * 아래 셋을 한 묶음으로 모아 칸마다 무작위로 하나씩 보여준다. 한 화면의 칸끼리는 겹치지 않게 돌아가며 고른다.
 *   DIRECT  — 직접 받은 광고주 배너 중 게재 기간 안의 것. 이미지는 짠허브 ads/<광고주>/ 에 둔다.
 *             링크에는 어느 서비스·칸에서 왔는지 utm_content 가 붙는다(예: zzandeal-feed).
 *   ADSENSE — client 와 칸 이름별 광고 단위 ID 가 있으면 Google AdSense 한 자리.
 *   HOUSE   — 짠짠의 다른 서비스 배너(모여락·짠내항공·짠딜. 미픽은 알리지 않는다).
 *             이미지는 짠허브 ads/house/, tools/make-house-ads.mjs 로 만든다.
 * 실제 AdSense 를 켤 때는 짠허브(zzanzzan.vercel.app)의 맨 위 주소에 ads.txt 도 올려야 한다.
 *
 * 광고가 광고 차단기에 막히거나(이미지 요청 실패, 화면에서 숨겨짐) 불러오지 못하면,
 * 그 자리를 같은 크기의 회색 바탕으로 바꾸고 짠짠 마스코트 소금통이 "ZZAN !" 하고 외치는 그림만 둔다(글 없음).
 * 광고 자체를 다시 띄우려 하지는 않는다.
 * 그래서 겉 칸과 그림에는 광고와 무관한 이름(zz-spot, zz-mascot)을 쓰고, 이 파일 이름도 spot.js 로 둔다.
 * 그림 원본은 짠허브 mascot/zzan-shaker-blocked.svg (색 있는 마스코트는 mascot/zzan-shaker.svg).
 *
 * 쓰는 법: <div class="zz-spot" data-slot="이름" data-self="이 서비스 이름"></div> 를 두면 이 파일이 채운다.
 * 나중에 만든 칸은 zzanAds.fill(칸) 으로 채운다.
 */
(function () {
  const HUB = "https://zzanzzan.vercel.app";

  // 직접 받은 광고. from·until 은 'YYYY-MM-DD' (비우면 제한 없음).
  const DIRECT = [
    { name: "주상 사주", href: "https://jusang.im/?utm_source=zzanzzan&utm_medium=banner&utm_campaign=saju",
      alt: "주상, 역법관 율이 풀어 드리는 타고난 내 사주 풀이",
      img728: `${HUB}/ads/jusang/saju-728x90.jpg`, img320: `${HUB}/ads/jusang/saju-320x100.jpg` },
    { name: "주상 궁합", href: "https://jusang.im/?utm_source=zzanzzan&utm_medium=banner&utm_campaign=gunghap",
      alt: "주상, 인연관 연화가 풀어 드리는 그 사람과 나의 궁합 풀이",
      img728: `${HUB}/ads/jusang/gunghap-728x90.jpg`, img320: `${HUB}/ads/jusang/gunghap-320x100.jpg` },
    // 728×90 은 오른쪽 위에 찜하기 단추가 있어 「광고」 표시를 왼쪽 아래로 옮긴다(tag728).
    // 출시 전이라 아직 상점 페이지가 없어 Steam 첫 화면으로 보낸다. 상점 주소가 생기면 바꾼다.
    { name: "Oh, Sheet!", href: "https://store.steampowered.com/?utm_source=zzanzzan&utm_medium=banner&utm_campaign=ohsheet",
      alt: "Oh, Sheet! 친구를 책상 밖으로 날려 버려! 최대 8명 온라인 종이 난투, Steam 찜하기",
      img728: `${HUB}/ads/ohsheet/wishlist-728x90.png`, img320: `${HUB}/ads/ohsheet/wishlist-320x100.png`, tag728: "bottom-left" },
  ];

  const ADSENSE = {
    client: "",   // 예: "ca-pub-1234567890123456"
    slots: {},    // 칸 이름 → 광고 단위 ID. 예: { feed: "1234567890" }
  };

  const house = (name, key, href, alt) => ({ name, href, alt, img728: `${HUB}/ads/house/${key}-728x90.png`, img320: `${HUB}/ads/house/${key}-320x100.png` });
  const HOUSE = [
    house("모여락", "moyeorock", `${HUB}/moyeorock`, "모여락 — 친구들 시간 맞추기, 링크 하나면 끝"),
    house("짠내항공", "zzannae-air", `${HUB}/zzannae-air/`, "짠내항공 — 가까운 해외 왕복, 가장 싼 날부터"),
    house("짠딜", "zzandeal", `${HUB}/zzandeal/`, "짠딜 — 흩어진 핫딜, 한곳에서 모아 보기"),
  ];

  const style = document.createElement("style");
  style.textContent = `
    .zz-spot { display: flex; flex-direction: column; align-items: center; gap: 6px; margin: 20px 0; }
    .ad-banner { position: relative; display: block; width: 728px; max-width: 100%; aspect-ratio: 728 / 90; overflow: hidden;
                 border-radius: var(--radius-container, .75rem); box-shadow: var(--shadow-low); background: var(--color-background-muted); }
    .ad-banner img { display: block; width: 100%; height: 100%; object-fit: cover; }
    .ad-tag { position: absolute; top: 10px; right: 14px; padding: 2px 6px; border-radius: var(--radius-full, 999px);
              background: rgb(0 0 0 / 45%); color: #fff; font-size: 10.5px; font-weight: 600; line-height: 1.3; pointer-events: none; }
    @media (min-width: 760px) { .ad-banner.tag-bl .ad-tag { top: auto; right: auto; bottom: 10px; left: 14px; } }
    .ad-label { width: 728px; max-width: 100%; font-size: 11px; line-height: 1; color: var(--color-text-disabled); text-align: right; }
    .ad-box { width: 728px; height: 90px; max-width: 100%; overflow: hidden; }
    .ad-box ins { display: block; width: 100%; height: 100%; }
    @media (max-width: 759px) {
      .ad-banner { width: 320px; aspect-ratio: 320 / 100; }
      @media (min-width: 760px) { .ad-banner.tag-bl .ad-tag { top: auto; right: auto; bottom: 10px; left: 14px; } }
    .ad-label { width: 320px; } .ad-box { width: 320px; height: 100px; }
    }
    /* 짠딜 목록 사이에 들어갈 때는 글 한 줄 자리에 */
    .list > .zz-spot { margin: 0; padding: 14px 20px; border-top: 1px solid var(--color-border); }
    .list > .zz-spot .ad-banner { box-shadow: none; }

    /* 광고가 막혔을 때: 같은 크기의 회색 바탕에 소금통이 "ZZAN !" */
    .zz-mascot { box-sizing: border-box; width: 728px; max-width: 100%; height: 90px; display: grid; place-items: center;
                 border-radius: var(--radius-container, .75rem); background: #e4e4e4; }
    :root[data-theme="dark"] .zz-mascot { background: #2f2f2f; }
    .zz-mascot svg { height: 78px; width: auto; }
    @media (max-width: 759px) { .zz-mascot { width: 320px; height: 100px; } .zz-mascot svg { height: 84px; } }`;
  document.head.appendChild(style);

  let scriptAdded = false;
  function loadAdSense() {
    if (scriptAdded) return;
    scriptAdded = true;
    const script = document.createElement("script");
    script.async = true;
    script.crossOrigin = "anonymous";
    script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(ADSENSE.client)}`;
    script.onerror = () => document.querySelectorAll(".zz-spot ins.adsbygoogle").forEach(ins => showMascot(ins.closest(".zz-spot")));
    document.head.appendChild(script);
  }

  const esc = text => String(text).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const today = () => new Date().toLocaleDateString("sv-SE");
  const SERVICE_KEY = { "짠딜": "zzandeal", "짠내항공": "zzannae-air", "모여락": "moyeorock" };
  let pool = null, turn = 0;

  // 이 화면에서 돌릴 묶음. 처음 한 번 섞어 두고, 칸마다 다음 것을 꺼낸다.
  function getPool(self) {
    if (pool) return pool;
    const now = today();
    pool = [
      ...DIRECT.filter(ad => ad.href && (!ad.from || ad.from <= now) && (!ad.until || now <= ad.until)).map(ad => ({ ...ad, external: true })),
      ...HOUSE.filter(ad => ad.name !== self),
    ];
    if (ADSENSE.client) pool.push({ adsense: true });
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    return pool;
  }

  function withSource(href, slot) {
    const url = new URL(href);
    url.searchParams.set("utm_content", `${SERVICE_KEY[slot.dataset.self] ?? "zzanzzan"}-${slot.dataset.slot}`);
    return url.toString();
  }

  function bannerHtml(ad, external) {
    const rel = external ? ` target="_blank" rel="sponsored noopener"` : "";
    const cls = ad.tag728 === "bottom-left" ? "ad-banner tag-bl" : "ad-banner";
    return `<a class="${cls}" href="${esc(ad.href)}" aria-label="광고: ${esc(ad.alt)}"${rel}>
      <picture><source media="(max-width: 759px)" srcset="${esc(ad.img320)}">
      <img src="${esc(ad.img728)}" alt="${esc(ad.alt)}" width="728" height="90" loading="lazy" decoding="async"></picture>
      <span class="ad-tag">광고</span></a>`;
  }

  const MASCOT_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 210 90" role="img" aria-label="ZZAN!" focusable="false"><g transform="translate(6 2) scale(.72)"><g transform="rotate(14 60 66)"><path d="M38 52h44l5 46a8 8 0 0 1-8 9H41a8 8 0 0 1-8-9z" fill="#cfcfcf"/><path d="M35 80h50l2 18a8 8 0 0 1-8 9H41a8 8 0 0 1-8-9z" fill="#f2f2f2"/><path d="M36 30h48a6 6 0 0 1 6 6v16H30V36a6 6 0 0 1 6-6z" fill="#6a6a6a"/><g fill="#f2f2f2"><circle cx="48" cy="38" r="2.200"/><circle cx="60" cy="38" r="2.200"/><circle cx="72" cy="38" r="2.200"/><circle cx="54" cy="45" r="2.200"/><circle cx="66" cy="45" r="2.200"/></g><path d="M44 66h11M65 66h11" stroke="#555" stroke-width="4" stroke-linecap="round"/><circle cx="50" cy="70.500" r="2.800" fill="#555"/><circle cx="71" cy="70.500" r="2.800" fill="#555"/><ellipse cx="60" cy="81" rx="4.500" ry="3.800" fill="#555"/></g><g fill="#f2f2f2" stroke="#6a6a6a" stroke-width="2.200"><rect x="88" y="18" width="7" height="7" rx="1.500" transform="rotate(20 91 21)"/><rect x="100" y="30" width="6" height="6" rx="1.500" transform="rotate(-12 103 33)"/><rect x="96" y="8" width="5" height="5" rx="1.200"/></g></g><path d="M112 20h80a10 10 0 0 1 10 10v24a10 10 0 0 1-10 10h-74l-13 9 5-12a10 10 0 0 1-8-10V30a10 10 0 0 1 10-10z" fill="#f6f6f6" stroke="#6a6a6a" stroke-width="2.500" stroke-linejoin="round"/><text x="152" y="50" text-anchor="middle" font-family="Pretendard Variable, Pretendard, system-ui, sans-serif" font-size="22" font-weight="800" letter-spacing="1" fill="#555">ZZAN !</text></svg>';

  // 광고 대신 회색 바탕에 소금통 그림만 보여준다. 글은 넣지 않는다.
  function showMascot(slot) {
    if (slot.dataset.mascot) return;
    slot.dataset.mascot = "1";
    slot.innerHTML = `<div class="zz-mascot">${MASCOT_SVG}</div>`;
  }

  // 광고가 막혔는지 살핀다: 이미지 요청이 실패했거나, 차단기가 화면에서 숨겼거나, AdSense 가 비어 있으면.
  function watch(slot) {
    const img = slot.querySelector(".ad-banner img");
    if (img) img.addEventListener("error", () => showMascot(slot), { once: true });
    const check = () => {
      if (slot.dataset.mascot) return;
      if (!slot.isConnected) { setTimeout(check, 2500); return; }  // 짠딜 목록 속 칸은 목록이 그려진 뒤에 붙는다
      const ad = slot.querySelector(".ad-banner, .ad-box");
      const ins = slot.querySelector("ins.adsbygoogle");
      const hidden = !ad || ad.offsetHeight === 0 || getComputedStyle(ad).display === "none" || getComputedStyle(ad).visibility === "hidden";
      const broken = img && img.complete && img.naturalWidth === 0;
      const empty = ins && (ins.dataset.adStatus === "unfilled" || ins.offsetHeight === 0 || !ins.querySelector("iframe"));
      if (hidden || broken || empty) showMascot(slot);
    };
    setTimeout(check, 2500);
  }

  function fill(slot) {
    if (!slot || slot.dataset.filled) return;
    slot.dataset.filled = "1";

    const list = getPool(slot.dataset.self);
    const ad = list[turn++ % list.length];
    const unit = ad.adsense && ADSENSE.slots[slot.dataset.slot];
    if (unit) {
      slot.innerHTML = `<span class="ad-label">광고</span><div class="ad-box"><ins class="adsbygoogle" data-ad-client="${esc(ADSENSE.client)}" data-ad-slot="${esc(unit)}"></ins></div>`;
      loadAdSense();
      try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch { /* 막혀 있으면 소금통이 나온다 */ }
      watch(slot);
      return;
    }

    // 이 칸에 AdSense 단위가 없으면 짠짠 서비스 배너로 채운다.
    const shown = ad.adsense ? HOUSE.find(item => item.name !== slot.dataset.self) : ad;
    slot.innerHTML = bannerHtml(shown.external ? { ...shown, href: withSource(shown.href, slot) } : shown, shown.external);
    watch(slot);
  }

  window.zzanAds = { fill };
  const fillAll = () => document.querySelectorAll(".zz-spot[data-slot]").forEach(fill);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fillAll); else fillAll();
})();
