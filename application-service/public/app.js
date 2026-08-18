const form = document.getElementById("apply-form");
const resultEl = document.getElementById("result");
const waitingEl = document.getElementById("waiting");
const elapsedEl = document.getElementById("elapsed");

// form.addEventListener("submit", async (e) => {
//   e.preventDefault();
//   resultEl.style.display = "none";
//   resultEl.className = "";
//   waitingEl.style.display = "block";

//   const start = Date.now();
//   const tick = setInterval(() => {
//     elapsedEl.textContent = Math.floor((Date.now() - start) / 1000);
//   }, 1000);

//   const body = Object.fromEntries(new FormData(form).entries());

//   try {
//     const res = await fetch("/apply", {
//       method: "POST",
//       headers: { "Content-Type": "application/json" },
//       body: JSON.stringify(body),
//     });
//     const data = await res.json();

//     clearInterval(tick);
//     waitingEl.style.display = "none";
//     resultEl.style.display = "block";

//     if (!res.ok) {
//       resultEl.className = "error";
//       resultEl.textContent = JSON.stringify(data, null, 2);
//     } else {
//       resultEl.className =
//         data.decision === "approved" ? "approved" : "denied";
//       resultEl.textContent = JSON.stringify(data, null, 2);
//     }
//   } catch (err) {
//     clearInterval(tick);
//     waitingEl.style.display = "none";
//     resultEl.style.display = "block";
//     resultEl.className = "error";
//     resultEl.textContent = "Request failed: " + err.message;
//   }
// });

const CLIENT_TIMEOUT_MS = 6000;

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  resultEl.style.display = "none";
  resultEl.className = "";
  waitingEl.style.display = "block";

  const start = Date.now();
  const tick = setInterval(() => {
    elapsedEl.textContent = Math.floor((Date.now() - start) / 1000);
  }, 1000);

  const body = Object.fromEntries(new FormData(form).entries());

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS);

  try {
    const res = await fetch("/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    const data = await res.json();

    clearInterval(tick);
    waitingEl.style.display = "none";
    resultEl.style.display = "block";

    if (!res.ok) {
      resultEl.className = "error";
      resultEl.textContent = JSON.stringify(data, null, 2);
    } else {
      resultEl.className =
        data.decision === "approved" ? "approved" : "denied";
      resultEl.textContent = JSON.stringify(data, null, 2);
    }
  } catch (err) {
    clearTimeout(timeoutId);
    clearInterval(tick);
    waitingEl.style.display = "none";
    resultEl.style.display = "block";
    resultEl.className = "error";
    resultEl.textContent =
      err.name === "AbortError"
        ? "This is taking longer than expected. Please try again in a few minutes."
        : "Request failed: " + err.message;
  }
});
