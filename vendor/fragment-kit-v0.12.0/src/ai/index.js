// Deliberately separate from the non-AI kit entry point.
export { createAi } from './client.js';
export { createBudget, estimateCost } from './budget.js';
export { modelEntry } from './models.js';
export { changePrompt, PROMPT_VERSION } from './prompts.js';
export { createChangeRequests } from './change/propose.js';
export { applyOutput, validateDocument } from './change/apply.js';
export { diff } from './change/diff.js';
export { chooseSample } from './chooser.js';
export { pasteHandoff } from './connections/paste.js';
export { handleAiCallback, prepareOpenRouterSignIn } from './connections/oauth.js';
export { parseSuite, validateReferences } from './eval/suite.js';
export { runEval } from './eval/runner.js';
export { metrics, wilson, probabilityMetrics } from './eval/metrics.js';
export { createReport, parseReport } from './eval/report.js';
export { createAskPanel } from './ui/ask-panel.js';
export { createAiSettings } from './ui/settings.js';
export { parseManifest, loadManifest, modelSuggestion } from './browser/manifest.js';
export { createWeightStore } from './browser/weights.js';
export { createCompareModels } from './ui/compare.js';
export { createSampleChooser } from './ui/chooser.js';
export { calibrateJudge, judgeChange } from './eval/judge.js';
export { AiError } from './errors.js';
export { loadSuite, loadReport } from './eval/load.js';
export { compareChanges } from './change/compare.js';
export {
  FEEDBACK_ANALYZE_PROMPT_VERSION,
  FEEDBACK_OPTIMIZE_PROMPT_VERSION,
  prepareFeedbackAnalysis,
  parseFeedbackAnalysis,
  prepareFeedbackOptimization,
  parseFeedbackOptimization,
  applyFeedbackOptimization,
  createFeedbackAssistant,
} from './feedback.js';
