-- 짠딜 DB 설정. Supabase 대시보드의 SQL Editor에서 한 번 실행한다. (다시 실행해도 안전하다)
--
-- 이 Supabase 프로젝트는 여러 서비스가 함께 쓴다. 서비스마다 스키마를 하나씩 두어 서로 섞이지 않게 한다.
--   public    미픽 (기존 그대로)
--   zzandeal  짠딜 (이 파일)
-- 새 서비스를 추가할 때도 같은 방식으로 스키마를 따로 만든다.
--
-- 실행한 뒤 대시보드에서 한 가지를 직접 해야 한다:
--   Project Settings → Data API → Exposed schemas 에 zzandeal 을 추가
-- 그래야 화면(index.html)이 이 스키마를 읽을 수 있다.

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

-- ── 푸시 구독과 키워드 ─────────────────────────────────────────────────────
-- 브라우저(기기)마다 한 줄. endpoint 가 그 기기의 비밀 주소 노릇을 하므로 표는 밖에서 직접 읽거나 쓸 수 없게 막고,
-- 아래 함수로만 다룬다. 함수는 endpoint 를 아는 쪽(그 브라우저)만 자기 줄을 읽고 고칠 수 있게 한다.
create table if not exists zzandeal.subscriptions (
  endpoint   text primary key,
  p256dh     text not null,
  auth       text not null,
  keywords   text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table zzandeal.subscriptions enable row level security;

create or replace function zzandeal.save_subscription(p_endpoint text, p_p256dh text, p_auth text, p_keywords text[])
returns text[] language plpgsql security definer set search_path = zzandeal as $$
declare
  cleaned text[];
begin
  if p_endpoint !~ '^https://' or length(p_endpoint) > 1000 or length(p_p256dh) > 200 or length(p_auth) > 100 then
    raise exception '구독 정보가 올바르지 않습니다';
  end if;
  -- 앞뒤 공백을 떼고, 빈 것·너무 긴 것·겹치는 것을 뺀다. 최대 30개.
  select coalesce(array_agg(k), '{}') into cleaned from (
    select distinct on (lower(k)) k from (select btrim(unnest(p_keywords)) as k) t
    where k <> '' and length(k) <= 40 limit 30
  ) u;
  -- 나만 쓰는 서비스다. 누가 구독을 무더기로 넣어 푸시를 남용하지 못하게 기기 수를 제한한다.
  if not exists (select 1 from subscriptions where endpoint = p_endpoint) and (select count(*) from subscriptions) >= 20 then
    raise exception '등록할 수 있는 기기 수를 넘었습니다';
  end if;
  insert into subscriptions (endpoint, p256dh, auth, keywords)
  values (p_endpoint, p_p256dh, p_auth, cleaned)
  on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth, keywords = excluded.keywords, updated_at = now();
  return cleaned;
end $$;

-- 등록된 기기가 아니면 null, 등록된 기기면 그 기기의 키워드.
create or replace function zzandeal.get_keywords(p_endpoint text)
returns text[] language sql stable security definer set search_path = zzandeal as $$
  select keywords from subscriptions where endpoint = p_endpoint;
$$;

create or replace function zzandeal.delete_subscription(p_endpoint text)
returns void language sql security definer set search_path = zzandeal as $$
  delete from subscriptions where endpoint = p_endpoint;
$$;

revoke all on function zzandeal.save_subscription(text, text, text, text[]) from public;
revoke all on function zzandeal.get_keywords(text) from public;
revoke all on function zzandeal.delete_subscription(text) from public;
grant execute on function zzandeal.save_subscription(text, text, text, text[]) to anon, authenticated;
grant execute on function zzandeal.get_keywords(text) to anon, authenticated;
grant execute on function zzandeal.delete_subscription(text) to anon, authenticated;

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
-- 수집 함수의 주소는 열려 있으므로, 누가 연달아 불러도 원 사이트에 요청이 몰리지 않게 여기서 막는다.
create or replace function zzandeal.begin_run(min_gap_seconds int)
returns boolean language plpgsql security definer set search_path = zzandeal as $$
begin
  update runs set started_at = now()
  where id = 1 and (started_at is null or started_at < now() - make_interval(secs => min_gap_seconds));
  return found;
end $$;
revoke all on function zzandeal.begin_run(int) from public;
grant execute on function zzandeal.begin_run(int) to service_role;

-- ── 예약 실행 ──────────────────────────────────────────────────────────────
-- 1시간마다(매시 정각) 수집 함수를 부른다. 주기를 바꾸려면 '0 * * * *' 만 고쳐 이 블록을 다시 실행한다.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'zzandeal-collect',
  '0 * * * *',
  $$ select net.http_post(
       url := 'https://irsdzfgizegrgjqduhxk.supabase.co/functions/v1/zzandeal-collect',
       headers := '{"Content-Type": "application/json"}'::jsonb,
       body := '{}'::jsonb
     ) $$
);
