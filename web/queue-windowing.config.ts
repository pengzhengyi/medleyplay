import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: ".cache/queue-windowing",
    rolldownOptions: { input: "queue-windowing.html" },
  },
});
