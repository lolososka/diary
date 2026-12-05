import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

export const REMEMBER_TTL = 14 * 24 * 60 * 60;
const parts = ["__Host-diary-browser", "__Host-diary-browser-2", "__Host-diary-browser-3"];
const partSize = 2800;
const sealedPattern = /^[A-Za-z0-9_-]+$/;
export const validMmisToken = (value) => typeof value === "string" && /^[\x21-\x7e]{1,8192}$/.test(value);
export const validFingerprint = (value) => typeof value === "string" && /^[\x21-\x7e]{1,1024}$/.test(value);

export function readCookie(request, name) {
  const field = (request.headers.cookie || "").split(/;\s*/)
    .find((entry) => entry.startsWith(name + "="));
  return field?.slice(name.length + 1) || "";
}

export function accessExpiresAt(token) {
  try {
    const data = token.split(".")[1];
    if (!data) return 0;
    const exp = JSON.parse(Buffer.from(data, "base64url").toString("utf8"))?.exp;
    return Number.isSafeInteger(exp) && exp > 0 ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}

export function browserSessionCodec({ scopeSecret, publicOrigin, providers }) {
  const key = scopeSecret && createHmac("sha256", scopeSecret)
    .update("diary:remembered-mmis-session:v1").digest();
  const aad = (id) => Buffer.from(publicOrigin + "\0" + id);
  const scopeFor = (provider, id) => createHmac("sha256", scopeSecret)
    .update(provider.id + ":" + String(id)).digest("hex");

  function seal(id, session) {
    const input = {
      p: session.provider.id, s: session.subjectId, a: session.token,
      r: session.refreshToken || "", f: session.fingerprint || "", e: session.expiresAt,
      ...(session.adminProof ? { op: session.adminProof } : {}),
    };
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(aad(id));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(input)), cipher.final()]);
    const sealed = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
    if (sealed.length > parts.length * partSize) return null;
    return parts.map((name, i) => [name, sealed.slice(i * partSize, (i + 1) * partSize)]);
  }

  function open(id, request) {
    if (!key || !id) return null;
    const values = parts.map((name) => readCookie(request, name));
    if (!values[0] || values.some((value) => value.length > partSize || (value && !sealedPattern.test(value))))
      return null;
    try {
      const sealed = Buffer.from(values.join(""), "base64url");
      const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
      decipher.setAAD(aad(id));
      decipher.setAuthTag(sealed.subarray(12, 28));
      const input = JSON.parse(Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString("utf8"));
      const provider = providers.get(input.p);
      if (provider?.mode !== "password" || !Number.isSafeInteger(input.s) || input.s >= 0 ||
          !validMmisToken(input.a) || (input.r && !validMmisToken(input.r)) ||
          (input.f && !validFingerprint(input.f)) || !Number.isSafeInteger(input.e) || input.e <= Date.now())
        return null;
      return {
        provider, subjectId: input.s, scope: scopeFor(provider, input.s), token: input.a,
        refreshToken: input.r, fingerprint: input.f, expiresAt: input.e, apk: false, remembered: true,
        accessExpiresAt: accessExpiresAt(input.a),
        adminProof: typeof input.op === "string" && /^[a-f0-9]{64}$/.test(input.op) ? input.op : undefined,
      };
    } catch {
      return null;
    }
  }

  return { seal, open, scopeFor, parts };
}
