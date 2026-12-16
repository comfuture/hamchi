const el = (id) => document.getElementById(id);
const id = location.hash.slice(1);
if (/^[a-f0-9-]{36}$/.test(id)) {
  el("done").hidden = false;
  el("open").href = "hamchi://task/" + id;
  el("lead").textContent = "도착한 작업 기록을 확인해 보세요.";
}
const ios =
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
async function start() {
  if (
    ios &&
    !navigator.standalone &&
    !matchMedia("(display-mode: standalone)").matches
  ) {
    el("install").hidden = false;
    return;
  }
  if (
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window)
  )
    throw Error("지원되는 브라우저에서 열어 주세요.");
  await navigator.serviceWorker.register("./sw.js");
  const reg = await navigator.serviceWorker.ready;
  const { publicKey } = await (await fetch("./key")).json();
  const current = await reg.pushManager.getSubscription();
  function paired() {
    el("pair").hidden = true;
    el("reset").hidden = false;
    el("status").textContent =
      "알림을 신청했어요. 햄치 앱에서 테스트 알림을 보내 보세요.";
  }
  el("reset").onclick = () => {
    el("pair").hidden = false;
    el("reset").hidden = true;
    el("status").textContent = "";
  };
  if (current && localStorage.getItem("linked") === "yes") paired();
  else el("pair").hidden = false;
  el("subscribe").onclick = async () => {
    const code = el("code").value.trim();
    if (!/^[A-Za-z0-9_-]{24}$/.test(code)) {
      el("status").textContent = "앱에서 복사한 코드를 확인해 주세요.";
      return;
    }
    el("subscribe").disabled = true;
    try {
      if ((await Notification.requestPermission()) !== "granted")
        throw Error("브라우저 설정에서 알림을 허용해 주세요.");
      const subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: publicKey,
      });
      const response = await fetch("./pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, subscription }),
      });
      if (!response.ok)
        throw Error("햄치 앱에서 새 코드를 발급받아 다시 시도해 주세요.");
      el("code").value = "";
      localStorage.setItem("linked", "yes");
      paired();
    } catch (e) {
      el("status").textContent = e.message;
    } finally {
      el("subscribe").disabled = false;
    }
  };
}
start().catch(
  () =>
    (el("status").textContent =
      "알림을 준비하지 못했어요. 지원되는 브라우저에서 다시 열어 주세요."),
);
