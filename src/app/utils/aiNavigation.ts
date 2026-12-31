import type { ViewKey } from "../components/Layout";

const trial = "#ai/service-trial";
const analysis = "#ai/fish-analysis";

export function aiViewFromHash(hash: string): ViewKey | null {
  if (hash === trial) return "serviceTrial";
  if (hash === analysis) return "fishAnalysis";
  return null;
}

export function aiHash(view: ViewKey) {
  return view === "serviceTrial" ? trial : view === "fishAnalysis" ? analysis : "";
}

// Only the installed legacy production entry moves to the encrypted site.
// Never mirror a token, query, dynamic return URL, client identifier or hash.
export function secureAiEntry(origin: string, view: ViewKey): string | null {
  const hash = aiHash(view);
  if (!hash || origin !== "http://129.211.211.201:8787") return null;
  return "https://marineforest.com.cn/" + hash;
}
