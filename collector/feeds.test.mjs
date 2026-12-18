import test from "node:test";
import assert from "node:assert/strict";
import { parseWhatdeal, ppomppuImages, whatdealImage } from "./parsers.mjs";
import { save } from "./collect.mjs";

const now = new Date("2026-12-16T07:20:00Z");
const item = (key, details) => `<item><title><![CDATA[간식 &amp; 음료]]></title>
  <link>https://whatdeal.kr/share/${key}/abc</link><description>${details}</description>
  <pubDate>Wed, 16 Dec 2026 16:15:06 +0900</pubDate></item>`;

test("출처별 원문 주소, 가격·배송 생략, 중복과 다른 게시판 제외", () => {
  const fm = item("fmkorea_123", "알리 · 무료");
  const { fmkorea, arca } = parseWhatdeal(fm + fm + item("arca_123", "9,000원 · 쿠팡 · 2,500원")
    + item("arca_456", "1,000원 · 지마켓") + item("etc_1", "") + item("arca_42x", ""), now);
  assert.equal(fmkorea.length, 1);
  assert.equal(arca.length, 2);
  assert.equal(fmkorea[0].url, "https://www.fmkorea.com/123");
  assert.equal(fmkorea[0].price, null);
  assert.equal(fmkorea[0].mall, "알리");
  assert.equal(arca[0].url, "https://arca.live/b/hotdeal/123");
  assert.equal(arca[0].title, "간식 & 음료");
  assert.equal(arca[0].posted_at, "2026-12-16T07:15:06.000Z");
  assert.equal(arca[0].price, "9,000원");
  assert.equal(arca[0].shipping, "2,500원");
  assert.equal(arca[1].shipping, null);
});

test("정상 피드에 대상 글이 없는 경우와 장애 구분", () => {
  assert.deepEqual(parseWhatdeal(item("other_1", ""), now), { fmkorea: [], arca: [] });
  assert.throws(() => parseWhatdeal("<html></html>", now), /형식/);
  assert.throws(() => parseWhatdeal(item("arca_1", ""), new Date(+now + 21600000)), /갱신/);
});

test("RSS로 기존 종료 글을 되살리지 않고 새 글만 저장", async () => {
  const { fmkorea } = parseWhatdeal(item("fmkorea_1", "") + item("fmkorea_2", ""), now);
  const writes = [];
  const db = async (path, opts) => {
    if (!opts) return [{ source_id: "1", ended: true, price: "100원" }];
    writes.push(opts.body);
    return opts.body;
  };
  const result = await save(db, { key: "fmkorea", feed: true }, fmkorea, now, new Set(["1", "2"]), async () => "");
  assert.equal(result.added, 1);
  assert.deepEqual(writes[0].map(r => r.source_id), ["2"]);
  assert.equal(writes[0][0].stats_at, null);
  assert.equal(writes[1].length, 1);
});

test("뽐뿌 목록에서 글 번호별 상품 이미지만 읽기", () => {
  const images = ppomppuImages(`<a class="baseList-thumb" href="view.php?id=ppomppu&amp;no=42"><img alt="" src="//cdn4.ppomppu.co.kr/zboard/data/_thumb/ppomppu/2/small_42.jpg?t=123"></a>
    <a class="baseList-thumb" href="view.php?id=ppomppu&no=43"><img src="//cdn3.ppomppu.co.kr/st/www/img/noimage/noimage.jpg"></a>`);
  assert.deepEqual([...images], [["42", "https://cdn4.ppomppu.co.kr/zboard/data/_thumb/ppomppu/2/small_42.jpg?t=123"]]);
});

const share = (key, image) => `<script type="application/ld+json">[{"@type":"Article",
  "url":"https://whatdeal.kr/share/${key}/abc","image":"${image}"}]</script>`;

test("공유 페이지의 해당 글 이미지만 사용", () => {
  const src = "https://image.fmkorea.com/files/attach/1.webp";
  assert.equal(whatdealImage(share("fmkorea_1", src), "fmkorea_1"), src);
  assert.equal(whatdealImage(share("fmkorea_1", src), "fmkorea_2"), null);
  assert.equal(whatdealImage(share("arca_1", "https://whatdeal.kr/static/logo.png"), "arca_1"), null);
});

test("기존 RSS 글의 빈 이미지만 보충하고 이미 있는 이미지는 다시 요청하지 않음", async () => {
  const { arca } = parseWhatdeal(item("arca_1", "") + item("arca_2", ""), now);
  const src = "https://whatdeal.kr/static/thumbcache/arca_1.webp";
  const reads = [], writes = [];
  const db = async (path, opts) => {
    if (!opts) return [{ source_id: "1", ended: true, thumbnail: null }, { source_id: "2", thumbnail: "old" }];
    writes.push([path, opts.method, opts.body]);
  };
  await save(db, { key: "arca", feed: true }, arca, now, new Set(["1", "2"]), async url => {
    reads.push(url);
    return share("arca_1", src);
  });
  assert.deepEqual(reads, ["https://whatdeal.kr/share/arca_1"]);
  assert.deepEqual(writes, [["posts?source=eq.arca&source_id=eq.1&thumbnail=is.null", "PATCH", { thumbnail: src }]]);
});
