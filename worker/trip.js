import { clean, mcp, safeRead } from "./connector-http.js";
import { trip } from "./providers.js";

// https://github.com/Trip-com-Group/trip-deals-plugin/tree/main/skills/trip-travel-search
// The service can resume one product at a time. A successful handshake
// alone does not mean searches are available.
const products = {
  search_hotels: "숙소",
  search_flights: "항공편",
  search_trains: "기차",
  search_car_rentals: "렌터카",
};
export const tripGuidance = `공식 Trip.com 여행 검색입니다. 목록에 있는 상품만 조회하고 필요한 장소·날짜·인원·시간이 없으면 JSON {"name":"finish","question":"꼭 필요한 조건만 묻는 질문"}으로 답하세요. 기술 필드는 직접 채우고, 이름·연락처·인증 정보·대화 원문은 절대 보내지 마세요.
숙소는 head(locale en-US, currency, deviceType Mobile, userCountryCode, pos), destination(cityName, 정확한 위도와 경도), stay(checkIn·checkOut yyyyMMdd, roomCount 1, adults)를 사용하세요. 항공편은 head, route(도시 IATA, 공항 지정 시 AIRPORT), dates(departureStart/End, 왕복 returnStart/End, yyyy-MM-dd), tripType OW/RT, cabin, passengers(adults, children, infants), limit가 필요합니다. 기차는 역·도시명과 yyyy-MM-dd, 왕복 돌아오는 편은 사용자가 고른 가는 편을 사용하세요. 렌터카는 현지 시각 yyyy-MM-dd HH:mm, 인수·반납 조건과 필터 적용 여부를 확인하세요.
상품별로 반환된 링크만 그대로 제공하고 항공은 캐시, 숙소·렌터카는 참고가, 기차는 최저가이며 최종 가격과 잔여 여부는 Trip.com에서 확인한다고 안내하세요. 예약하지 마세요. 미제공 상품은 일시 중단을 알리고 재시도하거나 복구 시점·가격·링크를 추측하지 마세요.`;

const policy = {
  select: (tool) => Object.hasOwn(products, tool.name) && safeRead(tool),
  validate(schema, args) {
    if (
      schema.type !== "object" ||
      !schema.properties ||
      !args ||
      typeof args !== "object" ||
      Array.isArray(args)
    )
      return false;
    const text = JSON.stringify(args);
    return (
      text.length <= 4000 &&
      clean(args) === text &&
      !/@|https?:\/\/|"(?:email|phone|contact|passport|fullName|userName|address|creditCard|userId)"\s*:/i.test(
        text,
      ) &&
      (schema.required ?? []).every((k) => Object.hasOwn(args, k)) &&
      Object.keys(args).every((k) => Object.hasOwn(schema.properties, k))
    );
  },
};

export async function tripSearch(item, operation) {
  if (
    item.kind !== "mcp" ||
    item.value.provider !== trip.id ||
    item.value.endpoint !== trip.mcp ||
    item.value.username ||
    item.value.secret
  )
    throw Error("invalid Trip.com connection");
  return mcp(item, operation, fetch, policy);
}

export async function tripStatus(item) {
  const { menu } = await tripSearch(item, null);
  return menu.map((t) => products[t.name]);
}

export const tripUnavailable =
  "Trip.com 플러그인의 여행 검색이 일시 중단되어 지금은 조회할 수 없어요.";
