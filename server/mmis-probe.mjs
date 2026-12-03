import { request as requestHttp } from "node:http";
import { request as requestHttps } from "node:https";

const targets = [
  "http://82.194.246.66/Account/Login.aspx",
  "https://82.194.246.66/Account/Login.aspx",
];

export async function reportMmisReachability(addresses = targets) {
  await Promise.all(
    addresses.map(async (address) => {
      const url = new URL(address);
      const request = url.protocol === "https:" ? requestHttps : requestHttp;
      const started = performance.now();
      const outcome = await new Promise((resolve) => {
        const probe = request(
          url,
          {
            method: "HEAD",
            signal: AbortSignal.timeout(10_000),
            rejectUnauthorized: true,
          },
          (response) => {
            resolve(`HTTP ${response.statusCode}`);
            response.resume();
          },
        );
        probe.once("error", (error) =>
          resolve(error.code === "ABORT_ERR" ? "TIMEOUT" : error.code || "ERROR"),
        );
        probe.end();
      });
      const duration = Math.round(performance.now() - started);
      console.log(
        `[mmis-startup] HEAD ${url.origin}${url.pathname}: ${outcome} (${duration} ms)`,
      );
    }),
  );
}
