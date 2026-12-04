const MAX_BYTES = 2_000_000;

export function getSyncUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Укажи полный HTTPS-адрес источника.");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "Нужен HTTPS-адрес без логина, пароля, параметров или фрагмента.",
    );
  }
  return url.href;
}

export async function fetchCsv(address, token, signal) {
  const url = getSyncUrl(address);
  const headers = { Accept: "text/csv" };
  if (token) {
    if (!/^[\x21-\x7e]{1,2048}$/.test(token))
      throw new Error("Неверный формат токена.");
    headers.Authorization = "Bearer " + token;
  }

  const response = await fetch(url, {
    headers,
    signal,
    mode: "cors",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
  });
  return readCsvResponse(response, signal);
}

export async function readCsvResponse(response, signal) {
  if (response.status === 401 || response.status === 403)
    throw new Error("Источник отклонил запрос. Проверь доступ и токен.");
  if (!response.ok)
    throw new Error("Источник вернул ошибку HTTP " + response.status + ".");
  if (!/^text\/csv(?:\s*;|$)/i.test(response.headers.get("content-type") || ""))
    throw new Error("Источник должен вернуть CSV с типом text/csv.");
  const length = Number(response.headers.get("content-length"));
  if (length > MAX_BYTES) throw new Error("Файл больше 2 МБ.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  let csv = "";
  try {
    for (
      let chunk = await reader.read();
      !chunk.done;
      chunk = await reader.read()
    ) {
      total += chunk.value.byteLength;
      if (total > MAX_BYTES) throw new Error("Файл больше 2 МБ.");
      csv += decoder.decode(chunk.value, { stream: true });
    }
    return csv + decoder.decode();
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof TypeError && !signal.aborted)
      throw new Error("Не удалось прочитать CSV в кодировке UTF-8.");
    throw error;
  } finally {
    reader.releaseLock();
  }
}
