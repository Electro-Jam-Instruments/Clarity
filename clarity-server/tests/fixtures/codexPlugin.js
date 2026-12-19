// The shipped Codex plugin (plugins/codex), built the way the server builds it:
// through the plugin context, so a test of Codex is also a test of the contract.
// Import it after any jest.unstable_mockModule: the context carries whatever
// ACPClient (and other helpers) the test has put in place.
import codex from '../../plugins/codex/index.js';
import AcpProviderBase from '../../src/providers/AcpProviderBase.js';
import { pluginContext } from '../../lib/plugins.js';

export const codexContext = pluginContext('codex');
// Clarity's session core around the plugin's connector, as the server makes it.
export class CodexProvider extends AcpProviderBase {
    constructor(options = {}) {
        super({ ...options, id: 'codex', connector: codex.createConnector(codexContext), capabilities: codex.capabilities });
    }
}
export const queryCodexModels = (opts) => codex.queryModels(codexContext, opts);
export default codex;
