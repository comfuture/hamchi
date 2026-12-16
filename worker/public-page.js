export function secure(s) {
  const u = new URL(s);
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port ||
    !u.hostname.includes(".") ||
    /^(\d+\.){3}\d+$/.test(u.hostname)
  )
    throw Error("url");
  return u;
}

// Never accept a confirmation, submit a prompt, or forward dialog text.
export function dismissDialogs(page, notify) {
  page.on("dialog", (dialog) => {
    dialog.dismiss().catch(() => {});
    notify();
  });
}

const failure = (output) => ({ failed: true, output });
const timeoutMessage =
  "페이지 응답 시간이 초과됐어요. 같은 URL을 반복하지 말고 다른 공식 페이지나 검색 발췌를 활용하세요.";

function extract() {
  const body =
    document.querySelector("main")?.innerText?.trim() ||
    document.body?.innerText?.trim() ||
    "";
  return {
    title: document.title.slice(0, 180),
    body: body.slice(0, 2700),
    links: [...document.links]
      .filter((a) => a.innerText.trim() && a.href.startsWith("https://"))
      .slice(0, 6)
      .map((a) => a.innerText.trim().slice(0, 45) + " " + a.href.slice(0, 170)),
  };
}

// Only for a fresh, isolated workflow page. Interactive tabs keep their assets.
export async function readPage(page, target, timeout = 20000) {
  let dialog = false,
    blocked = false,
    response,
    timedOut = false;
  dismissDialogs(page, () => {
    dialog = true;
  });
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    let allow = false;
    try {
      secure(req.url());
      allow =
        req.method() === "GET" &&
        !["image", "media", "font"].includes(req.resourceType());
    } catch {}
    if (!allow && req.isNavigationRequest() && req.frame() === page.mainFrame())
      blocked = true;
    (allow ? req.continue() : req.abort()).catch(() => {});
  });
  page.on("response", (res) => {
    const req = res.request();
    if (req.isNavigationRequest() && req.frame() === page.mainFrame())
      response = res;
  });
  try {
    await page.goto(target, { waitUntil: "domcontentloaded", timeout });
  } catch (error) {
    timedOut = error.name === "TimeoutError";
    if (!timedOut && !blocked && !dialog)
      return failure(
        "페이지에 연결할 수 없어요. 검색 결과의 다른 공개 주소를 확인하세요.",
      );
  }
  // A slow third-party script can block DOMContentLoaded after the main
  // document is readable. Keep only content backed by an HTTPS success.
  if (!timedOut) await new Promise((resolve) => setTimeout(resolve, 650));
  if (blocked)
    return failure(
      "사이트가 폼 제출 또는 허용되지 않는 이동을 요청했어요. 읽기 전용으로 확인할 수 있는 다른 출처를 찾으세요.",
    );
  if (response && !response.ok())
    return failure(
      "페이지가 HTTP " +
        response.status() +
        "을 반환했어요. 다른 공개 출처를 찾으세요.",
    );
  if (!response || !page.url().startsWith("https://"))
    return failure(
      timedOut
        ? timeoutMessage
        : "공개 페이지를 열지 못했어요. 다른 자료를 확인하세요.",
    );
  let timer;
  try {
    const data = await Promise.race([
      page.evaluate(extract),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), 3500);
      }),
    ]);
    if (!data) return failure(timeoutMessage);
    if (!data.body)
      return failure(
        dialog
          ? "사이트 대화상자를 닫았으나 읽을 본문이 없어요. 다른 출처를 확인하세요."
          : "읽을 본문이 없어요. 검색 발췌나 다른 출처를 확인하세요.",
      );
    return {
      output: [
        secure(page.url()).href,
        response.status(),
        ...(timedOut ? ["일부만 로드된 페이지입니다."] : []),
        data.title,
        data.body,
        ...data.links,
      ]
        .join("\n")
        .slice(0, 4000),
      failed: false,
    };
  } catch {
    return failure(
      "페이지가 변경되어 본문을 읽지 못했어요. 다른 출처를 확인하세요.",
    );
  } finally {
    clearTimeout(timer);
  }
}
