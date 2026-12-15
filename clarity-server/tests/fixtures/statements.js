// clarity-server/tests/fixtures/statements.js
//
// A SERVER'S STATEMENT ABOUT ITSELF, SIGNED BY IT (review M3, lib/serverKeys.js
// signStatement), as an entry of the server list carries it from member to member.
//
//   stated(c, { addresses: ['http://workstation:3001'], self_count: 4 })   c's own word on itself
//   stated(c, { ..., by: other })                                      the same words, signed by another key

import { signStatement } from '../../lib/serverKeys.js';

export function stated(p, { name = p.server_id, role = null, addresses = [], self_count, by = p, ...rest }) {
    const statement = signStatement({ identity: by.identity, statement: { server_id: p.server_id, name, role, addresses, self_count } });
    return { server_id: p.server_id, name, role, addresses, self_count, statement, ...rest };
}
