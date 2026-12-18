/**
 * 핫딜 게시판에서 받은 RSS·HTML을 글 목록으로 바꾸는 부분. 네트워크나 DB는 건드리지 않는다. (실행은 collect.mjs)
 *
 * 글 하나의 모양
 *   source, source_id   출처(ppomppu | ruliweb | quasarzone | fmkorea | arca)와 그 사이트의 글 번호
 *   title, url, mall, price, shipping, category, thumbnail
 *   posted_at           올라온 시각(ISO). 사이트가 어림값만 주면 어림한 시각
 *   views, likes        읽은 시점의 조회수·추천수. 그 사이트 목록에 없으면 null
 *   ended               원 사이트가 종료(품절·마감)로 표시한 글. 표시가 없는 사이트(뽐뿌)는 늘 false
 */

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/* ── 글자 다듬기 ─────────────────────────────────────────────────────────── */

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(text) {
  return text
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(+code))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (whole, name) => ENTITIES[name.toLowerCase()] ?? whole);
}

const plain = (html) =>
  decodeEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
const firstMatch = (text, pattern) => pattern.exec(text)?.[1] ?? null;
const absoluteUrl = (url) => (url ? (url.startsWith("//") ? "https:" + url : url) : null);

/** RSS 항목에서 태그 하나의 내용을 꺼낸다. CDATA는 벗긴다. */
function rssField(item, name) {
  const raw = firstMatch(item, new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return raw === null
    ? null
    : raw
        .replace(/^\s*<!\[CDATA\[/, "")
        .replace(/\]\]>\s*$/, "")
        .trim();
}

/**
 * 제목에서 쇼핑몰·가격·배송비를 떼어 낸다.
 *   "[G마켓] 꿀고구마 10kg (8,820원/무료)" → 쇼핑몰 G마켓, 제목 "꿀고구마 10kg", 가격 8,820원, 배송 무료
 * 형식이 맞지 않는 부분은 제목에 그대로 둔다.
 */
export function splitTitle(rawTitle) {
  let title = rawTitle.replace(/\s+/g, " ").trim();
  let mall = null,
    price = null,
    shipping = null;

  const mallMatch = /^\[([^\]]{1,30})\]\s*/.exec(title);
  if (mallMatch) {
    mall = mallMatch[1].trim();
    title = title.slice(mallMatch[0].length);
  }

  // 끝에 붙은 가격 표기: 뽐뿌 "(가격/배송)", 에펨코리아 "(가격) (배송)"
  const slashTail = /\s*\(([^()/]*\d[^()/]*)\/([^()]*)\)\s*$/.exec(title);
  const pairTail = slashTail ? null : /\s*\(([^()]*\d[^()]*)\)\s*\(([^()]*)\)\s*$/.exec(title);
  const tail = slashTail ?? pairTail;
  if (tail) {
    price = tail[1].trim();
    shipping = tail[2].trim() || null;
    title = title.slice(0, tail.index).trim();
  }
  if (!price) price = firstMatch(title, /((?:[₩￦$]\s?)?\d[\d,.]*\s?(?:원|달러|엔)|[₩￦$]\s?\d[\d,.]*)/);
  return { title, mall, price, shipping };
}

/** 한국 시각 "HH:MM"을 가장 가까운 과거의 시각으로 바꾼다. */
export function kstTimeToIso(hhmm, now) {
  const [hours, minutes] = hhmm.split(":").map(Number);
  const kstNow = new Date(now.getTime() + KST_OFFSET_MS);
  const at = Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth(), kstNow.getUTCDate(), hours, minutes) - KST_OFFSET_MS;
  return new Date(at > now.getTime() + 5 * 60000 ? at - 86400000 : at).toISOString();
}

function toIso(dateText, now) {
  const parsed = dateText ? new Date(dateText) : null;
  return parsed && !isNaN(+parsed) ? parsed.toISOString() : now.toISOString();
}

/**
 * 목록의 어림 시각을 시각으로 바꾼다. 다른 표기면 지금 시각을 쓴다.
 *   "5분 전", "3시간 전", "2일 전" → 그만큼 앞선 시각
 *   "12.03" (월.일)              → 그날 한국 시각 낮 12시. 올해 날짜가 앞날이면 작년으로 본다
 */
