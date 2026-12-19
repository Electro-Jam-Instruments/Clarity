// The shipped Copilot plugin (plugins/copilot), built the way the server builds
// it: through the plugin context, so a test of Copilot is also a test of the
// contract. Import it after any jest.unstable_mockModule: the context carries
// whatever ACPClient (and other helpers) the test has put in place.
import copilot from '../../plugins/copilot/index.js';
import AcpProviderBase from '../../src/providers/AcpProviderBase.js';
import { pluginContext } from '../../lib/plugins.js';

export const copilotContext = pluginContext('copilot');
// Clarity's session core around the plugin's connector, as the server makes it.
export class CopilotProvider extends AcpProviderBase {
    constructor(options = {}) {
        super({ ...options, id: 'copilot', connector: copilot.createConnector(copilotContext), capabilities: copilot.capabilities });
    }
}
export const queryCopilotModels = (opts) => copilot.queryModels(copilotContext, opts);
export default copilot;
