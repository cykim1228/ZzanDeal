/**
 * 짠딜 수집기 (Supabase Edge Function)
 *
 * 핫딜 게시판의 최신 글을 읽어 zzandeal 스키마의 posts 에 새 글만 넣고,
 * 새 글 제목이 등록된 키워드와 맞으면 브라우저 푸시를 보낸다.
 * Supabase 예약 작업(pg_cron)이 몇 분마다 이 함수를 부른다. (supabase/zzandeal.sql)
 *
 * 가져오는 곳
 *   뽐뿌       RSS
 *   루리웹     RSS
 *   퀘이사존   게시판 1페이지
 *   에펨코리아 핫딜 게시판 1페이지
 *
 * 필요한 환경변수(Edge Function Secrets)
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY  Supabase가 자동으로 넣어 준다
 *   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY      푸시 서명용. README 참고
 *   VAPID_SUBJECT                            mailto:주소 또는 https 주소
 *
 * 'JWT 검증'은 꺼서 배포한다. 대신 begin_run 이 MIN_GAP_SECONDS 안의 중복 실행을 막는다.
 */

export type Deal = {
  source: string;
  source_id: string;
  title: string;
  url: string;
  mall: string | null;
  price: string | null;
  shipping: string | null;
  category: string | null;
  thumbnail: string | null;
  posted_at: string;
  /** 읽은 시점의 조회수·추천수. 그 사이트 목록에 없는 값은 null. 같은 글을 다시 읽으면 새 값으로 바꾼다. */
  views: number | null;
  likes: number | null;
  /** 원 사이트가 종료(품절·마감)로 표시한 글. 표시가 없는 사이트(뽐뿌)는 늘 false. */
  ended: boolean;
};

/** 짠딜이 쓰는 DB 스키마. 한 Supabase 프로젝트를 여러 서비스가 나눠 쓰므로 서비스마다 스키마를 따로 둔다. */
const DB_SCHEMA = "zzandeal";
const USER_AGENT = "ZzanDeal/1.0 (personal hot-deal reader)";
const FETCH_TIMEOUT_MS = 10000;
const MIN_GAP_SECONDS = 60;
/** 이 기간보다 오래된 글은 지운다. */
const KEEP_DAYS = 14;
/** 올라온 지 이 시간이 넘은 글은 알림을 보내지 않는다. 처음 수집할 때 예전 글로 알림이 쏟아지는 것을 막는다. */
const NOTIFY_FRESH_MINUTES = 90;
/** 한 번 수집에서 한 기기로 보내는 알림 수의 상한. */
const NOTIFY_MAX_PER_RUN = 5;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/* ── 글자 다듬기 ─────────────────────────────────────────────────────────── */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(+code))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (whole, name) => ENTITIES[name.toLowerCase()] ?? whole);
}

const plain = (html: string) => decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
const firstMatch = (text: string, pattern: RegExp) => pattern.exec(text)?.[1] ?? null;
const absoluteUrl = (url: string | null) => (url ? (url.startsWith("//") ? "https:" + url : url) : null);

/** RSS 항목에서 태그 하나의 내용을 꺼낸다. CDATA는 벗긴다. */
function rssField(item: string, name: string): string | null {
  const raw = firstMatch(item, new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return raw === null ? null : raw.replace(/^\s*<!\[CDATA\[/, "").replace(/\]\]>\s*$/, "").trim();
}

/**
 * 제목에서 쇼핑몰·가격·배송비를 떼어 낸다.
 *   "[G마켓] 꿀고구마 10kg (8,820원/무료)" → 쇼핑몰 G마켓, 제목 "꿀고구마 10kg", 가격 8,820원, 배송 무료
 * 형식이 맞지 않는 부분은 제목에 그대로 둔다.
 */
export function splitTitle(rawTitle: string) {
  let title = rawTitle.replace(/\s+/g, " ").trim();
  let mall: string | null = null, price: string | null = null, shipping: string | null = null;

  const mallMatch = /^\[([^\]]{1,30})\]\s*/.exec(title);
  if (mallMatch) { mall = mallMatch[1].trim(); title = title.slice(mallMatch[0].length); }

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
export function kstTimeToIso(hhmm: string, now: Date): string {
  const [hours, minutes] = hhmm.split(":").map(Number);
  const kstNow = new Date(now.getTime() + KST_OFFSET_MS);
  const at = Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth(), kstNow.getUTCDate(), hours, minutes) - KST_OFFSET_MS;
  return new Date(at > now.getTime() + 5 * 60000 ? at - 86400000 : at).toISOString();
}

function toIso(dateText: string | null, now: Date): string {
  const parsed = dateText ? new Date(dateText) : null;
  return parsed && !isNaN(+parsed) ? parsed.toISOString() : now.toISOString();
}

