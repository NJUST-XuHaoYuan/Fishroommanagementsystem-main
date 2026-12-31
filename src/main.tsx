
  import { createRoot } from "react-dom/client";
  import App from "./app/App.tsx";
  import { aiViewFromHash, secureAiEntry } from "./app/utils/aiNavigation";
  import "./styles/index.css";

  const linked = aiViewFromHash(window.location.hash);
  const secure = linked && secureAiEntry(window.location.origin, linked);
  if (secure) window.location.replace(secure);
  else createRoot(document.getElementById("root")!).render(<App />);
  