import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    // The system web view renders Studio, and macOS 13.0 ships Safari 16.0. Vite's own default
    // target is newer than that, so the supported browsers are named here.
    target: ["es2020", "edge88", "firefox78", "chrome87", "safari14"],
  },
  test: {
    environment: "jsdom",
    globals: true,
  },
});
