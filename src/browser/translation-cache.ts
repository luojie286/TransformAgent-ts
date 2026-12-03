(() => {
  if (globalThis.transformAgentTranslationCache) return;

  // This cache lives in the document's isolated extension world. Bound both
  // the number of entries and the UTF-16 units retained by keys and values.
  const MAX_ENTRIES = 96;
  const MAX_UNITS = 128_000;
  const entries = new Map<string, string>();
  let units = 0;

  globalThis.transformAgentTranslationCache = {
    key(target, source, sourceLanguage) {
      // Explicit selections omit metadata. An untagged page paragraph carries
      // an empty tag and can pass through local language detection.
      return JSON.stringify([target, sourceLanguage ?? null, source]);
    },
    get(key) {
      const text = entries.get(key);
      if (text === undefined) return undefined;
      entries.delete(key);
      entries.set(key, text);
      return text;
    },
    set(key, text) {
      const size = key.length + text.length;
      if (!text || size > MAX_UNITS) return;
      const previous = entries.get(key);
      if (previous !== undefined) {
        units -= key.length + previous.length;
        entries.delete(key);
      }
      entries.set(key, text);
      units += size;
      while (entries.size > MAX_ENTRIES || units > MAX_UNITS) {
        const oldest = entries.entries().next();
        if (oldest.done) break;
        const [oldKey, oldText] = oldest.value;
        entries.delete(oldKey);
        units -= oldKey.length + oldText.length;
      }
    },
  };

  addEventListener("pagehide", (event) => {
    if (!event.isTrusted || event.persisted) return;
    entries.clear();
    units = 0;
  });
})();
