/** The find bars' ".*" search, off the window's thread (findRegex.ts ends this worker when a pattern takes too long). */
import { findPattern } from "./findPattern";
import type { RegexJob } from "./findRegex";

self.onmessage = (e: MessageEvent<RegexJob>) => {
  const { query, options, texts } = e.data;
  const pattern = findPattern(query, options);
  self.postMessage(texts.map((text) => pattern.ranges(text)));
};
