# 짠딜 (ZzanDeal)

핫딜 게시판에 올라온 새 글을 한곳에 모아 보여주고, 등록한 키워드가 들어간 글이 올라오면 브라우저 알림을 보내는 화면입니다. 짠허브의 `/zzandeal/` 에서 열립니다.

## 가져오는 곳

| 출처 | 방법 | 범위 |
|---|---|---|
| 뽐뿌 | RSS | 새 글 전체 |
| 루리웹 | RSS | 새 글 전체 |
| 퀘이사존 | 게시판 1페이지 | 새 글 전체 |
| 에펨코리아 | 게시판 1페이지 | 새 글 전체 |

제목·쇼핑몰·가격·원글 주소와 읽은 시점의 조회수·추천수만 저장하고, 본문과 이미지는 가져오지 않습니다. 글을 누르면 원글로 이동합니다.

조회수·추천수는 수집할 때마다 1페이지에 남아 있는 글만 새 값으로 바뀝니다. 에펨코리아는 목록에 조회수가 없어 추천수만, 루리웹은 게시판 목록을 한 번 더 읽어 붙입니다. 퀘이사존의 조회수는 "2.5천" 같은 어림값입니다.

## 구성

| 경로 | 역할 |
|---|---|
| `index.html` | 화면. Supabase에서 글 목록을 읽어 출처·검색어로 걸러 보여줍니다 |
| `config.js` | Supabase 주소와 공개 키, 푸시용 공개 키 |
| `sw.js` | 푸시 알림을 받아 띄우는 서비스 워커 |
| `malls/` | 쇼핑몰 태그에 붙이는 로고 아이콘. 각 쇼핑몰 사이트의 파비콘에서 바탕을 걷어낸 것입니다 |
| `sources/` | 출처 딱지에 붙이는 아이콘. 각 사이트의 파비콘입니다 |
| `supabase/zzandeal.sql` | DB 설정 (스키마·표·함수·1시간마다 수집 예약) |
| `supabase/functions/zzandeal-collect/index.ts` | 수집기. 네 곳을 읽어 새 글을 넣고 키워드 알림을 보냅니다 |

DB는 미픽과 같은 Supabase 프로젝트를 쓰되, 짠딜 것은 모두 `zzandeal` 스키마 안에 둡니다.

## 처음 설정 (한 번만)

1. **DB**: Supabase 대시보드 → SQL Editor 에 `supabase/zzandeal.sql` 을 붙여 넣고 실행합니다.
2. **스키마 열기**: Project Settings → Data API → Exposed schemas 에 `zzandeal` 을 추가합니다.
3. **수집기 배포**: Edge Functions → 새 함수, 이름 `zzandeal-collect`, `supabase/functions/zzandeal-collect/index.ts` 내용을 붙여 넣고, **Verify JWT 를 끄고** 배포합니다.
4. **알림 설정** (키워드 알림을 쓸 때):
   - `npx web-push generate-vapid-keys` 로 키 한 쌍을 만듭니다.
   - 공개 키(Public Key)는 `config.js` 의 `vapidPublicKey` 에 붙여 넣습니다.
   - Edge Functions → Secrets 에 `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`(`mailto:내메일`)를 넣습니다. 비공개 키는 저장소에 올리지 않습니다.
5. **배포**: 이 저장소를 Vercel에 `zzandeal` 프로젝트로 올립니다. 짠허브의 `vercel.json` 이 `/zzandeal/` 을 `zzandeal.vercel.app` 으로 연결합니다.

## 알아둘 점

- 수집은 1시간마다(매시 정각) 돕니다. 주기는 `zzandeal.sql` 맨 아래의 `'0 * * * *'` 로 바꿉니다. 알림도 그만큼 늦게 옵니다.
- 에펨코리아의 robots.txt는 자동 수집기에 핫딜 게시판을 허용하지 않습니다. 혼자 쓰는 용도로 1시간에 한 번 1페이지만 읽지만, 사이트 쪽에서 막으면 이 출처는 빠집니다.
- 14일이 지난 글은 수집할 때 지웁니다.
- 퀘이사존과 에펨코리아는 화면 구조가 바뀌면 읽지 못합니다. 그때는 화면 위쪽에 "가져오지 못한 곳"이 표시됩니다.
- 알림은 기기(브라우저)마다 따로 켭니다. 아이폰은 홈 화면에 추가한 뒤에만 알림을 받을 수 있습니다.
- 올라온 지 1시간 30분이 넘은 글과, 한 번 수집에서 6번째 이후로 맞은 글은 알림을 보내지 않습니다.

## 화면만 띄워 보기

```bash
python -m http.server 8773
```
