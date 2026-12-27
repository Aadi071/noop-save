import { defineConfig } from "@playwright/test";

export default defineConfig({ testMatch: "*.spec.ts", outputDir: "../../node_modules/.cache/playwright", use: { baseURL: process.env.APP_URL!, timezoneId: "Asia/Kolkata" } });
