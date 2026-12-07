// Builds the Claude Code plugin's single-file CLI (ADR-0008): plugin/dist/reposense.mjs.
// Claude Code copies plugins without a build step, so the bundle is committed; CI rebuilds it and
// fails if the committed copy differs. Node built-ins stay external; commander, execa and zod are inlined.
import { defineConfig } from 'vite';

export default defineConfig({
  // Lets `install claude` refuse to add a second hook from inside the plugin (install.ts).
  define: { 'process.env.REPOSENSE_PLUGIN_BUNDLE': JSON.stringify('1') },
  build: {
    ssr: 'src/cli/index.ts',
    outDir: 'plugin/dist',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    sourcemap: false,
    rollupOptions: {
      output: { format: 'es', entryFileNames: 'reposense.mjs', codeSplitting: false },
    },
  },
  ssr: { noExternal: true, target: 'node' },
});
