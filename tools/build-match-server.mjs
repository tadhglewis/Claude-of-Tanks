// Puts the rules of an online battle in one file for a match server: dist/match-server.js.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));

/** All battlefields together are 14 MB. Kept as text, they take 40 MB less memory than as objects, and a battle only needs one. */
const mapsOnDemand = {
  name: 'maps-on-demand',
  enforce: 'pre',
  load(id) {
    if (!id.endsWith('world-collision-manifests.json')) return null;
    const { maps, ...rest } = JSON.parse(readFileSync(id, 'utf8'));
    const texts = Object.fromEntries(Object.entries(maps).map(([name, map]) => [name, JSON.stringify(map)]));
    return {
      moduleType: 'js',
      code: `const texts = ${JSON.stringify(texts)};
        const maps = {};
        for (const id in texts) Object.defineProperty(maps, id, { enumerable: true, get: () => JSON.parse(texts[id]) });
        export default { ...${JSON.stringify(rest)}, maps };`,
    };
  },
};

/** One other character makes the engine keep the whole file with two bytes for each character. */
const asciiOnly = {
  name: 'ascii-only',
  generateBundle(_options, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type !== 'chunk') continue;
      file.code = file.code.replace(/[^\x00-\x7f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
    }
  },
};

await build({
  configFile: false, publicDir: false, logLevel: 'warn', plugins: [mapsOnDemand, asciiOnly],
  build: {
    emptyOutDir: false, target: 'es2022', minify: true, outDir: at('dist'), chunkSizeWarningLimit: 20_000,
    lib: { entry: at('src/net/matchServer.js'), formats: ['es'], fileName: () => 'match-server.js' },
  },
});
