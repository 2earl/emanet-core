import { expect, it } from 'vitest';

/**
 * People using Emanet read "Emanet", never "2earl" (the owner, 2026-12-22). The exceptions are the
 * legal texts, which name the company, and identifiers: addresses, `urn:2earl:…`, key prefixes.
 */
const LEGAL = /\/(contract|agent-agreement|inventory)\.ts$/;
const NAME = /(?<![\w./@:_-])2earl(?![\w@_/-]|\.[a-z])/i;

const sources = (
  import.meta as unknown as {
    glob: (pattern: string, options: object) => Record<string, string>;
  }
).glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true });

it('doesn’t name 2earl in the texts people read', () => {
  expect(Object.keys(sources).length).toBeGreaterThan(3);
  const found = Object.entries(sources)
    .filter(([file]) => !LEGAL.test(file))
    .flatMap(([file, text]) =>
      text
        .split('\n')
        .map((line, i) => ({ line, at: `${file}:${String(i + 1)}` }))
        // Comments, and the translator's list of names that need no translation.
        .filter(({ line }) => !/^\s*(\/\/|\*|\/\*)/.test(line) && !line.includes('|Prompt share|'))
        .filter(({ line }) => NAME.test(line))
        .map(({ at }) => at),
    );
  expect(found).toEqual([]);
});
