// The jest functions the plugin kit's suite (lib/plugin-kit.js) is given, for the
// shipped agents. A case an agent can't run says why, in its name. One with no
// reason here fails, so nothing is skipped unseen.
import { describe, test, expect } from '@jest/globals';

const WHY = {
    'a question is answered by the next message': 'this agent asks no questions (capabilities.questions is off); the example connector runs it',
};

const skip = (title, body) => (WHY[title]
    ? test.skip(`${title} - not run: ${WHY[title]}`, body)
    : test(title, () => { throw new Error('Skipped, with no reason in tests/fixtures/conformanceApi.js'); }));

export const conformanceApi = { describe, test: Object.assign((...args) => test(...args), { skip }), expect };
