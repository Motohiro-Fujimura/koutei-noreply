import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server.ts'],
  format: ['esm'],
  target: 'node24',
  platform: 'node',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // @app/shared は TypeScript のソースのまま公開されているため、バンドルに含める。
  noExternal: ['@app/shared'],
});
