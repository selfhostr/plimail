// What a model can do beyond text, by its name. The providers do not say it in one common way, so this is a short
// list of the families known to see images; anything else is taken not to, and everything works without: an image is
// then refused with a clear reason (specs/api/ai.md#models).
import type { Target } from './providers.ts';

const SEES =
  /^(?:mistral-5-flash|mistral-medium|mistral-small-(?:latest|2503|2506|2603)|mistral-large-(?:latest|2512|4)|pixtral|claude-|gpt-(?:4o|4\.1|4-turbo|[5-9])|gemini-|llava|bakllava|minicpm-v|gemma-?3|llama3\.2-vision|llama-?4|qwen2\.5-?vl|qwen3-?vl)/;

/** `mistralai/mistral-5-flash:free` is `mistral-5-flash`. */
const family = (model: string) => (model.toLowerCase().split('/').at(-1) ?? '').trim();

export const seesImages = (model: string): boolean => SEES.test(family(model));

/**
 * OpenRouter takes one setting for the thinking of every model, and ignores it for those that do not think. Low:
 * these are short questions about mail, and the thinking is paid for and waited for like the answer. Mistral's own API
 * names it differently from one model to the next: left at the model's default there.
 */
export function reasoningOf(t: Target): Record<string, unknown> {
  let host = '';
  try {
    host = new URL(t.baseUrl).hostname;
  } catch {}
  return host === 'openrouter.ai' ? { reasoning: { effort: 'low' } } : {};
}