/**
 * 목록의 어림 시각을 시각으로 바꾼다. 다른 표기면 지금 시각을 쓴다.
 *   "5분 전", "3시간 전", "2일 전" → 그만큼 앞선 시각
 *   "12.03" (월.일)              → 그날 한국 시각 낮 12시. 올해 날짜가 앞날이면 작년으로 본다
 */
export function relativeTimeToIso(text: string, now: Date): string {
  const ago = /(\d+)\s*(분|시간|일)\s*전/.exec(text);
  if (ago) return new Date(now.getTime() - +ago[1] * { 분: 60000, 시간: 3600000, 일: 86400000 }[ago[2] as "분" | "시간" | "일"]).toISOString();
  const day = /^\s*(\d{1,2})\.(\d{1,2})\s*$/.exec(text);
  if (day) {
    const year = new Date(now.getTime() + KST_OFFSET_MS).getUTCFullYear();
    const noon = (y: number) => Date.UTC(y, +day[1] - 1, +day[2], 12) - KST_OFFSET_MS;
    return new Date(noon(year) > now.getTime() ? noon(year - 1) : noon(year)).toISOString();
  }
  return now.toISOString();
}

/** "6,374", "2.5천", "1.2만" 같은 숫자 표기를 수로 바꾼다. 읽을 수 없으면 null. */
export function parseCount(text: string | null): number | null {
  const match = /([\d,.]+)\s*(천|만)?/.exec(text ?? "");
  if (!match) return null;
  const value = parseFloat(match[1].replace(/,/g, "")) * ({ 천: 1000, 만: 10000 }[match[2] ?? ""] ?? 1);
  return Number.isFinite(value) ? Math.round(value) : null;
}

/* ── 사이트별 읽기 ───────────────────────────────────────────────────────── */

export function parsePpomppu(xml: string, now: Date): Deal[] {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].flatMap(([, item]) => {
    const link = decodeEntities(rssField(item, "link") ?? "");
    const id = firstMatch(link, /[?&]no=(\d+)/);
    const rawTitle = decodeEntities(rssField(item, "title") ?? "");
    if (!id || !rawTitle) return [];
    // <hits> [1|831|0|0] 의 첫 칸을 추천수, 둘째 칸을 조회수로 읽는다.
    const hits = /\[(\d+)\|(\d+)\|/.exec(rssField(item, "hits") ?? "");
    return [{
      source: "ppomppu", source_id: id, ...splitTitle(rawTitle),
      url: `https://www.ppomppu.co.kr/zboard/view.php?id=ppomppu&no=${id}`,
      category: null, thumbnail: null, posted_at: toIso(rssField(item, "pubDate"), now),
      views: hits ? +hits[2] : null, likes: hits ? +hits[1] : null, ended: false,
    }];
  });
}

/**
 * 루리웹은 RSS에서 글(제목 전체·분 단위 시각)을 읽고, 조회수·추천수·종료 여부는 게시판 목록에서 따로 읽어 붙인다.
 * RSS에는 그 값들이 없고, 목록에는 제목이 잘려 있고 시각이 날짜까지만 나온다.
 */
type ListFacts = Pick<Deal, "views" | "likes" | "ended">;

export function parseRuliwebCounts(html: string): Map<string, ListFacts> {
  const counts = new Map<string, ListFacts>();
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

export function parseRuliweb(xml: string, now: Date): Deal[] {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].flatMap(([, item]) => {
    const link = decodeEntities(rssField(item, "link") ?? "");
    const id = firstMatch(link, /\/read\/(\d+)/);
    const rawTitle = decodeEntities(rssField(item, "title") ?? "");
    if (!id || !rawTitle) return [];
    return [{
      source: "ruliweb", source_id: id, ...splitTitle(rawTitle),
      url: `https://bbs.ruliweb.com/market/board/1020/read/${id}`,
      category: decodeEntities(rssField(item, "category") ?? "") || null,
      thumbnail: firstMatch(rssField(item, "description") ?? "", /<img[^>]+src="([^"]+)"/),
      posted_at: toIso(rssField(item, "pubDate"), now),
      views: null, likes: null, ended: false,
    }];
  });
}

/**
 * 퀘이사존 목록은 올린 시각을 "5시간 전"처럼 적는다. 처음 발견했을 때 그 표기로 올린 시각을 어림한다.
 * 조회수도 "2.5천"처럼 어림한 값이다.
 */
