import { configDefaults, defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config";

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      // macOS writes "._*" metadata files on external drives; never treat them as tests
      exclude: [...configDefaults.exclude, "**/._*"],
    },
  })
);
