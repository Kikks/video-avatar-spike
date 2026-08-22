import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // The lipsync / aliveness drivers and the three.js rig are deliberately mutable
      // objects shared with the render loop; mutating them from event handlers is the
      // design, not an accident. The React Compiler rule cannot know that.
      "react-hooks/immutability": "off",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Standalone Node CLI scripts for the asset pipeline — CommonJS on purpose,
    // run directly with node, never bundled into the app.
    "tools/**",
  ]),
]);

export default eslintConfig;
