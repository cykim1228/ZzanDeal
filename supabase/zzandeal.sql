-- 짠딜 DB 설정. Supabase 대시보드의 SQL Editor에서 한 번 실행한다. (다시 실행해도 안전하다)
--
-- 이 Supabase 프로젝트는 여러 서비스가 함께 쓴다. 서비스마다 스키마를 하나씩 두어 서로 섞이지 않게 한다.
--   public    미픽 (기존 그대로)
--   zzandeal  짠딜 (이 파일)
-- 새 서비스를 추가할 때도 같은 방식으로 스키마를 따로 만든다.
--
-- 실행한 뒤 대시보드에서 한 가지를 직접 해야 한다:
--   Project Settings → Data API → Exposed schemas 에 zzandeal 을 추가
-- 그래야 화면(index.html)과 수집기(collector/)가 이 스키마를 읽고 쓸 수 있다.

create schema if not exists zzandeal;

grant usage on schema zzandeal to anon, authenticated, service_role;
grant all on all tables in schema zzandeal to service_role;
alter default privileges in schema zzandeal grant all on tables to service_role;
alter default privileges in schema zzandeal grant all on sequences to service_role;

-- ── 핫딜 글 ────────────────────────────────────────────────────────────────
create table if not exists zzandeal.posts (
  id           bigint generated always as identity primary key,
  source       text not null,            -- ppomppu | ruliweb | quasarzone | fmkorea
  source_id    text not null,            -- 원 사이트의 글 번호
  title        text not null,
  url          text not null,
  mall         text,
  price        text,                     -- 원문 표기 그대로 ("8,820원", "￦3,700", "$19.99")
  shipping     text,
  category     text,
  thumbnail    text,
  posted_at    timestamptz not null,     -- 원 사이트에 올라온 시각 (알 수 없으면 처음 발견한 시각)
  collected_at timestamptz not null default now(),
  views        int,                      -- 읽은 시점의 조회수 (그 사이트 목록에 없으면 null)
  likes        int,                      -- 읽은 시점의 추천수
  stats_at     timestamptz,              -- 조회수·추천수를 마지막으로 읽은 시각
  ended        boolean not null default false,  -- 원 사이트가 종료로 표시한 글
  unique (source, source_id)
);
-- 이 파일을 예전 판으로 이미 실행했다면 표가 있으므로, 나중에 생긴 칸은 여기서 더한다.
alter table zzandeal.posts add column if not exists views int;
alter table zzandeal.posts add column if not exists likes int;
alter table zzandeal.posts add column if not exists stats_at timestamptz;
alter table zzandeal.posts add column if not exists ended boolean not null default false;
create index if not exists posts_posted_at_idx on zzandeal.posts (posted_at desc);
create index if not exists posts_collected_at_idx on zzandeal.posts (collected_at);

alter table zzandeal.posts enable row level security;
drop policy if exists "누구나 읽기" on zzandeal.posts;
create policy "누구나 읽기" on zzandeal.posts for select to anon, authenticated using (true);
grant select on zzandeal.posts to anon, authenticated;

-- ── 가격 변경 기록 ──────────────────────────────────────────────────────
-- posts 에는 마지막에 읽은 가격만 남는다. 글쓴이가 가격을 고치거나 종료로 바꾸면 그 전 값이 사라지므로,
-- 수집기가 글을 처음 넣을 때와 가격·종료 여부가 바뀔 때마다 여기에 한 줄씩 남긴다. 가격 추이 그래프가 이 기록을 쓴다.
create table if not exists zzandeal.price_changes (
  id       bigint generated always as identity primary key,
  post_id  bigint not null references zzandeal.posts (id) on delete cascade,
  price    text,                         -- posts.price 와 같은 원문 표기
  ended    boolean not null default false,
  seen_at  timestamptz not null default now()   -- 이 값을 처음 본 시각
);
create index if not exists price_changes_post_idx on zzandeal.price_changes (post_id, seen_at);

