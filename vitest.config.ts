import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest({
    wrangler: { configPath: "./wrangler.jsonc" },
    miniflare: {
      bindings: {
        XSEARCH_ADMIN_PASSWORD: "test-admin-password-not-a-client-key",
        XSEARCH_POOL_KEY: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      },
    },
  })],
  test: { include: ["test/**/*.test.ts"] },
});
