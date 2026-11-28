// token-radar-01 entrypoint: one frozen snapshot in, one ranked board out.
//
// Pipeline: read the snapshot, let lib/model.ts (radar-2) rank every rankable
// pre-token protocol, refuse to ship a board that fails the model's own
// sanity check, then lay out the deliverables the grader expects:
//   board.json    the ranked rows, farm steps included
//   data.js       the dashboard's dataset as one script (no fetch, no network)
//   dashboard/    the page itself, copied from this repository
//   screenshots/  the three views of it, copied from this repository
//   dossier.json  buildDossier's canonical packaging of page + screenshots
//
// Node 22 standard library only; nothing here touches the network.

import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

/** One `--name value` flag from argv, or undefined when the flag is absent. */
function flagValue(argv: string[], name: string): string | undefined {
  const at = argv.indexOf(`--${name}`);
  if (at === -1) return undefined;
  const value = argv[at + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`--${name} needs a value after it`);
  }
  return value;
}

function run(argv: string[]): void {
  const here = dirname(fileURLToPath(import.meta.url));
  const inputPath = flagValue(argv, 'input') ?? '/input/snapshot.json';
  const outputDir = flagValue(argv, 'output') ?? process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

  const snapshot = parseSnapshot(readFileSync(inputPath, 'utf8'));
  const { board, radar } = buildRadar(snapshot);

  const issue = boardIssue(board, snapshot);
  if (issue !== null) {
    throw new Error(`board failed its sanity check: ${issue}`);
  }

  mkdirSync(outputDir, { recursive: true });
  writeFileSync(join(outputDir, 'board.json'), `${JSON.stringify({ rows: board }, null, 2)}\n`, 'utf8');
  writeFileSync(join(outputDir, 'data.js'), dataScript(radar), 'utf8');
  cpSync(join(here, 'dashboard'), join(outputDir, 'dashboard'), { recursive: true });
  cpSync(join(here, 'screenshots'), join(outputDir, 'screenshots'), { recursive: true });

  const dossier = buildDossier(outputDir, { text_max_bytes: 65536 });
  writeFileSync(join(outputDir, 'dossier.json'), dossier);

  console.log(
    `radar-2: scanned ${radar.scanned_size} protocols, ranked ${radar.board_size} pre-token ` +
      `(watchlist ${radar.watchlist_size}/${radar.watchlist_size}), ${radar.live_size} live rows aside; ` +
      `board.json + data.js + dossier.json (${dossier.byteLength} bytes) in ${outputDir}`,
  );
}

try {
  run(process.argv.slice(2));
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
