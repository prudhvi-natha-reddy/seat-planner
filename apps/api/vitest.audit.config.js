import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.js";

// The normal suite, recording every query (pnpm --filter @ticketing/api query-audit).
export default mergeConfig(
  base,
  defineConfig({ test: { setupFiles: ["test/queryAudit.setup.js"] } }),
);
