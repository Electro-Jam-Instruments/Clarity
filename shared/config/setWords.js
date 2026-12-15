// shared/config/setWords.js
//
// EVERY SENTENCE OF IDENTITY STEP 2, IN ONE PLACE: what the Remove
// dialog, the "needs to rejoin" rows, Leave, Join's refusals and the docs say
// about groups (a "set" in the code). The numbers are the design's wording list
// (identity-step2-fresh-group-design.md, "Wording for Brett to approve").
// They are PLACEHOLDERS until Brett approves them: an approval edits this file
// only. The server's refusals and the pages both read it.
//
// Names are passed in as they are shown (upper case for servers, as the design
// writes them). A list of names reads "A", "A and B", "A, B and C".

const listOf = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)

export const SET_WORDS = Object.freeze({
  // 1-12: the Remove dialog
  removeTitle: (gone) => `Remove ${gone} from this group?`,                                                                  // 1
  removeFirstLine: (here, gone) => `${here} will start a fresh group without ${gone}. The other servers move to it now if they answer.`,   // 2
  lostCheckbox: (gone, here) => `${gone} is lost or stolen. ${here} will not contact it.`,                                    // 3
  devicesLabel: (gone) => `Devices that belong to ${gone}. A ticked device stops working on every server.`,                  // 4
  devicePairedOn: (device, gone) => `${device}, paired on ${gone}.`,                                                          // 5
  deviceJoinedWith: (gone) => `The browser on ${gone}, which joined with it.`,                                                // 5
  devicePairedFrom: (device, from) => `${device}, paired from ${from}.`,                                                  // 5
  alsoHeldBy: (other) => `${other} also holds this device. It stops there too.`,                                              // 6
  thisDeviceStays: (here) => `This device stays paired. It becomes a device of ${here}.`,                                     // 7
  lastDeviceDropped: (gone) => `Other devices of ${gone} stop working even if one is the last on a server. This device keeps working on all of them.`,   // 8
  sessionsLeave: (gone) => `Sessions on ${gone} will leave your lists. They keep running on ${gone}.`,                        // 9
  letInLabel: (gone) => `Servers ${gone} let in, and servers those let in. A ticked server is removed too. One left unticked stays trusted.`,   // 10
  letInCheckbox: (server) => `Remove ${server} too.`,                                                                         // 10
  removing: (gone) => `Removing ${gone}. Asking the other servers.`,                                                          // 11
  answered: (server) => `${server} answered.`,                                                                                // 11
  moved: (server) => `${server} moved.`,                                                                                      // 11
  finishButton: 'Finish without the others',                                                                                  // 12
  // 13-15: done
  doneAllOn: (gone, servers) => `${gone} is removed. ${listOf(servers)} are in the fresh group.`,                             // 13
  doneSomeOff: (gone, away) => `${gone} is removed. ${listOf(away)} did not answer, so ${away.length > 1 ? 'they need' : 'it needs'} to rejoin.`,   // 14
  doneNoneLeft: (gone, here) => `${gone} is removed. ${here} is in no group now.`,                                              // 15
  // 16-19: needs to rejoin
  stateWord: 'needs to rejoin',                                                                                               // 16
  rejoinRow: (server) => `${server} needs to rejoin.`,                                                                       // 17
  approveButton: 'Approve',                                                                                                   // 17
  removeButton: 'Remove',                                                                                                     // 17
  backIn: (server) => `${server} is back in the group.`,                                                                        // 18
  approvedWhileOff: (server) => `${server} is approved. It comes back in when it is next on, if it is still waiting.`,       // 18
  forgetTitle: (server) => `Remove ${server}? It will not be asked back into this group. Its devices are listed below.`,       // 19
  forgotten: (server) => `${server} is removed.`,                                                                             // 19
  // 20-27: what pages are told
  waitingHere: (here, gone, by, approvers) => `This group changed while ${here} was away. ${gone} was removed on ${by}. ${here} works alone until someone approves it on ${listOf(approvers)}.`,   // 20
  removedElsewhere: (gone, by) => `${gone} was removed from the group on ${by}.`,                                               // 21
  twoAtOnce: (a, b, gone, winner) => `${a} and ${b} each changed the group at the same moment. Both changes were kept: ${listOf(gone)} are removed. Everyone is in the group ${winner} made, because it was made first.`,   // 22
  rivalNothing: (rival) => `${rival} tried to change the group after it was removed. Nothing changed.`,                         // 23
  tie: (a, b, here) => `${a} and ${b} each removed the other. ${here} cannot tell which is right, so it works alone. On ${here}, use Join a server to join the right one. If no browser opens ${here}, run clarity-pair on it first.`,   // 24
  approveCaptured: (server, maker, approver) => `${server} answered that it is in another group, made by ${maker}. Nothing was approved. If you did not do that, treat ${server} as lost. On ${server} itself, run clarity-pair, leave that group, and join ${approver}.`,   // 25
  waitingCannotApprove: (here) => `${here} is waiting to rejoin its group. Leave the group first.`,                               // 26
  changedWhileDeciding: 'The group changed while you were deciding. Here is the list again.',                                   // 27
  // 28-29: the upgrade
  upgraded: 'This server was in a group made by an earlier version. It works alone now, with the devices paired on it. Join your servers again.',   // 28
  upgradeRefused: (here) => `No device is paired on ${here} itself. Run clarity-pair on ${here}, then update.`,              // 29
  // 30-31: leaving
  leaveButton: 'Leave this group',                                                                                              // 30
  leaveTitle: 'Leave this group?',                                                                                              // 30
  leaveAlone: (here) => `${here} will work alone, with the devices paired on it. The other servers stay together.`,          // 30
  leaveDevicesStop: (here) => `Devices paired on ${here} stop working on the other servers.`,                                 // 30
  leaveThisDevice: (here) => `This device stays paired with ${here}.`,                                                        // 30
  leaveCancel: 'Cancel',                                                                                                      // 30
  leaveConfirm: 'Leave',                                                                                                      // 30
  left: (server) => `${server} left the group.`,                                                                                // 31
  // 32-36: unlocking and joining
  unlockLeaves: (here) => `Unlocking takes ${here} out of its group. Unlock?`,                                                  // 32
  alreadyInSet: (server) => `${server} is already in this group.`,                                                              // 33
  waitingToRejoin: (server, approver) => `${server} is waiting to rejoin this group. Approve it on ${approver}.`,              // 33
  joinOwnDevicesCome: (server, n) => `${server}'s ${n} paired device${n === 1 ? '' : 's'} will work on the whole group.`,   // 34 (changed: devices come in, Brett 2026-11-28)
  memberJoined: (member, approvedOn) => `${member} joined the group, approved on ${approvedOn}.`,                              // new (rc15; rc16: also a join request approved elsewhere)
  youApprovedJoin: (member, here) => `${member} joined the group. You approved it on ${here}.`,                               // new (rc16): the page that approved it
  pairingsEverywhere: (n) => `Your pairings work on all ${n} servers.`,                                                         // new (rc16): only when every member holds the same devices
  removingNow: (here) => `${here} is removing a server just now. Join again when that is done.`,                              // new: a Join during a Remove (H3)
  setFull: (n) => `This group has ${n} servers, the most it can have.`,                                                         // 36
  replacesKey: (server) => `${server} was in this group before with a different key, for example before a reinstall. Joining replaces the old key.`,   // new: a Join request from an away server's id under another key
  // 37-38: the docs
  docsLimit: (gone) => `Until a server that was off hears that ${gone} was removed, ${gone}'s browser can still use it. If someone holding ${gone} reaches it first, and it cannot reach your other servers, it may go with ${gone}. Clarity tells you when you approve it.`,   // 37
  docsLetIn: 'When you remove a lost server, Clarity also offers to remove the servers that were let in from it. Leave them ticked unless you let them in yourself.'   // 38
})

export { listOf as setListWords }
