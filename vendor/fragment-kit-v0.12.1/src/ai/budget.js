import { bytes } from '../core/bytes.js';
import { number } from '../core/validate.js';
export { createBudget } from '../core/budget.js';

export function estimateCost({ messages, maxTokens, prices, confirmedCost }) {
  number(maxTokens, 'maxTokens', { min: 1, max: 1000000, integer: true });
  if (!prices) {
    if (confirmedCost === undefined) throw new Error('Price is unknown. Confirm a maximum cost before sending.');
    return number(confirmedCost, 'confirmed cost', { min: 0.000001 });
  }
  number(prices.input, 'input price');
  number(prices.output, 'output price');
  // A UTF-8 byte per token plus generous message framing is deliberately conservative.
  return ((bytes(JSON.stringify(messages)).length + 1024) * prices.input + maxTokens * prices.output) / 1e6;
}
