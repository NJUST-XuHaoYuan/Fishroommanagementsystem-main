import { createHash, randomBytes } from "node:crypto";

// Per-login manifests hold ONLY fingerprints of authorized response data.
// Missing/expired/evicted tokens always get a complete, newly filtered slice.
const chunk = 128;
const digest = value => createHash("sha256").update(value).digest("base64url");
const maxBlocks = 1024;

export function createSliceManifests({ limit = 160, ttl = 10 * 60_000, now = Date.now } = {}) {
  const manifests = new Map();
  return function negotiate(header, viewer, keys, lite) {
    if (typeof header !== "string" || !/^blocks-v1(?:\.[a-zA-Z0-9_-]{32})?$/.test(header)) return null;
    const scope = digest(JSON.stringify([viewer, keys, lite]));
    const base = header.slice("blocks-v1.".length);
    const candidate = manifests.get(base);
    const prior = candidate && candidate.scope === scope && candidate.expires > now() ? candidate : null;

    const manifest = {
      unchanged(version) {
        if (!prior || !version || prior.version !== version) return null;
        return { version, data: {}, blocks: { base, token: base, same: Object.keys(prior.hashes), arrays: {} } };
      },
      encode(data, version, replacer, wireArrays) {
        if (!version) return { data, version };
        const full = {}, hashes = {}, arrays = {}, same = [];
        let total = 0;
        for (const [key, value] of Object.entries(data)) {
          if (value === undefined) continue;
          const old = prior?.hashes[key];
          if (Array.isArray(value) && value.length > chunk) {
            if ((total += Math.ceil(value.length / chunk)) > maxBlocks) return { data, version };
            const ids = [], parts = [], fragments = [];
            for (let i = 0; i < value.length; i += chunk) {
              const rows = value.slice(i, i + chunk);
              const json = JSON.stringify(rows, replacer);
              const hash = digest(json);
              if (!Array.isArray(old) || old[ids.length] !== hash) {
                parts.push([i, rows]);
                if (wireArrays) fragments.push(json.slice(1, -1));
              }
              ids.push(hash);
            }
            hashes[key] = ids;
            if (!Array.isArray(old) || parts.length === ids.length) {
              full[key] = value;
              wireArrays?.set(key, "[" + fragments.join(",") + "]");
            }
            else if (!parts.length && ids.length === old.length) same.push(key);
            else arrays[key] = { length: value.length, parts };
          } else {
            hashes[key] = digest(JSON.stringify(value, replacer));
            if (old === hashes[key]) same.push(key);
            else full[key] = value;
          }
        }
        const token = randomBytes(24).toString("base64url");
        manifests.set(token, { scope, hashes, version, expires: now() + ttl });
        while (manifests.size > limit) manifests.delete(manifests.keys().next().value);
        return { data: full, version, blocks: { base: prior ? base : "", token, same, arrays } };
      },
      // First load usually carries multi-MB arrays. Reuse the authorized JSON
      // already produced for hashing. Never retain serialized records between
      // requests or interpolate strings supplied by the caller as raw JSON.
      serialize(data, version, replacer) {
        const arrays = new Map();
        const reply = manifest.encode(data, version, replacer, arrays);
        if (!reply.blocks || !arrays.size) return JSON.stringify(reply, replacer);
        const fields = Object.entries(reply.data).map(([key, value]) =>
          JSON.stringify(key) + ":" + (arrays.get(key) ?? JSON.stringify(value, replacer)));
        return '{"data":{' + fields.join(",") + '},"version":' + JSON.stringify(version) +
          ',"blocks":' + JSON.stringify(reply.blocks, replacer) + '}';
      },
    };
    return manifest;
  };
}
