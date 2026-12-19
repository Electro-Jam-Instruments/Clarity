// The shipped Grok plugin (plugins/grok), built the way the server builds it:
// through the plugin context, so a test of Grok is also a test of the contract.
// Import it after any jest.unstable_mockModule: the context carries whatever
// ACPClient (and other helpers) the test has put in place.
import grok from '../../plugins/grok/index.js';
import AcpProviderBase from '../../src/providers/AcpProviderBase.js';
import { pluginContext } from '../../lib/plugins.js';

export const grokContext = pluginContext('grok');
// Clarity's session core around the plugin's connector, as the server makes it.
export class GrokProvider extends AcpProviderBase {
    constructor(options = {}) {
        super({ ...options, id: 'grok', connector: grok.createConnector(grokContext), capabilities: grok.capabilities });
    }
}
export const queryGrokModels = (opts) => grok.queryModels(grokContext, opts);
export default grok;
