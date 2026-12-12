// Facts are mothballed (cb-81p): stories are the record, and the writers cite them. While off, no step reads stories
// into facts and no screen shows them; what's stored stays, and the code that makes and reviews facts stays behind this
// switch. A code switch, not a setting: turning facts back on is a change here and a release. Pure module, shared with
// the browser, so screens and server read the same switch. Tests of the other state mock this module.
const FACTS_ON = false;
export const factsOn = () => FACTS_ON;
