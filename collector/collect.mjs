/**
 * 짠딜 수집기. 핫딜 게시판의 최신 글을 읽어 Supabase(zzandeal 스키마의 posts)에 넣는다.
 * 집 안의 기기(NAS 등)에서 30분마다 실행한다. 클라우드 서버에서 보내는 요청은 이 사이트들이 받아주지 않는다.
 *
 *   node collector/collect.mjs             # 읽어서 DB에 넣는다
 *   node collector/collect.mjs --dry-run   # 읽기만 하고 무엇을 읽었는지 보여 준다 (DB·.env 없이 실행 가능)
 *
 * 설치할 것은 없다(Node 18 이상). 설정은 이 폴더의 .env 에서 읽는다. (.env.example 참고)
 *   SUPABASE_URL          https://<프로젝트>.supabase.co
 *   SUPABASE_SECRET_KEY   Supabase의 secret key. 이 파일은 저장소에 올리지 않는다
 *   NAVER_CLIENT_ID       (선택) 네이버 개발자센터 애플리케이션의 Client ID — 있으면 네이버 쇼핑 최저가도 적는다
 *   NAVER_CLIENT_SECRET   (선택) 같은 애플리케이션의 Client Secret
 *
 * 새 글은 넣고, 이미 있는 글은 조회수·추천수·종료 여부·제목·가격만 새로 고친다. 지난 글은 지우지 않고 계속 쌓는다.
 * 글을 처음 넣을 때와 가격·종료 여부가 바뀔 때는 price_changes 에 한 줄씩 남긴다(가격 추이용).
 * 네이버 키가 있으면 새 글과 아직 끝나지 않은 최근 글의 네이버 쇼핑 최저가를 market_prices 에 적는다.
 * 한 곳을 못 읽어도 나머지는 계속하고, 결과는 runs 표에 적어 화면이 "가져오지 못한 곳"을 보여 주게 한다.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SOURCES, parseRuliwebCounts } from "./parsers.mjs";
import { marketQuery, pickLowest, searchNaver } from "./market.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DB_SCHEMA = "zzandeal";
const USER_AGENT = "ZzanDeal/1.0 (personal hot-deal reader)";
const FETCH_TIMEOUT_MS = 15000;
/** 이 시간 안에 다시 실행하면 건너뛴다. 실수로 연달아 돌려도 원 사이트에 요청이 몰리지 않게 한다. */
const MIN_GAP_SECONDS = 60;
/** 네이버 최저가: 한 번 실행에 찾는 글 수 상한, 다시 찾는 간격, 다시 찾는 글의 나이 상한, 요청 사이 쉬는 시간 */
const MARKET_PER_RUN = 60;
const MARKET_RECHECK_HOURS = 24;
const MARKET_TRACK_DAYS = 7;
const MARKET_GAP_MS = 150;

const dryRun = process.argv.includes("--dry-run");

/* ── 설정 ────────────────────────────────────────────────────────────────── */

function readEnv() {
  const path = join(HERE, ".env");
  const values = { ...process.env };
  if (existsSync(path)) {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (match) values[match[1]] = match[2].trim().replace(/^["']|["']$/g, "");
    }
  }
  return values;
}

/* ── 사이트 읽기 ─────────────────────────────────────────────────────────── */

async function fetchText(url) {
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, "Accept-Language": "ko" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`응답 ${response.status}`);
  return await response.text();
}

async function readSource(source, now) {
  const deals = source.parse(await fetchText(source.url), now);
  if (!deals.length) throw new Error("글을 하나도 읽지 못함 (화면 구조가 바뀌었을 수 있음)");
  if (source.countsUrl) {
    // 조회수·추천수·종료 여부는 덧붙이는 정보다. 목록을 못 읽어도 글은 그대로 넣는다.
    try {
      const counts = parseRuliwebCounts(await fetchText(source.countsUrl));
      for (const deal of deals) Object.assign(deal, counts.get(deal.source_id) ?? {});
    } catch { /* 조회수·추천수 없이 진행 */ }
  }
  return deals;
}

