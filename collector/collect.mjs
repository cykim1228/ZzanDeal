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
 * 새 글은 넣고, 이미 있는 글은 조회수·추천수·종료 여부·제목·가격만 새로 고친다.
 * 한 곳을 못 읽어도 나머지는 계속하고, 결과는 runs 표에 적어 화면이 "가져오지 못한 곳"을 보여 주게 한다.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SOURCES, parseRuliwebCounts } from "./parsers.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DB_SCHEMA = "zzandeal";
const USER_AGENT = "ZzanDeal/1.0 (personal hot-deal reader)";
const FETCH_TIMEOUT_MS = 15000;
/** 이 시간 안에 다시 실행하면 건너뛴다. 실수로 연달아 돌려도 원 사이트에 요청이 몰리지 않게 한다. */
const MIN_GAP_SECONDS = 60;
/** 이 기간보다 오래된 글은 지운다. */
const KEEP_DAYS = 14;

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
  const known = await db(`posts?select=source_id,posted_at&source=eq.${source.key}&source_id=in.(${ids})`);
  const firstPostedAt = new Map(known.map((row) => [row.source_id, row.posted_at]));
  const rows = deals.map((deal) => ({
    ...deal, posted_at: firstPostedAt.get(deal.source_id) ?? deal.posted_at, stats_at: now.toISOString(),
  }));
  await db("posts?on_conflict=source,source_id", { method: "POST", body: rows, prefer: "resolution=merge-duplicates,return=minimal" });
  return deals.filter((deal) => !firstPostedAt.has(deal.source_id)).length;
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

  const sources = {};
  await Promise.all(SOURCES.map(async (source) => {
    try {
      const deals = await readSource(source, now);
      sources[source.key] = { read: deals.length };
      if (db) sources[source.key].added = await save(db, source, deals, now);
      else console.log(`  예) [${source.key}] ${deals[0].mall ?? "-"} | ${deals[0].title} | ${deals[0].price ?? "-"} | 조회 ${deals[0].views ?? "-"} 추천 ${deals[0].likes ?? "-"}`);
    } catch (cause) {
      sources[source.key] = { error: cause.message };
    }
  }));

  for (const [key, value] of Object.entries(sources)) {
    console.log(value.error ? `${key}: 실패 — ${value.error}` : `${key}: ${value.read}개 읽음${db ? `, 새 글 ${value.added}개` : ""}`);
  }

  if (db) {
    const oldest = new Date(now.getTime() - KEEP_DAYS * 86400000).toISOString();
    await db(`posts?collected_at=lt.${encodeURIComponent(oldest)}`, { method: "DELETE", prefer: "return=minimal" });
    await db("runs?id=eq.1", { method: "PATCH", body: { finished_at: new Date().toISOString(), result: { sources } }, prefer: "return=minimal" });
  }
  // 모든 곳을 못 읽었으면 실패로 끝내 작업 스케줄러가 알아차리게 한다.
  if (Object.values(sources).every((value) => value.error)) process.exitCode = 1;
}

main().catch((cause) => {
  console.error(`수집 실패: ${cause.message}`);
  process.exitCode = 1;
});
