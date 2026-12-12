// Builds corpus/json/*.jsonl, the return-path payload samples (SPEC §10 step 2, A8), from the
// programs in corpus/programs/. Run after `pnpm corpus:gen`, before `pnpm dict:build`.

import { CORPUS_DIR, readCorpus, writeJsonCorpus } from "./corpus/files";
import { buildJsonCorpus } from "./corpus/json";

const { programs } = readCorpus(CORPUS_DIR);
const samples = buildJsonCorpus(programs);
writeJsonCorpus(CORPUS_DIR, samples);
console.log(`Wrote ${samples.action.length} ACTION, ${samples.rpc_call.length} RPC_CALL and ${samples.rpc_result.length} RPC_RESULT samples`);
