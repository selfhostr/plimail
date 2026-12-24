export { boundHeaderBlock } from './bound.ts';
export {
  c1ToWindows1252,
  decodeUndeclared,
  isWindows1252Label,
  needsFallback,
  trimPartialUtf8,
} from './charset.ts';
export type { Addr } from './headers.ts';
export { parseAddresses } from './headers.ts';
export type { CalendarPart, ParsedAttachment, ParsedHeaders, ParsedMessage } from './parse.ts';
export { parseHeadersOnly, parseMessage } from './parse.ts';
export { type Leaf, walkLeaves } from './parts.ts';