-- 이 표를 만들기 전에 모은 글은 지금 값을 올라온 시각의 첫 기록으로 넣어 둔다. (다시 실행해도 겹치지 않는다)
insert into zzandeal.price_changes (post_id, price, ended, seen_at)
select p.id, p.price, p.ended, p.posted_at from zzandeal.posts p
where not exists (select 1 from zzandeal.price_changes c where c.post_id = p.id);

alter table zzandeal.price_changes enable row level security;
drop policy if exists "누구나 읽기" on zzandeal.price_changes;
create policy "누구나 읽기" on zzandeal.price_changes for select to anon, authenticated using (true);
grant select on zzandeal.price_changes to anon, authenticated;

-- ── 네이버 쇼핑 최저가 ──────────────────────────────────────────────────
-- 수집기가 네이버 쇼핑 검색 API(공식)로 핫딜 상품의 그때 최저가를 찾아 적는다.
-- 새 글은 들어올 때 한 번, 아직 끝나지 않은 최근 글은 하루에 한 번 다시 찾는다. 같은 상품을 못 찾으면 lowest 를 비워 둔다.
create table if not exists zzandeal.market_prices (
  id          bigint generated always as identity primary key,
  post_id     bigint not null references zzandeal.posts (id) on delete cascade,
  query       text not null,             -- 네이버에 보낸 검색어 (제목에서 쇼핑몰·가격·배송 문구를 걷어낸 것)
  lowest      int,                       -- 비슷한 상품 가운데 가장 싼 값(원). 못 찾으면 null
  item_title  text,
  item_link   text,
  item_mall   text,
  checked_at  timestamptz not null default now()
);
create index if not exists market_prices_post_idx on zzandeal.market_prices (post_id, checked_at desc);

alter table zzandeal.market_prices enable row level security;
drop policy if exists "누구나 읽기" on zzandeal.market_prices;
create policy "누구나 읽기" on zzandeal.market_prices for select to anon, authenticated using (true);
grant select on zzandeal.market_prices to anon, authenticated;

-- ── 수집 기록 ──────────────────────────────────────────────────────────────
-- 한 줄만 둔다. 화면이 '마지막으로 가져온 시각'과 사이트별 성공·실패를 여기서 읽는다.
create table if not exists zzandeal.runs (
  id          int primary key check (id = 1),
  started_at  timestamptz,
  finished_at timestamptz,
  result      jsonb
);
insert into zzandeal.runs (id) values (1) on conflict do nothing;

alter table zzandeal.runs enable row level security;
drop policy if exists "누구나 읽기" on zzandeal.runs;
create policy "누구나 읽기" on zzandeal.runs for select to anon, authenticated using (true);
grant select on zzandeal.runs to anon, authenticated;

-- 수집을 시작해도 되는지 묻는다. 마지막 시작 뒤 min_gap_seconds 가 지났을 때만 true 를 주고 시작 시각을 적는다.
-- 수집기(collector/collect.mjs)를 실수로 연달아 돌려도 원 사이트에 요청이 몰리지 않게 여기서 막는다.
create or replace function zzandeal.begin_run(min_gap_seconds int)
returns boolean language plpgsql security definer set search_path = zzandeal as $$
begin
  update runs set started_at = now()
  where id = 1 and (started_at is null or started_at < now() - make_interval(secs => min_gap_seconds));
  return found;
end $$;
revoke all on function zzandeal.begin_run(int) from public;
grant execute on function zzandeal.begin_run(int) to service_role;

-- ── 예전 판 정리 ───────────────────────────────────────────────────────────
-- 처음에는 Supabase 안에서 수집(Edge Function + 예약 실행)하고 서버가 푸시 알림을 보냈다.
-- 지금은 집 안의 기기에서 수집하고(collector/), 알림은 화면이 직접 띄운다. 예전 판을 실행한 적이 있으면 그 흔적을 지운다.
do $$
begin
  if to_regclass('cron.job') is not null and exists (select 1 from cron.job where jobname = 'zzandeal-collect') then
    perform cron.unschedule('zzandeal-collect');
  end if;
end $$;
drop function if exists zzandeal.save_subscription(text, text, text, text[]);
drop function if exists zzandeal.get_keywords(text);
drop function if exists zzandeal.delete_subscription(text);
drop table if exists zzandeal.subscriptions;
