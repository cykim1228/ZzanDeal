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
 *
 * 새 글은 넣고, 이미 있는 글은 조회수·추천수·종료 여부·제목·가격만 새로 고친다. 지난 글은 지우지 않고 계속 쌓는다.
 * 글을 처음 넣을 때와 가격·종료 여부가 바뀔 때는 price_changes 에 한 줄씩 남긴다(가격 추이용).
 * 한 곳을 못 읽어도 나머지는 계속하고, 결과는 runs 표에 적어 화면이 "가져오지 못한 곳"을 보여 주게 한다.
 * 출처마다 읽는 간격(everyMinutes)을 따로 둘 수 있다. 원 사이트가 요청을 거절하면(430·429·403) backoffMinutes 동안 그곳은 쉬고,
 * 다시 읽힐 때 catchUpUrl(목록 2쪽)까지 읽어 쉬는 동안 놓친 글을 채운다. 막힌 것을 피해 가는 처리는 하지 않는다.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { SOURCES, parseRuliwebCounts, WHATDEAL_RSS, parseWhatdeal, ppomppuImages, whatdealImage } from "./parsers.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DB_SCHEMA = "zzandeal";
const USER_AGENT = "ZzanDeal/1.0 (personal hot-deal reader)";
const FETCH_TIMEOUT_MS = 15000;
/** 이 시간 안에 다시 실행하면 건너뛴다. 실수로 연달아 돌려도 원 사이트에 요청이 몰리지 않게 한다. */
const MIN_GAP_SECONDS = 60;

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