/* ── Supabase ────────────────────────────────────────────────────────────── */

function createDb(url, secret) {
  // PostgREST 호출. 읽을 때는 Accept-Profile, 쓸 때는 Content-Profile 로 zzandeal 스키마를 고른다.
  return async function db(path, { method = "GET", body, prefer } = {}) {
    const response = await fetch(`${url.replace(/\/$/, "")}/rest/v1/${path}`, {
      method,
      headers: {
        apikey: secret, Authorization: `Bearer ${secret}`,
        [method === "GET" ? "Accept-Profile" : "Content-Profile"]: DB_SCHEMA,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(prefer ? { Prefer: prefer } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`DB ${response.status}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
}

async function save(db, source, deals, now) {
  // 올린 시각은 처음 넣은 값을 지킨다 (퀘이사존은 "5시간 전" 같은 어림값이라 읽을 때마다 조금씩 달라진다).
  const ids = deals.map((deal) => `"${deal.source_id}"`).join(",");
  const known = await db(`posts?select=source_id,posted_at,price,ended&source=eq.${source.key}&source_id=in.(${ids})`);
  const before = new Map(known.map((row) => [row.source_id, row]));
  const rows = deals.map((deal) => ({
    ...deal, posted_at: before.get(deal.source_id)?.posted_at ?? deal.posted_at, stats_at: now.toISOString(),
  }));
  const saved = await db("posts?on_conflict=source,source_id&select=id,source_id,title,price,ended,posted_at", {
    method: "POST", body: rows, prefer: "resolution=merge-duplicates,return=representation",
  });
  // 새 글, 그리고 가격·종료 여부가 바뀐 글만 기록한다.
  const changes = saved.filter((row) => {
    const old = before.get(row.source_id);
    return !old || (old.price ?? null) !== (row.price ?? null) || old.ended !== row.ended;
  }).map((row) => ({ post_id: row.id, price: row.price ?? null, ended: row.ended, seen_at: before.has(row.source_id) ? now.toISOString() : row.posted_at }));
  if (changes.length) {
    try {
      await db("price_changes", { method: "POST", body: changes, prefer: "return=minimal" });
    } catch (cause) {
      console.warn(`[${source.key}] 가격 변경 기록 실패 — ${cause.message}`);   // 표가 아직 없으면(SQL 미실행) 글 저장은 그대로 둔다
    }
  }
  return { added: deals.filter((deal) => !before.has(deal.source_id)).length, changed: changes.filter((c) => c.seen_at === now.toISOString()).length };
}

/* ── 네이버 쇼핑 최저가 ──────────────────────────────────────────────────── */

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 찾을 글: 아직 끝나지 않은 최근 글 가운데 한 번도 안 찾았거나 마지막으로 찾은 지 하루가 지난 것. 새 글부터.
async function marketTargets(db, now) {
  const since = new Date(now - MARKET_TRACK_DAYS * 864e5).toISOString();
  const recent = new Date(now - MARKET_RECHECK_HOURS * 36e5).toISOString();
  const [posts, checked] = await Promise.all([
    db(`posts?select=id,title,price&ended=is.false&posted_at=gte.${since}&order=posted_at.desc&limit=3000`),
    db(`market_prices?select=post_id&checked_at=gte.${recent}&limit=10000`),
  ]);
  const fresh = new Set(checked.map((row) => row.post_id));
  // 원화 가격이 있는 글만. 무료·외화, 그리고 100원 이하(포인트 모으기 글)는 비교할 값이 아니다.
  const won = (price) => Number((/(\d[\d,]*)/.exec(price || "")?.[1] || "").replace(/,/g, ""));
  return posts.filter((post) => !fresh.has(post.id) && !/무료|엔|円|\$|달러/i.test(post.price || "") && won(post.price) > 100);
}

async function recordMarketPrices(db, env, now) {
  if (!env.NAVER_CLIENT_ID || !env.NAVER_CLIENT_SECRET) return null;
  const keys = { clientId: env.NAVER_CLIENT_ID, clientSecret: env.NAVER_CLIENT_SECRET, timeoutMs: FETCH_TIMEOUT_MS };
  const targets = (await marketTargets(db, now)).slice(0, MARKET_PER_RUN);
  const rows = [];
  for (const post of targets) {
    const query = marketQuery(post.title);
    if (query) {
      try {
        const found = pickLowest(await searchNaver(query, keys), query);
        rows.push({ post_id: post.id, query, lowest: found?.lowest ?? null, item_title: found?.item_title ?? null,
                    item_link: found?.item_link ?? null, item_mall: found?.item_mall ?? null, checked_at: now.toISOString() });
      } catch (cause) {
        if (/네이버 (401|403|429)/.test(cause.message)) { console.warn(cause.message); break; }   // 키가 틀렸거나 하루 한도를 넘었다
        continue;
      }
    } else {
      // 검색어를 만들 수 없는 제목도 찾은 것으로 적어 두어 매번 다시 보지 않게 한다.
      rows.push({ post_id: post.id, query: "", lowest: null, checked_at: now.toISOString() });
    }
    await pause(MARKET_GAP_MS);
  }
  if (rows.length) await db("market_prices", { method: "POST", body: rows, prefer: "return=minimal" });
  return { checked: rows.length, found: rows.filter((row) => row.lowest != null).length };
}

/* ── 실행 ────────────────────────────────────────────────────────────────── */

async function main() {
  const now = new Date();
  let db = null;
  const env = readEnv();
  if (!dryRun) {
    if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) {
      throw new Error("collector/.env 에 SUPABASE_URL 과 SUPABASE_SECRET_KEY 가 필요합니다. (.env.example 참고)");
    }
    db = createDb(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);
    if (!(await db("rpc/begin_run", { method: "POST", body: { min_gap_seconds: MIN_GAP_SECONDS } }))) {
      console.log("방금 수집해서 건너뜁니다.");
      return;
    }
  }

  const sources = {};
  await Promise.all(SOURCES.map(async (source) => {
    try {
      const deals = await readSource(source, now);
      sources[source.key] = { read: deals.length };
      if (db) Object.assign(sources[source.key], await save(db, source, deals, now));
      else {
        console.log(`  예) [${source.key}] ${deals[0].mall ?? "-"} | ${deals[0].title} | ${deals[0].price ?? "-"} | 조회 ${deals[0].views ?? "-"} 추천 ${deals[0].likes ?? "-"}`);
        console.log(`      네이버 검색어: ${marketQuery(deals[0].title) ?? "(만들 수 없음)"}`);
      }
    } catch (cause) {
      sources[source.key] = { error: cause.message };
    }
  }));

  for (const [key, value] of Object.entries(sources)) {
    console.log(value.error ? `${key}: 실패 — ${value.error}` : `${key}: ${value.read}개 읽음${db ? `, 새 글 ${value.added}개, 가격 바뀜 ${value.changed}개` : ""}`);
  }

  let market = null;
  if (db) {
    try {
      market = await recordMarketPrices(db, env, now);
      if (market) console.log(`네이버 최저가: ${market.checked}개 찾음, 그중 ${market.found}개 같은 상품 있음`);
    } catch (cause) {
      market = { error: cause.message };
      console.warn(`네이버 최저가 실패 — ${cause.message}`);
    }
  }

  if (db) {
    // 지난 글은 지우지 않는다. 쌓인 글이 화면의 과거 쪽과 가격 추이의 기록이 된다.
    await db("runs?id=eq.1", { method: "PATCH", body: { finished_at: new Date().toISOString(), result: { sources, ...(market ? { market } : {}) } }, prefer: "return=minimal" });
  }
  // 모든 곳을 못 읽었으면 실패로 끝내 작업 스케줄러가 알아차리게 한다.
  if (Object.values(sources).every((value) => value.error)) process.exitCode = 1;
}

main().catch((cause) => {
  console.error(`수집 실패: ${cause.message}`);
  process.exitCode = 1;
});
