// The previous service worker may have cached an HTML fallback as the
// hashed entry module. Recover even when React itself has not started.
(() => {
  const box = document.getElementById("startup");
  if (!box) return;
  const button = box.querySelector("button");
  function showFailure() {
    if (!box.isConnected) return;
    box.querySelector("p").textContent = "Загрузка затянулась. Проверь соединение и попробуй ещё раз.";
    button.hidden = false;
  }
  function retry() {
    if (!box.isConnected) return;
    const entry = document.querySelector('script[type="module"][src]');
    if (!entry) return location.reload();
    const url = new URL(entry.src);
    if (url.origin !== location.origin || !url.pathname.includes("/assets/")) return location.reload();
    button.hidden = true;
    box.querySelector("p").textContent = "Повторно загружаю тренажёр…";
    url.searchParams.set("entry-retry", String(Date.now()));
    const script = document.createElement("script");
    script.type = "module";
    script.src = url.href;
    script.onerror = showFailure;
    document.head.append(script);
    setTimeout(showFailure, 12000);
  }
  button.onclick = retry;
  window.addEventListener("error", e => {
    if (e.target === document.querySelector('script[type="module"][src]')) retry();
  }, true);
  setTimeout(showFailure, 12000);
})();
