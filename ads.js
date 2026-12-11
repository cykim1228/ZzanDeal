/*
 * 광고 칸. 짠딜·짠내항공이 같은 파일을 쓴다(모여락은 lib/ads.ts + components/AdSlot.tsx).
 *
 * 광고는 통짜 이미지 배너다. 크기는 가장 흔한 규격을 쓴다.
 *   넓은 화면: 728×90 (리더보드)   좁은 화면(760px 미만): 320×100 (큰 모바일 배너)
 * 이미지는 선명하게 두 배 크기(1456×180, 640×200)로 받는다. 모든 배너 오른쪽 위에 「광고」 표시가 붙는다.
 *
 * 아래 셋을 한 묶음으로 모아 칸마다 무작위로 하나씩 보여준다. 한 화면의 칸끼리는 겹치지 않게 돌아가며 고른다.
 *   DIRECT  — 직접 받은 광고주 배너 중 게재 기간 안의 것. 이미지는 짠허브 ads/<광고주>/ 에 둔다.
 *             링크에는 어느 서비스·칸에서 왔는지 utm_content 가 붙는다(예: zzandeal-feed).
 *   ADSENSE — client 와 칸 이름별 광고 단위 ID 가 있으면 Google AdSense 한 자리.
 *   HOUSE   — 짠짠의 다른 서비스 배너(모여락·짠내항공·짠딜. 미픽은 알리지 않는다).
 *             이미지는 짠허브 ads/house/, tools/make-house-ads.mjs 로 만든다.
 * 실제 AdSense 를 켤 때는 짠허브(zzanzzan.vercel.app)의 맨 위 주소에 ads.txt 도 올려야 한다.
 *
 * 쓰는 법: <aside class="ad" data-slot="이름" data-self="이 서비스 이름"></aside> 를 두면 이 파일이 채운다.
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
    .ad { display: flex; flex-direction: column; align-items: center; gap: 6px; margin: 20px 0; }
    .ad-banner { position: relative; display: block; width: 728px; max-width: 100%; aspect-ratio: 728 / 90; overflow: hidden;
                 border-radius: var(--radius-container, .75rem); box-shadow: var(--shadow-low); background: var(--color-background-muted); }
    .ad-banner img { display: block; width: 100%; height: 100%; object-fit: cover; }
    .ad-tag { position: absolute; top: 10px; right: 14px; padding: 2px 6px; border-radius: var(--radius-full, 999px);
              background: rgb(0 0 0 / 45%); color: #fff; font-size: 10.5px; font-weight: 600; line-height: 1.3; pointer-events: none; }
    .ad-label { width: 728px; max-width: 100%; font-size: 11px; line-height: 1; color: var(--color-text-disabled); text-align: right; }
    .ad-box { width: 728px; height: 90px; max-width: 100%; overflow: hidden; }
    .ad-box ins { display: block; width: 100%; height: 100%; }
    @media (max-width: 759px) {
      .ad-banner { width: 320px; aspect-ratio: 320 / 100; }
      .ad-label { width: 320px; } .ad-box { width: 320px; height: 100px; }
    }
    /* 짠딜 목록 사이에 들어갈 때는 글 한 줄 자리에 */
    .list > .ad { margin: 0; padding: 14px 20px; border-top: 1px solid var(--color-border); }
    .list > .ad .ad-banner { box-shadow: none; }`;
  document.head.appendChild(style);

  let scriptAdded = false;
  function loadAdSense() {
    if (scriptAdded) return;
    scriptAdded = true;
    const script = document.createElement("script");
    script.async = true;
    script.crossOrigin = "anonymous";
    script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(ADSENSE.client)}`;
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
      ...DIRECT.filter(ad => (!ad.from || ad.from <= now) && (!ad.until || now <= ad.until)).map(ad => ({ ...ad, external: true })),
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
    return `<a class="ad-banner" href="${esc(ad.href)}"${rel}>
      <picture><source media="(max-width: 759px)" srcset="${esc(ad.img320)}">
      <img src="${esc(ad.img728)}" alt="${esc(ad.alt)}" width="728" height="90" loading="lazy" decoding="async"></picture>
      <span class="ad-tag">광고</span></a>`;
  }

  function fill(slot) {
    if (!slot || slot.dataset.filled) return;
    slot.dataset.filled = "1";
    slot.setAttribute("aria-label", "광고");

    const list = getPool(slot.dataset.self);
    const ad = list[turn++ % list.length];
    const unit = ad.adsense && ADSENSE.slots[slot.dataset.slot];
    if (unit) {
      slot.innerHTML = `<span class="ad-label">광고</span><div class="ad-box"><ins class="adsbygoogle" data-ad-client="${esc(ADSENSE.client)}" data-ad-slot="${esc(unit)}"></ins></div>`;
      loadAdSense();
      (window.adsbygoogle = window.adsbygoogle || []).push({});
      return;
    }

    // 이 칸에 AdSense 단위가 없으면 짠짠 서비스 배너로 채운다.
    const shown = ad.adsense ? HOUSE.find(item => item.name !== slot.dataset.self) : ad;
    slot.innerHTML = bannerHtml(shown.external ? { ...shown, href: withSource(shown.href, slot) } : shown, shown.external);
  }

  window.zzanAds = { fill };
  const fillAll = () => document.querySelectorAll(".ad[data-slot]").forEach(fill);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fillAll); else fillAll();
})();