export function relativeTimeToIso(text, now) {
  const ago = /(\d+)\s*(분|시간|일)\s*전/.exec(text);
  if (ago) return new Date(now.getTime() - +ago[1] * { 분: 60000, 시간: 3600000, 일: 86400000 }[ago[2]]).toISOString();
  const day = /^\s*(\d{1,2})\.(\d{1,2})\s*$/.exec(text);
  if (day) {
    const year = new Date(now.getTime() + KST_OFFSET_MS).getUTCFullYear();
    const noon = (y) => Date.UTC(y, +day[1] - 1, +day[2], 12) - KST_OFFSET_MS;
    return new Date(noon(year) > now.getTime() ? noon(year - 1) : noon(year)).toISOString();
  }
  return now.toISOString();
}

/** "6,374", "2.5천", "1.2만" 같은 숫자 표기를 수로 바꾼다. 읽을 수 없으면 null. */
export function parseCount(text) {
  const match = /([\d,.]+)\s*(천|만)?/.exec(text ?? "");
  if (!match) return null;
  const value = parseFloat(match[1].replace(/,/g, "")) * ({ 천: 1000, 만: 10000 }[match[2] ?? ""] ?? 1);
  return Number.isFinite(value) ? Math.round(value) : null;
}

/* ── 사이트별 읽기 ───────────────────────────────────────────────────────── */

export function ppomppuImages(html) {
  const images = new Map();
  for (const [link] of html.matchAll(/<a\b[^>]*\bbaseList-thumb\b[^>]*>\s*<img\b[^>]*>/gi)) {
    const id = firstMatch(decodeEntities(link), /[?&]no=(\d+)\b/);
    const src = absoluteUrl(firstMatch(link, /<img\b[^>]*?\ssrc=["']([^"']+)/i));
    if (id && /^https:\/\/cdn\d*\.ppomppu\.co\.kr\/zboard\/data/.test(src)) images.set(id, decodeEntities(src));
  }
  return images;
}

export function whatdealImage(html, key) {
  const json = firstMatch(html, /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!json) return null;
  const article = [JSON.parse(json)].flat().find(row => row?.["@type"] === "Article"
    && row.url?.startsWith(`https://whatdeal.kr/share/${key}/`));
  const src = article?.image;
  if (typeof src !== "string") return null;
  if (src.startsWith(`https://whatdeal.kr/static/thumbcache/${key}.`)) return src;
  if (key.startsWith("fmkorea_") && /^https:\/\/image\.fmkorea\.com\//.test(src)) return src;
  return null;
}

export function parsePpomppu(xml, now) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].flatMap(([, item]) => {
    const link = decodeEntities(rssField(item, "link") ?? "");
    const id = firstMatch(link, /[?&]no=(\d+)/);
    const rawTitle = decodeEntities(rssField(item, "title") ?? "");
    if (!id || !rawTitle) return [];
    // <hits> [1|831|0|0] 의 첫 칸을 추천수, 둘째 칸을 조회수로 읽는다.
    const hits = /\[(\d+)\|(\d+)\|/.exec(rssField(item, "hits") ?? "");
    return [
      {
        source: "ppomppu",
        source_id: id,
        ...splitTitle(rawTitle),
        url: `https://www.ppomppu.co.kr/zboard/view.php?id=ppomppu&no=${id}`,
        category: null,
        thumbnail: null,
        posted_at: toIso(rssField(item, "pubDate"), now),
        views: hits ? +hits[2] : null,
        likes: hits ? +hits[1] : null,
        ended: false,
      },
    ];
  });
}

/**
 * 루리웹은 RSS에서 글(제목 전체·분 단위 시각)을 읽고, 조회수·추천수·종료 여부는 게시판 목록에서 따로 읽어 붙인다.
 * RSS에는 그 값들이 없고, 목록에는 제목이 잘려 있고 시각이 날짜까지만 나온다.
 */

export function parseRuliwebCounts(html) {
  const counts = new Map();
  for (const row of html.split('<tr class="table_body').slice(1)) {
    const id = firstMatch(row, /\/market\/board\/1020\/read\/(\d+)/);
    if (!id) continue;
    counts.set(id, {
      views: parseCount(firstMatch(row, /<td class="hit"[^>]*>([\s\S]*?)<\/td>/)),
      likes: parseCount(firstMatch(row, /<td class="recomd"[^>]*>([\s\S]*?)<\/td>/)),
      // 종료된 글은 제목 앞에 [종료] 딱지가 붙는다.
      ended: />\s*\[종료\]\s*<\/span>\s*<a class="subject_link/.test(row),
    });
  }
  return counts;
}

export function parseRuliweb(xml, now) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].flatMap(([, item]) => {
    const link = decodeEntities(rssField(item, "link") ?? "");
    const id = firstMatch(link, /\/read\/(\d+)/);
    const rawTitle = decodeEntities(rssField(item, "title") ?? "");
    if (!id || !rawTitle) return [];
    return [
      {
        source: "ruliweb",
        source_id: id,
        ...splitTitle(rawTitle),
        url: `https://bbs.ruliweb.com/market/board/1020/read/${id}`,
        category: decodeEntities(rssField(item, "category") ?? "") || null,
        thumbnail: firstMatch(rssField(item, "description") ?? "", /<img[^>]+src="([^"]+)"/),
        posted_at: toIso(rssField(item, "pubDate"), now),
        views: null,
        likes: null,
        ended: false,
      },
    ];
  });
}

