import { applyFeedbackOptimization, createFeedbackSession } from '../feedback/ai-handoff.js';
import { DEFAULT_MAX_TOKENS } from './limits.js';

export {
  FEEDBACK_ANALYZE_PROMPT_VERSION,
  FEEDBACK_OPTIMIZE_PROMPT_VERSION,
  prepareFeedbackAnalysis,
  parseFeedbackAnalysis,
  prepareFeedbackOptimization,
  parseFeedbackOptimization,
  applyFeedbackOptimization,
} from '../feedback/ai-handoff.js';

/**
 * Opt-in AI assistant for bug reports and feature requests.
 * Respects Fragment Kit AI boundaries: explicit consent, cost reservation,
 * bounded text-only output, paste handoff, and explicit user apply.
 */
export function createFeedbackAssistant({ ai, config, type } = {}) {
  if (!ai) return null;
  const session = createFeedbackSession({ config, type });
  let activeController = null;

  /** Sends a prepared prompt. A reply that arrives after a newer prompt or a cancel is dropped. */
  async function ask(prepared, { signal, ...request }, review) {
    const current = session.current(), controller = new AbortController();
    activeController = controller;
    try {
      const result = await ai.generate({ ...request, messages: prepared.messages, signal: AbortSignal.any([controller.signal, ...(signal ? [signal] : [])]) });
      if (current !== session.current()) throw new DOMException('Cancelled.', 'AbortError');
      return Object.freeze({ ...review(prepared, result.json ?? result.text), session: prepared, usage: result.usage, cost: result.cost, model: result.model });
    } finally {
      if (activeController === controller) activeController = null;
    }
  }

  return Object.freeze({
    mode: 'live',
    ai,
    prepareAnalysis: session.prepareAnalysis,
    reviewAnalysis: session.reviewAnalysis,
    async analyze({ report, model, maxTokens = 1024, confirmedCost, signal, onText } = {}) {
      return ask(await session.prepareAnalysis(report), { model, maxTokens, confirmedCost, signal, onText }, session.reviewAnalysis);
    },
    prepareOptimization: session.prepareOptimization,
    reviewOptimization: session.reviewOptimization,
    async optimize({ report, answers = [], model, maxTokens = DEFAULT_MAX_TOKENS, confirmedCost, signal, onText } = {}) {
      return ask(await session.prepareOptimization(report, answers), { model, maxTokens, confirmedCost, signal, onText }, session.reviewOptimization);
    },
    applyOptimization: applyFeedbackOptimization,
    cancel() {
      session.cancel();
      activeController?.abort(new DOMException('Cancelled.', 'AbortError'));
      activeController = null;
    },
  });
}
