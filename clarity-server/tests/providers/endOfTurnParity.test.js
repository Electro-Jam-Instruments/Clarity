/**
 * THE END OF A TURN IS THE SAME FOR EVERY ACP AGENT (Brett, 2026-11-07: "will
 * the end session work well and the same across all types going forward?").
 * Codex, Grok and Copilot all end a turn in AcpProviderBase._runPrompt:
 * the summary is the turn's last assistant text, the message is built by
 * buildSessionResultMessage, and the frontend speaks it with one rule. A
 * provider that overrode or re-did any of that would end turns its own way -
 * this fails the day one does.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import AcpProviderBase from '../../src/providers/AcpProviderBase.js';
import CodexProvider from '../../src/providers/codex/CodexProvider.js';
import GrokProvider from '../../src/providers/grok/GrokProvider.js';
import CopilotProvider from '../../src/providers/copilot/CopilotProvider.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PROVIDERS = [
  ['codex', CodexProvider, 'codex/CodexProvider.js'],
  ['grok', GrokProvider, 'grok/GrokProvider.js'],
  ['copilot', CopilotProvider, 'copilot/CopilotProvider.js']
];

describe.each(PROVIDERS)('%s ends a turn the shared way', (name, Provider, file) => {
  it('is an AcpProviderBase and does not override how a turn ends', () => {
    expect(Object.getPrototypeOf(Provider.prototype)).toBe(AcpProviderBase.prototype);
    for (const method of ['_runPrompt', 'sendMessage']) {
      expect(Object.prototype.hasOwnProperty.call(Provider.prototype, method)).toBe(false);
    }
  });

  it('builds no session_result of its own', () => {
    const source = fs.readFileSync(path.join(here, '..', '..', 'src', 'providers', file), 'utf8');
    expect(source).not.toMatch(/buildSessionResultMessage|lastAssistantText|type:\s*'session_result'/);
  });
});

it('the base builds the summary from the turn\'s last assistant text, with a plain fallback', () => {
  const source = fs.readFileSync(path.join(here, '..', '..', 'src', 'providers', 'AcpProviderBase.js'), 'utf8');
  expect(source).toMatch(/session\.lastAssistantText/);
  expect(source).toMatch(/'Completed'/);
  expect(source).toMatch(/buildSessionResultMessage\(/);
});