/**
 * 퀘이사존 목록은 올린 시각을 "5시간 전"처럼 적는다. 처음 발견했을 때 그 표기로 올린 시각을 어림한다.
 * 조회수도 "2.5천"처럼 어림한 값이다.
 */
export function parseQuasarzone(html, now) {
  const seen = new Set();
  return html
    .split('class="v2-list-row v2-list-row--')
    .slice(1)
    .flatMap((row) => {
      const id = firstMatch(row, /\/bbs\/qb_saleinfo\/views\/(\d+)/);
      const rawTitle = plain(firstMatch(row, /class="subject-link[^"]*"[^>]*>([\s\S]*?)<\/a>/) ?? "");
      // 제휴 홍보 글(v2-partner-row)은 핫딜 글이 아니므로 뺀다.
      if (!id || !rawTitle || seen.has(id) || /^[^"]*v2-partner-row/.test(row)) return [];
      seen.add(id);
      const split = splitTitle(rawTitle);
      const priceGroup = firstMatch(row, /class="v2-list-row__price-group">([\s\S]*?)<\/div>/) ?? "";
      const notes = [...priceGroup.matchAll(/class="v2-list-row__ship">([\s\S]*?)<\/span>/g)].map((m) => plain(m[1]));
      const price = plain(firstMatch(priceGroup, /class="v2-list-row__price">([\s\S]*?)<\/span>/) ?? "");
      return [
        {
          source: "quasarzone",
          source_id: id,
          title: split.title,
          url: `https://quasarzone.com/bbs/qb_saleinfo/views/${id}`,
          // 쇼핑몰을 모를 때 퀘이사존이 붙이는 '기타'는 정보가 아니므로 비워 둔다.
          mall: [split.mall, notes[0]].find((name) => name && name !== "기타") ?? null,
          price: price || split.price,
          shipping: notes.find((note) => note.includes("배송")) ?? split.shipping,
          category: plain(firstMatch(row, /class="v2-badge[^"]*">([\s\S]*?)<\/span>/) ?? "") || null,
          thumbnail: firstMatch(row, /background-image:url\('([^'?]+)/),
          posted_at: relativeTimeToIso(plain(firstMatch(row, /class="v2-list-row__time">([\s\S]*?)<\/span>/) ?? ""), now),
          views: parseCount(firstMatch(row, /class="qc-count-hit"[^>]*>([\s\S]*?)<\/span>/)),
          likes: parseCount(firstMatch(row, /class="[^"]*qc-count-good"[^>]*>([\s\S]*?)<\/span>/)),
          // 종료된 글은 줄에 is-done 이 붙는다.
          ended: /^[^"]*\bis-done\b/.test(row),
        },
      ];
    });
}

/** 에펨코리아 핫딜 게시판 1페이지. 쇼핑몰·가격·배송은 제목 아래에 따로 적혀 있다. */
export function parseFmkorea(html, now) {
  const seen = new Set();
  return html
    .split(/<li class="li /)
    .slice(1)
    .flatMap((row) => {
      const item = row.split("</li>")[0];
      const info = firstMatch(item, /class="hotdeal_info">([\s\S]*?)<\/div>/);
      const id = firstMatch(item, /href="\/(\d+)"/);
      const rawTitle = plain(firstMatch(item, /class="ellipsis-target"[^>]*>([\s\S]*?)<\/span>/) ?? "");
      if (!info || !id || !rawTitle || seen.has(id)) return [];
      seen.add(id);
      // "쇼핑몰: G마켓 / 가격: 8,330원 / 배송: 무료" 에서 이름표에 맞는 값을 꺼낸다.
      const field = (label) => plain(firstMatch(info, new RegExp(label + ":\\s*<a[^>]*>([\\s\\S]*?)</a>")) ?? "") || null;
      const split = splitTitle(rawTitle);
      const time = firstMatch(item, /<!--\s*(\d{1,2}:\d{2})\s*-->/);
      return [
        {
          source: "fmkorea",
          source_id: id,
          title: split.title,
          url: `https://www.fmkorea.com/${id}`,
          mall: field("쇼핑몰") ?? split.mall,
          price: field("가격") ?? split.price,
          shipping: field("배송") ?? split.shipping,
          category: plain(firstMatch(item, /<a href="\/index\.php\?mid=hotdeal&amp;category=\d+">([\s\S]*?)<\/a>/) ?? "") || null,
          thumbnail: absoluteUrl(firstMatch(item, /data-original="([^"]+)"/)),
          posted_at: time ? kstTimeToIso(time, now) : now.toISOString(),
          // 에펨코리아 목록에는 조회수가 없다.
          views: null,
          likes: parseCount(firstMatch(item, /class="pc_voted_count[^"]*"[\s\S]*?class="count">([\s\S]*?)<\/span>/)),
          // 종료된 글은 제목 링크의 클래스가 hotdeal_var8 에서 hotdeal_var8Y 로 바뀐다.
          ended: /class="[^"]*\bhotdeal_var8Y\b/.test(item),
        },
      ];
    });
}

// 왓딜 공개 RSS의 공유 링크에서 출처·숫자 ID만 받아 원문 주소를 만든다.
export const WHATDEAL_RSS = "https://whatdeal.kr/rss.xml";

export function parseWhatdeal(xml, now) {
  const feeds = { fmkorea: [], arca: [] };
  const seen = new Set();
  let latest = 0;
  for (const [, item] of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const field = name => decodeEntities(rssField(item, name) ?? "").trim();
    const link = field("link");
    const posted = Date.parse(field("pubDate"));
    if (!Number.isFinite(posted) || posted > +now + 300000 || !/^https:\/\/whatdeal\.kr\/share\/\w+_\d+(?:\/|$)/.test(link)) continue;
    latest = Math.max(latest, posted);
    const match = /^https:\/\/whatdeal\.kr\/share\/(fmkorea|arca)_(\d+)(?:\/|$)/.exec(link);
    const title = field("title");
    if (!match || !title) continue;
    const [, source, id] = match;
    if (seen.has(source + id)) continue;
    seen.add(source + id);
    // 빈 칸은 피드에서 생략된다. "알리 · 무료"에서 알리를 가격으로 읽지 않는다.
    const parts = field("description").split(/\s+·\s+/);
    const price = parts.length >= 3 || /^(?:[₩￦$€¥]|[\d,.]+\s*(?:원|달러|엔|만원|USD|KRW)$)/i.test(parts[0])
      ? parts.shift() : null;
    const shipping = parts.length > 1 || /^(?:무료(?:배송)?|무배|착불|배송비.*)$/.test(parts[0]) ? parts.pop() : null;
    feeds[source].push({
      source, source_id: id, title, price, shipping, mall: parts.join(" · ") || null,
      url: source === "arca" ? `https://arca.live/b/hotdeal/${id}` : `https://www.fmkorea.com/${id}`,
      posted_at: new Date(posted).toISOString(), category: null, thumbnail: null,
      views: null, likes: null, ended: /^\[(?:종료|품절|마감)\]/.test(title),
    });
  }
  if (!latest) throw new Error("왓딜 RSS 형식을 확인해 주세요");
  if (+now - latest > 6 * 3600000) throw new Error("왓딜 RSS가 6시간 이상 갱신되지 않음");
  return feeds;
}

const RULIWEB_LIST_URL = "https://bbs.ruliweb.com/market/board/1020";

export const SOURCES = [
  { key: "ppomppu", url: "https://www.ppomppu.co.kr/rss.php?id=ppomppu", parse: parsePpomppu },
  { key: "ruliweb", url: "https://bbs.ruliweb.com/market/board/1020/rss", parse: parseRuliweb, countsUrl: RULIWEB_LIST_URL },
  { key: "quasarzone", url: "https://quasarzone.com/bbs/qb_saleinfo", parse: parseQuasarzone },
  // 에펨코리아는 잦은 요청을 「응답 430」으로 거절하므로 한 시간에 한 번만 읽는다(collect.mjs 의 everyMinutes).
  // 거절당하면 잠시 쉬고(backoffMinutes), 다시 읽힐 때 2쪽까지 읽어 그사이 놓친 글을 채운다(catchUpUrl).
  { key: "fmkorea", url: "https://www.fmkorea.com/hotdeal", parse: parseFmkorea, feed: true,
    everyMinutes: 60, backoffMinutes: 90, catchUpUrl: "https://www.fmkorea.com/index.php?mid=hotdeal&page=2" },
  { key: "arca", feed: true },
];
