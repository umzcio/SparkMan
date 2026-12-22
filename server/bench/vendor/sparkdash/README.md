# Vendored from sparkDash

`qualitySuite.js`, `qualityBench.js`, `contextFit.js`, `divergenceShared.js`, `divergenceItems.js` and `data/` are
copied from [sparkDash](https://github.com/MiaAI-Lab/sparkDash) (Apache-2.0, see `LICENSE`), commit in `SOURCE`
(suite v2, scoring v5). The GSM8K, GSM8K-Platinum, MMLU, MMLU-Pro and MATH-500 item samples in `data/` are MIT-licensed
upstream. SparkMan's quality bench (`server/bench/`) generates and scores items with them, so runs stay comparable
item by item with sparkDash's.

Differences from upstream, all so the files stand alone here:

- Import paths: upstream's `src/shared/qualityBench.js`, `contextFit.js` and `qualityDivergence.js` sit beside the suite;
  the last is `divergenceShared.js` (upstream has two files named `qualityDivergence.js`).
- `divergenceItems.js` is upstream `server/collectors/qualityDivergence.js` up to and including `timeoutMsForDivergenceItem`,
  `checkJson` and `checkToolCall`. `runDivergenceItem` and its `undici` / `LlmStreaming.js` imports are left out; no
  Divergence run exists in SparkMan yet, and the suite only needs the item list.
- Not vendored yet: the fidelity (log-probability) and divergence runners, the engine record and the noise floor.

Suite v2 changes the seed (`sparkdash-quality-v2`), so synthetic items differ from suite v1 and runs of the two
versions do not pair item by item. Runs scored by different versions do not pair either: v5 accepts a unit on both numbers of
a two-number reasoning answer and strips `\(...\)` and `\[...\]` around an answer, so a reply can pass now that failed under v4.
SparkMan keeps both versions with each run and only offers runs that match for comparison.
