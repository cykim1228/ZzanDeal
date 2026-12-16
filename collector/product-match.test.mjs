import test from "node:test";
import assert from "node:assert/strict";
import ProductMatch from "../product-match.js";

const { identify, same } = ProductMatch;
const matches = [
  ["컬쳐랜드상품권(모바일문화상품권) 5만원", "컬쳐랜드 50,000원권 (46,500원/무료배송)"],
  ["로지텍 MX Master 4 무선 블루투스 마우스 최신상", "로지텍 mx 마스터 4 무선 블루투스 마우스 신형"],
  ["칠성사이다제로 210ml x 30캔", "칠성사이다 제로 210ml 30개"],
  ["제주 삼다수 2L 12병", "제주삼다수 2000ml×12개"],
  ["삼성전자 990 PRO SSD 1TB", "삼성 990 PRO SSD 1024GB"],
  ["에어팟 프로 3세대", "AirPods Pro 3"],
  ["에디파이어 MW6T", "에디파이어 (MW6T) 액티브 서브우퍼 스피커"],
  ["[쿠팡] 갤럭시 S25 울트라 256GB", "갤럭시S25 Ultra 256 GB (무료배송)"],
];
for (const [a,b] of matches) test(a, () => {
  for (const [from,to] of [[a,b],[b,a]]) {
    const product = identify(from);
    assert.ok(product.search.some(word => new RegExp(word.replaceAll("*",".*"),"i").test(to)), "검색 후보 포함");
    assert.ok(same(product, identify(to)), "상품 판별");
  }
});

for (const [a,b] of [
  ["컬쳐랜드 5만원권","컬쳐랜드 1만원권"],
  ["아이폰 17 프로 256GB","아이폰 17 프로 맥스 256GB"],
  ["갤럭시 S25 256GB","갤럭시 S25 512GB"],
  ["갤럭시 S25 256GB","갤럭시 S25 256GB 케이스"],
  ["로지텍 MX Master 4","로지텍 MX Master 3S"],
  ["삼성 모니터 (S32A)","삼성 모니터 (S32B)"],
  ["제로 콜라 355ml 24캔","제로 콜라 355ml 30캔"],
  ["칠성사이다 제로 210ml 30캔","칠성사이다 제로 250ml 30캔"],
  ["펩시 제로 라임 355ml 24캔","펩시 제로 망고 355ml 24캔"],
  ["RTX 5070 Ti 16GB","RTX 5070 16GB"],
]) test(`${a}와 ${b} 구분`, () => assert.equal(same(identify(a), identify(b)), false));