export function parseQuasarzone(html: string, now: Date): Deal[] {
  const seen = new Set<string>();
  return html.split('class="v2-list-row v2-list-row--').slice(1).flatMap((row) => {
    const id = firstMatch(row, /\/bbs\/qb_saleinfo\/views\/(\d+)/);
    const rawTitle = plain(firstMatch(row, /class="subject-link[^"]*"[^>]*>([\s\S]*?)<\/a>/) ?? "");
    // 제휴 홍보 글(v2-partner-row)은 핫딜 글이 아니므로 뺀다.
    if (!id || !rawTitle || seen.has(id) || /^[^"]*v2-partner-row/.test(row)) return [];
    seen.add(id);
    const split = splitTitle(rawTitle);
    const priceGroup = firstMatch(row, /class="v2-list-row__price-group">([\s\S]*?)<\/div>/) ?? "";
    const notes = [...priceGroup.matchAll(/class="v2-list-row__ship">([\s\S]*?)<\/span>/g)].map((m) => plain(m[1]));
    const price = plain(firstMatch(priceGroup, /class="v2-list-row__price">([\s\S]*?)<\/span>/) ?? "");
    return [{
      source: "quasarzone", source_id: id, title: split.title,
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
    }];
  });
}

/** 에펨코리아 핫딜 게시판 1페이지. 쇼핑몰·가격·배송은 제목 아래에 따로 적혀 있다. */
export function parseFmkorea(html: string, now: Date): Deal[] {
  const seen = new Set<string>();
  return html.split(/<li class="li /).slice(1).flatMap((row) => {
    const item = row.split("</li>")[0];
    const info = firstMatch(item, /class="hotdeal_info">([\s\S]*?)<\/div>/);
    const id = firstMatch(item, /href="\/(\d+)"/);
    const rawTitle = plain(firstMatch(item, /class="ellipsis-target"[^>]*>([\s\S]*?)<\/span>/) ?? "");
    if (!info || !id || !rawTitle || seen.has(id)) return [];
    seen.add(id);
    // "쇼핑몰: G마켓 / 가격: 8,330원 / 배송: 무료" 에서 이름표에 맞는 값을 꺼낸다.
    const field = (label: string) => plain(firstMatch(info, new RegExp(label + ":\\s*<a[^>]*>([\\s\\S]*?)</a>")) ?? "") || null;
    const split = splitTitle(rawTitle);
    const time = firstMatch(item, /<!--\s*(\d{1,2}:\d{2})\s*-->/);
    return [{
      source: "fmkorea", source_id: id, title: split.title,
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
    }];
  });
}

const RULIWEB_LIST_URL = "https://bbs.ruliweb.com/market/board/1020";

export const SOURCES = [
  { key: "ppomppu", url: "https://www.ppomppu.co.kr/rss.php?id=ppomppu", parse: parsePpomppu },
  { key: "ruliweb", url: "https://bbs.ruliweb.com/market/board/1020/rss", parse: parseRuliweb, countsUrl: RULIWEB_LIST_URL },
  { key: "quasarzone", url: "https://quasarzone.com/bbs/qb_saleinfo", parse: parseQuasarzone },
  { key: "fmkorea", url: "https://www.fmkorea.com/hotdeal", parse: parseFmkorea },
];

/* ── 키워드 ──────────────────────────────────────────────────────────────── */

/** 글에 맞는 키워드를 돌려준다. 대소문자와 띄어쓰기는 무시한다. */
export function matchedKeywords(deal: Pick<Deal, "title" | "mall">, keywords: string[]): string[] {
  const squash = (text: string) => text.toLowerCase().replace(/\s+/g, "");
  const haystack = squash(`${deal.mall ?? ""} ${deal.title}`);
  return keywords.filter((keyword) => squash(keyword) && haystack.includes(squash(keyword)));
}

/* ── 실행 ────────────────────────────────────────────────────────────────── */

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, "Accept-Language": "ko" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`응답 ${response.status}`);
  return await response.text();
}

async function readSource(source: (typeof SOURCES)[number], now: Date): Promise<Deal[]> {
  const deals = source.parse(await fetchText(source.url), now);
  if (!deals.length) throw new Error("글을 하나도 읽지 못함 (화면 구조가 바뀌었을 수 있음)");
  if ("countsUrl" in source && source.countsUrl) {
    // 조회수·추천수·종료 여부는 덧붙이는 정보다. 목록을 못 읽어도 글은 그대로 넣는다.
    try {
      const counts = parseRuliwebCounts(await fetchText(source.countsUrl));
      for (const deal of deals) Object.assign(deal, counts.get(deal.source_id) ?? {});
    } catch { /* 조회수·추천수 없이 진행 */ }
  }
  return deals;
}

