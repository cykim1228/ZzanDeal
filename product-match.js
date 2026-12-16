// 가격 추이용 상품 식별. 서버 검색에는 제목에 실린 표기를, 비교에는 단위를 통일한 값을 쓴다.
const ProductMatch = (() => {
  const aliases = [
    [/로지텍|logitech/g, "로지텍", "logitech"], [/마스터|master/g, "master", "마스터"],
    [/애플|apple/g, "애플", "apple"], [/아이폰|iphone/g, "아이폰", "iphone"], [/에어팟|airpods?/g, "에어팟", "airpod"],
    [/갤럭시|galaxy/g, "갤럭시", "galaxy"], [/삼성전자|samsung/g, "삼성", "samsung"],
    [/컬처랜드/g, "컬쳐랜드"], [/제로슈[거가]/g, "제로"],
    [/울트라/g, "ultra"], [/플러스/g, "plus"], [/맥스/g, "max"], [/프로(?!틴|그램|젝|모션)/g, "pro"],
  ];
  const units = {
    kg: ["g", 1000], g: ["g", 1], mg: ["g", .001], l: ["ml", 1000], ml: ["ml", 1],
    tb: ["gb", 1024], gb: ["gb", 1], mah: ["mah", 1], hz: ["hz", 1], 인치: ["인치", 1],
  };
  const noise = /무료배송|배송비포함|무배|쿠폰적용가?|카드할인|할인쿠폰|타[겟켓](?:쿠폰필요)?|네이버멤버십|네멤|역대최저가|역대가|최저가|체감가|특가|핫딜|정품|국내배송|오늘만|최신상|신형|생수전문배송|(?:무라벨|유라벨|라벨)\s*(?:랜덤출고|랜덤)?|한정수량|품절|종료|지마켓|g마켓|쿠팡|11번가|네이버쇼핑/g;
  const generic = new Set(["무선","유선","블루투스","마우스","키보드","게이밍","노트북","모니터","사이즈","세트","상품권","모바일","무료","할인","배송","쿠폰","제품","추천","디지털","공식","판매","이어폰","pro","max","plus","ultra"]);
  const unique = values => [...new Set(values)];
  const tokens = text => text.match(/[a-z]+|[가-힣]+|\d+/g) || [];

  function identify(title) {
    let text = String(title).normalize("NFKC").toLowerCase().replace(/(?<=\d),(?=\d{3})/g, "")
      .replace(noise, " ").replace(/(?:배송비|판매가|가격)\s*[:：]?\s*\d+원?/g, " ");
    const specs = [];
    text = text.replace(/(\d+)\s*\+\s*등급/g, "$1플러스등급").replace(/(\d+)\s*인치형/g, "$1인치");
    const gift = /상품권|금액권|기프트카드|컬[쳐처]랜드|해피머니/.test(text);
    if (gift) {
      // 액면가와 실제 판매가를 구분한다.
      text = text.replace(/(\d+(?:\.\d+)?)\s*(만|천)\s*(?:원권?|권)?|(\d{4,})\s*원권/g,
        (_, n, scale, won) => { specs.push(Number(won || n * (scale === "만" ? 10000 : 1000)) + "원권"); return " "; });
      if (!specs.length) text = text.replace(/(\d+000)\s*원/, (_, n) => { specs.push(n + "원권"); return " "; });
      text = text.replace(/모바일문화상품권|문화상품권|모바일상품권|상품권/g, " ");
    }
    text = text.replace(/\d+(?:\.\d+)?\s*(?:만?원|%|달러)|[₩$]\s*\d+(?:\.\d+)?/g, " ")
      .replace(/(?<![a-z\d.])(\d{1,2})\s*\+\s*(\d{1,2})(?![\d.]|\s*(?:g|kg|ml|l|개|팩|입|tb))/g, (_, a, b) => " " + (+a + +b) + "개 ")
      .replace(/(\d+(?:\.\d+)?)\s*(kg|mg|g|ml|l|gb|tb|mah|hz|인치)(?![a-wyz])/g, (_, n, unit) => {
        const [name, factor] = units[unit];
        specs.push(Number((n * factor).toFixed(4)) + name);
        return " ";
      })
      .replace(/(?:[x×*]\s*)?(\d+)\s*(개입|개|입|팩|캔|병|봉지?|매|롤|장|박스|포|정|캡슐|세트)(?!월|인|보|품)/g,
        (_, n, unit) => { specs.push(+n + (["세트","박스","매","정","캡슐"].includes(unit) ? unit : "개")); return " "; })
      .replace(/(?:^|\s)[x×*]\s*(\d+)(?=\s|$)/g, (_, n) => { specs.push(+n + "개"); return " "; })
      .replace(/(\d+)\s*세대/g, "$1").replace(/(?:19|20)\d\d년형/g, " ");
    const raw = tokens(text);
    const alternate = [];
    for (const [pattern, word, synonym] of aliases) {
      if (text.match(pattern)) alternate.push(synonym && text.includes(word) ? synonym : word);
      text = text.replace(pattern, " " + word + " ");
    }
    const parts = tokens(text);
    const numbers = parts.filter(t => /^\d+$/.test(t)).sort();
    const names = parts.filter(t => !/^\d+$/.test(t) && !generic.has(t));
    const variants = unique([
      ...parts.filter(t => /^(pro|ultra|max|plus|ti|super|lite|mini|fe|se|tkl|oc|oled|anc)$/.test(t)),
      ...(text.match(/제로|무설탕|디카페인|리퍼|중고|해외직구|라이트|티타늄|케이스|보호필름|액정필름|충전기|완본체|파인애플|라임|레몬|오리지널|딸기|초코|망고|복숭아|사은품|벌크/g) || []),
    ]).sort();
    const model = parts.flatMap((p,i) => {
      if (!/^[a-z]+$/.test(p) || !/^\d+$/.test(parts[i+1] || "")) return [];
      const suffix = /^[a-z]{1,3}$/.test(parts[i+2] || "") && !/^(ssd|ram|usb|led|oc)$/.test(parts[i+2]) ? parts[i+2] : "";
      return [p + parts[i+1] + suffix];
    });
    const key = parts.join("");
    const grams = new Set(Array.from({length: Math.max(0, key.length - 1)}, (_,i) => key.slice(i, i+2)));
    // 띄어쓰기·하이픈이 다르거나 괄호 안에만 모델명이 있는 글도 후보로 찾는다.
    const terms = unique(raw.filter(t => t.length >= 2 && !generic.has(t) && !/^\d{1,2}$/.test(t)));
    const search = unique([...model.map(m => m.match(/[a-z]+|\d+/g).join("*")), ...terms.filter(t => /^\d{3,}$/.test(t)), ...terms.slice(0, 3), ...alternate, ...terms.slice(-2)])
      .filter(t => !generic.has(t)).slice(0, 6)
      .map(t => t.length >= 3 && /^[가-힣]+$/.test(t) ? [...t.slice(0, 8)].join("*") : t.slice(0, 32));
    const labels = unique([...model, ...numbers.filter(n => !model.some(m => m.includes(n))), ...names, ...variants])
      .filter(n => !model.some(m => m !== n && m.startsWith(n))).slice(0, 6);
    return { key, names, numbers, variants,
      model, grams, specs: specs.sort(), search, labels: [...labels, ...specs] };
  }

  function same(a,b) {
    if (!a.key || !b.key || !a.names.length || !b.names.length) return false;
    for (const field of ["numbers","specs","variants"]) {
      if (a[field].join("|") !== b[field].join("|")) return false;
    }
    if (a.key === b.key) return true;
    // 숫자가 같아도 모델 코드의 앞뒤 문자가 다르면 별도 제품으로 본다.
    if (a.model.length && b.model.length && !a.model.some(m => b.model.includes(m))) return false;
    const shared = unique(a.names.filter(t => t.length >= 2 && b.names.includes(t)));
    const model = a.model.some(m => m.length >= 4 && b.model.includes(m));
    const common = [...a.grams].filter(g => b.grams.has(g)).length;
    // 전체 이름이 비슷하거나, 긴 제목 안에 짧은 이름과 규격이 함께 있는 경우를 구분한다.
    const dice = 2 * common / (a.grams.size + b.grams.size || 1);
    const containment = common / Math.max(1, Math.min(a.grams.size, b.grams.size));
    if (model && (containment >= .8 || (shared.length >= 2 && dice >= .55))) return true;
    if (dice >= .8 && (shared.length || common >= 5)) return true;
    const specific = a.specs.length || a.numbers.length || shared.length >= 2;
    return specific && containment >= .85 && dice >= .53 && (shared.length > 0 || common >= 4);
  }
  return { identify, same };
})();
if (typeof module !== "undefined") module.exports = ProductMatch;
