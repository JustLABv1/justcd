import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Vendored PanelUI registry source (components/panelui); re-added with the
    // shadcn CLI, so it is not edited or linted here.
    "components/panelui/**",
    // Bklit chart registry sources.
    "components/charts/**",
  ]),
  {
    files: ["components/reui/**/*.{ts,tsx}"],
    rules: {
      // ReUI's data grid intentionally uses mutable refs and TanStack APIs that
      // React Compiler cannot safely memoize. Keep its own hook behavior intact.
      "react-hooks/incompatible-library": "off",
      "react-hooks/refs": "off",
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/use-memo": "off",
      "@typescript-eslint/no-unused-vars": "off",
    },
  },
]);

export default eslintConfig;