async function readSource(source, now, catchUp = false) {
  const deals = source.parse(await fetchText(source.url), now);
  if (!deals.length) throw new Error("글을 하나도 읽지 못함 (화면 구조가 바뀌었을 수 있음)");
  if (catchUp && source.catchUpUrl) {
    // 놓친 글 채우기. 2쪽을 못 읽어도 1쪽 글은 그대로 넣는다.
    try {
      const known = new Set(deals.map((deal) => deal.source_id));
      deals.push(...source.parse(await fetchText(source.catchUpUrl), now).filter((deal) => !known.has(deal.source_id)));
    } catch { /* 1쪽만으로 진행 */ }
  }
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

export async function fillImages(source, deals, read) {
  const missing = deals.filter(deal => !deal.thumbnail);
  if (!missing.length) return;
  if (source.key === "ppomppu") {
    try {
      const images = ppomppuImages(await read("https://www.ppomppu.co.kr/zboard/zboard.php?id=ppomppu"));
      for (const deal of missing) deal.thumbnail = images.get(deal.source_id) ?? null;
    } catch (error) {
      console.warn("[ppomppu] 이미지 목록 조회 실패", error.message);
    }
  } else if (source.feed) {
    // 출처마다 한 번에 한 글씩 읽고, 접근 거절이나 장애가 발생하면 이번 회차는 쉰다.
    for (const deal of missing) {
      const key = `${source.key}_${deal.source_id}`;
      try {
        deal.thumbnail = whatdealImage(await read(`https://whatdeal.kr/share/${key}`), key);
      } catch (error) {
        if (error.message === "응답 404" || error instanceof SyntaxError) continue;
        console.warn(`[${key}] 이미지 조회 실패`, error.message);
        break;
      }
    }
  }
}

export async function save(db, source, deals, now, feedIds, read = fetchText) {
  // 올린 시각은 처음 넣은 값을 지킨다 (퀘이사존은 "5시간 전" 같은 어림값이라 읽을 때마다 조금씩 달라진다).
  const ids = deals.map((deal) => `"${deal.source_id}"`).join(",");
  const known = await db(`posts?select=source_id,posted_at,price,ended,thumbnail&source=eq.${source.key}&source_id=in.(${ids})`);
  const before = new Map(known.map((row) => [row.source_id, row]));
  for (const deal of deals) deal.thumbnail ||= before.get(deal.source_id)?.thumbnail ?? null;
  await fillImages(source, deals, read);
  // 이미 저장한 RSS 글은 비어 있는 이미지 한 칸만 채운다.
  for (const { source_id, thumbnail } of deals) {
    const old = before.get(source_id);
    if (feedIds.has(source_id) && old && !old.thumbnail && thumbnail) {
      try {
        await db(`posts?source=eq.${source.key}&source_id=eq.${source_id}&thumbnail=is.null`, {
          method: "PATCH", body: { thumbnail }, prefer: "return=minimal",
        });
      } catch (error) {
        console.warn(`[${source.key}_${source_id}] 이미지 저장 실패`, error.message);
      }
    }
  }
  // RSS는 새 글만 보충한다. 원 게시판에서 확인한 종료 여부·추천수·가격을 지킨다.
  deals = deals.filter(deal => !feedIds.has(deal.source_id) || !before.has(deal.source_id));
  if (!deals.length) return { added: 0, changed: 0 };
  const rows = deals.map((deal) => ({
    ...deal, posted_at: before.get(deal.source_id)?.posted_at ?? deal.posted_at, stats_at: feedIds.has(deal.source_id) ? null : now.toISOString(),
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

/* ── 실행 ────────────────────────────────────────────────────────────────── */

async function main() {
  const now = new Date();
  let db = null;
  if (!dryRun) {
    const env = readEnv();
    if (!env.SUPABASE_URL || !env.SUPABASE_SECRET_KEY) {
      throw new Error("collector/.env 에 SUPABASE_URL 과 SUPABASE_SECRET_KEY 가 필요합니다. (.env.example 참고)");
    }
    db = createDb(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);
    if (!(await db("rpc/begin_run", { method: "POST", body: { min_gap_seconds: MIN_GAP_SECONDS } }))) {
      console.log("방금 수집해서 건너뜁니다.");
      return;
    }
  }

  // 지난 실행에서 출처마다 언제 읽었는지·실패했는지·언제까지 쉬는지. 읽는 간격과 쉬기를 여기서 이어 간다.
  const previous = db ? (await db("runs?select=result&id=eq.1"))[0]?.result?.sources ?? {} : {};
  const sources = {};
  // 두 게시판이 한 피드를 공유한다. 직접 요청을 쉬는 동안에도 피드는 매 실행 한 번 읽는다.
  const feed = fetchText(WHATDEAL_RSS).then(xml => parseWhatdeal(xml, now))
    .catch(cause => ({ error: cause.message }));
  await Promise.all(SOURCES.map(async (source) => {
    const before = previous[source.key] ?? {};
    const wait = nextReadAt(source, before);
    const result = sources[source.key] = {};
    let deals = [];
    if (db && wait && now < wait) {
      if (!source.feed) {
        sources[source.key] = { ...before, skipped: true };
        return;
      }
      for (const key of ["triedAt", "missed", "retryAfter", "directError"]) {
        if (before[key] != null) result[key] = before[key];
      }
    } else if (source.url) {
      result.triedAt = now.toISOString();
      try {
        deals = await readSource(source, now, Boolean(before.missed));
      } catch (cause) {
        result.directError = cause.message;
        result.missed = true;
        if (/응답 (430|429|403)\b/.test(cause.message) && source.backoffMinutes) {
          result.retryAfter = new Date(+now + source.backoffMinutes * 60000).toISOString();
        }
      }
    }
    const feedIds = new Set();
    if (source.feed) {
      const shared = await feed;
      if (shared.error) result.feedError = shared.error;
      else {
        const direct = new Set(deals.map(deal => deal.source_id));
        for (const deal of shared[source.key]) {
          if (direct.has(deal.source_id)) continue;
          feedIds.add(deal.source_id);
          deals.push(deal);
        }
        result.rss = feedIds.size;
      }
    }
    result.read = deals.length;
    if (!deals.length) {
      // 정상 피드에 이 게시판 글이 없을 수도 있다.
      if (result.rss == null) result.error = [result.directError, result.feedError].filter(Boolean).join(" / ");
      return;
    }
    if (db) {
      try {
        Object.assign(result, await save(db, source, deals, now, feedIds));
        result.withThumbnail = deals.filter(deal => deal.thumbnail).length;
      } catch (cause) {
        result.error = cause.message;
        result.missed = true;
      }
    } else {
      await fillImages(source, deals, fetchText);
      console.log(`  [${source.key}] 이미지 ${deals.filter(deal => deal.thumbnail).length}/${deals.length}`);
      const first = deals[0];
      console.log(`  예) [${source.key}] ${first.mall ?? "-"} | ${first.title} | ${first.price ?? "-"} | ${first.url}`);
    }
  }));

  for (const [key, value] of Object.entries(sources)) {
    console.log(value.skipped ? `${key}: 이번에는 건너뜀${value.retryAfter ? ` (${new Date(value.retryAfter).toLocaleTimeString("ko-KR")}까지 쉼)` : ""}`
      : value.error ? `${key}: 실패 — ${value.error}${value.retryAfter ? ` → ${new Date(value.retryAfter).toLocaleTimeString("ko-KR")}까지 쉼` : ""}`
      : `${key}: ${value.read}개 읽음${value.rss != null ? ` (왓딜 RSS ${value.rss}개)` : ""}${value.directError ? ` · 직접 요청 ${value.directError}` : ""}${value.feedError ? ` · RSS ${value.feedError}` : ""}${db ? `, 새 글 ${value.added}개, 가격 바뀜 ${value.changed}개` : ""}`);
  }

  if (db) {
    // 지난 글은 지우지 않는다. 쌓인 글이 화면의 과거 쪽과 가격 추이의 기록이 된다.
    await db("runs?id=eq.1", { method: "PATCH", body: { finished_at: new Date().toISOString(), result: { sources } }, prefer: "return=minimal" });
  }
  // 이번에 읽으려 한 곳을 모두 못 읽었으면 실패로 끝내 작업 스케줄러가 알아차리게 한다.
  const tried = Object.values(sources).filter((value) => !value.skipped);
  if (tried.length && tried.every((value) => value.error)) process.exitCode = 1;
}

// 이 출처를 다음에 읽어도 되는 시각. 거절당해 쉬는 중이면 그 끝, 읽는 간격이 있으면 지난번 시도 + 간격. 제한이 없으면 null.
// 수집기가 30분마다 돌므로 간격에서 5분을 빼 두어, 몇 초 늦게 돈 실행이 한 번을 통째로 건너뛰지 않게 한다.
function nextReadAt(source, before) {
  const times = [];
  if (before.retryAfter) times.push(new Date(before.retryAfter));
  if (source.everyMinutes && before.triedAt) times.push(new Date(+new Date(before.triedAt) + (source.everyMinutes - 5) * 60000));
  return times.length ? new Date(Math.max(...times)) : null;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main().catch((cause) => {
  console.error(`수집 실패: ${cause.message}`);
  process.exitCode = 1;
});
