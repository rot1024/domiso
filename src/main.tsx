import { createRoot } from "react-dom/client";
import { App } from "./App";

// Without StrictMode: in development it would start every screen twice, and with it the microphone and the sound.
createRoot(document.getElementById("root")!).render(<App />);
