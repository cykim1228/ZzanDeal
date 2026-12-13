/**
 * 네이버 쇼핑 최저가 찾기. 네이버 개발자센터의 공식 "검색 > 쇼핑" API 를 쓴다(하루 25,000번까지 무료).
 * https://developers.naver.com/docs/serviceapi/search/shopping/shopping.md
 *
 * 핫딜 제목에서 쇼핑몰·가격·배송 문구를 걷어내 검색어를 만들고, 검색 결과 가운데
 * 검색어 낱말이 충분히 들어 있는 새 상품만 골라 가장 싼 값을 고른다. 액세서리·중고·다른 용량이 섞이지 않게 하려는 것이다.
 * 네트워크 호출은 searchNaver 하나뿐이고 나머지는 글자만 다룬다.
 */

const NAVER_URL = "https://openapi.naver.com/v1/search/shop.json";
const RESULTS = 20;                // 한 번에 받는 검색 결과 수
const QUERY_WORDS_MAX = 8;         // 검색어 낱말 수 상한. 너무 길면 아무것도 안 나온다
const MATCH_RATIO = 0.6;           // 검색어 낱말 가운데 이만큼이 상품명에 들어 있어야 같은 상품으로 본다
const NEW_PRODUCT_TYPES = new Set(["1", "2", "3"]);   // 일반 상품(가격비교·비매칭·매칭). 중고·단종·판매예정은 뺀다

const stripTags = (text) => String(text ?? "").replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const squash = (text) => stripTags(text).toLowerCase().replace(/\s+/g, "");

/** 핫딜 제목 → 네이버 검색어. 못 만들면 null (가격·쇼핑몰만 있는 제목 등). */
export function marketQuery(title) {
  let text = stripTags(title)
    .replace(/\[[^\]]*\]|【[^】]*】/g, " ")                       // [G마켓] [카드할인] 같은 머리말
    .replace(/\([^)]*(원|무료|배송|무배|유배|카드|쿠폰|%|\$|₩|￦)[^)]*\)/g, " ")   // (25,900원/무료) 같은 가격·배송 괄호
    .replace(/\d+(\.\d+)?\s*%/g, " ")                                          // 8% 할인
    .replace(/[\d,]+\s*원|￦\s*[\d,]+|₩\s*[\d,]+|\$\s*[\d.,]+/g, " ")         // 괄호 밖 가격
    .replace(/무료\s*배송|무배|최저가|역대가|핫딜|특가|할인|선착순|네이버\s*멤버십|멤버십|네멤|타겟\s*쿠폰|오늘만|타임딜|라이브|적립/g, " ")
    .replace(/[^0-9a-zA-Z가-힣.+\-xX×\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = text.split(" ").filter((word) => word.length >= 2 || /\d/.test(word)).slice(0, QUERY_WORDS_MAX);
  text = words.join(" ");
  return /[가-힣a-zA-Z]{2,}/.test(text) ? text : null;
}

/** 검색 결과에서 같은 상품으로 볼 만한 것 가운데 가장 싼 것. 없으면 null. */
export function pickLowest(items, query) {
  const words = query.toLowerCase().split(/[\s+]+/).filter((word) => word.length >= 2);
  if (!words.length) return null;
  let best = null;
  for (const item of items) {
    if (!NEW_PRODUCT_TYPES.has(String(item.productType))) continue;
    const name = squash(item.title);
    const hit = words.filter((word) => name.includes(word.replace(/\s+/g, ""))).length;
    if (hit / words.length < MATCH_RATIO) continue;
    const price = Number(item.lprice);
    if (!(price > 0)) continue;
    if (!best || price < best.lowest) {
      best = { lowest: price, item_title: stripTags(item.title).slice(0, 300), item_link: item.link || null, item_mall: item.mallName || null };
    }
  }
  return best;
}

/** 네이버 쇼핑 검색. 정확도순 결과를 돌려준다. */
export async function searchNaver(query, { clientId, clientSecret, timeoutMs = 15000 }) {
  const url = `${NAVER_URL}?${new URLSearchParams({ query, display: String(RESULTS), sort: "sim" })}`;
  const response = await fetch(url, {
    headers: { "X-Naver-Client-Id": clientId, "X-Naver-Client-Secret": clientSecret },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`네이버 ${response.status}: ${data.errorMessage || data.errorCode || "요청 실패"}`);
  return data.items ?? [];
}