// deno-lint-ignore no-explicit-any
async function notify(db: any, env: (name: string) => string | undefined, fresh: Deal[]) {
  const publicKey = env("VAPID_PUBLIC_KEY"), privateKey = env("VAPID_PRIVATE_KEY");
  if (!fresh.length) return { sent: 0 };
  if (!publicKey || !privateKey) return { sent: 0, skipped: "VAPID 키가 설정되지 않음" };

  const { data: subscriptions, error } = await db.from("subscriptions").select("endpoint, p256dh, auth, keywords");
  if (error) throw new Error(error.message);
  if (!subscriptions.length) return { sent: 0 };

  const webpush = (await import("npm:web-push@3.6.7")).default;
  webpush.setVapidDetails(env("VAPID_SUBJECT") ?? "https://zzanzzan.vercel.app/zzandeal/", publicKey, privateKey);

  let sent = 0;
  const failures: string[] = [];
  for (const subscription of subscriptions) {
    const hits = fresh
      .map((deal) => ({ deal, keywords: matchedKeywords(deal, subscription.keywords ?? []) }))
      .filter((hit) => hit.keywords.length)
      .slice(0, NOTIFY_MAX_PER_RUN);
    for (const { deal, keywords } of hits) {
      const payload = JSON.stringify({
        title: `짠딜 · ${keywords.join(", ")}`,
        body: [deal.mall && `[${deal.mall}]`, deal.title, deal.price].filter(Boolean).join(" "),
        url: deal.url,
        tag: `${deal.source}-${deal.source_id}`,
      });
      try {
        await webpush.sendNotification(
          { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
          payload, { TTL: 60 * 60 },
        );
        sent++;
      } catch (cause) {
        const status = (cause as { statusCode?: number }).statusCode;
        // 404·410은 브라우저가 구독을 없앴다는 뜻이다. 더 보내지 않도록 지운다.
        if (status === 404 || status === 410) {
          await db.from("subscriptions").delete().eq("endpoint", subscription.endpoint);
          break;
        }
        failures.push(`푸시 실패 ${status ?? (cause as Error).message}`);
      }
    }
  }
  return failures.length ? { sent, failures: failures.slice(0, 5) } : { sent };
}

async function run(env: (name: string) => string | undefined) {
  const { createClient } = await import("npm:@supabase/supabase-js@2");
  const db = createClient(env("SUPABASE_URL")!, env("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
    db: { schema: DB_SCHEMA },
  });

  const { data: allowed, error: gateError } = await db.rpc("begin_run", { min_gap_seconds: MIN_GAP_SECONDS });
  if (gateError) throw new Error(gateError.message);
  if (!allowed) return { skipped: "방금 수집함" };

  const now = new Date();
  const sources: Record<string, { read?: number; added?: number; error?: string }> = {};
  const inserted: Deal[] = [];

  await Promise.all(SOURCES.map(async (source) => {
    try {
      const deals = await readSource(source, now);

      // 이미 있는 글은 조회수·추천수·종료 여부·제목·가격만 새로 고친다. 올린 시각은 처음 넣은 값을 지킨다
      // (퀘이사존은 "5시간 전" 같은 어림값이라 읽을 때마다 조금씩 달라진다).
      const { data: known, error: knownError } = await db.from("posts")
        .select("source_id, posted_at").eq("source", source.key).in("source_id", deals.map((deal) => deal.source_id));
      if (knownError) throw new Error(knownError.message);
      const firstPostedAt = new Map<string, string>(known.map((row: { source_id: string; posted_at: string }) => [row.source_id, row.posted_at]));
      const rows = deals.map((deal) => ({
        ...deal, posted_at: firstPostedAt.get(deal.source_id) ?? deal.posted_at, stats_at: now.toISOString(),
      }));
      const { error } = await db.from("posts").upsert(rows, { onConflict: "source,source_id" });
      if (error) throw new Error(error.message);

      const added = deals.filter((deal) => !firstPostedAt.has(deal.source_id));
      sources[source.key] = { read: deals.length, added: added.length };
      inserted.push(...added);
    } catch (cause) {
      sources[source.key] = { error: (cause as Error).message };
    }
  }));

  const freshSince = now.getTime() - NOTIFY_FRESH_MINUTES * 60000;
  let push: Record<string, unknown>;
  try {
    push = await notify(db, env, inserted.filter((deal) => +new Date(deal.posted_at) >= freshSince));
  } catch (cause) {
    push = { error: (cause as Error).message };
  }

  await db.from("posts").delete().lt("collected_at", new Date(now.getTime() - KEEP_DAYS * 86400000).toISOString());

  const result = { sources, push };
  await db.from("runs").update({ finished_at: new Date().toISOString(), result }).eq("id", 1);
  return result;
}

// deno-lint-ignore no-explicit-any
const deno = (globalThis as any).Deno;
if (deno) {
  deno.serve(async () => {
    try {
      return Response.json(await run((name) => deno.env.get(name)));
    } catch (cause) {
      return Response.json({ error: (cause as Error).message }, { status: 500 });
    }
  });
}
