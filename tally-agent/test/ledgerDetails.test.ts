// Address, GST and contact details of a ledger, in both directions. The
// simulated TallyPrime behaves as the real one was seen to (schema.ts, section
// H): what a section does not repeat is erased, and the older direct address
// element is dropped although the ledger counts as altered. All data is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { TallyAgent } from "../src/agent.ts";
import { MemoryStateStore } from "../src/state.ts";
import { TallyClient } from "../src/tally/client.ts";
import { addressLines, fetchLedger, fromAddress, readLedgerDetails, tallyState, validGstin } from "../src/tally/ledgerDetails.ts";
import { transformMasters } from "../src/tally/masters.ts";
import { oneLedgerCollection } from "../src/tally/schema.ts";
import { MemoryTokenStore } from "../src/tokenStore.ts";
import { captureLogger, FakeClassicBackend, FakeTally, importResponseXml, PAIRING_CODE, testConfig } from "./helpers.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ADDRESS = "Sea View House, Row house 1, Garden Nagar, Near Clock Junction, Lake Nagar, Hilltop, Mangaluru, Karnataka 575006";

async function setup() {
  const backend = new FakeClassicBackend();
  const tally = new FakeTally();
  const { logger, lines } = captureLogger();
  const agent = new TallyAgent({
    config: testConfig(), tokenStore: new MemoryTokenStore(), stateStore: new MemoryStateStore(), logger,
    fetch: backend.fetch, tallyFetch: (url, init) => tally.fetch(url, init), sleep: async () => {},
  });
  await agent.pair(PAIRING_CODE);
  let n = 0;
  const sendLedger = async (payload: Record<string, unknown>) => {
    const jobId = id(++n);
    backend.queue.push({ id: jobId, record_type: "LEDGER", direction: "APP_TO_TALLY", external_id: id(900 + n), payload: { parent_group: "Sundry Debtors", action: "alter", ...payload } });
    const result = await agent.cycle();
    return { outcome: result.jobs[0].outcome, ack: backend.finished.get(jobId)?.body };
  };
  const client = new TallyClient({ url: "http://tally", fetch: (url, init) => tally.fetch(url, init) });
  const details = async (name: string) => readLedgerDetails((await fetchLedger(client, "Acme Traders", name))!);
  return { agent, backend, tally, lines, sendLedger, details };
}

test("an address reaches the section TallyPrime shows, whole, with its state and PIN code", async () => {
  const { sendLedger, details, tally } = await setup();
  const { outcome, ack } = await sendLedger({ name: "ABC Traders", address: ADDRESS, phone: "0999" });
  assert.equal(outcome.status, "synced");
  const now = await details("ABC Traders");
  assert.equal(now.address, ADDRESS, "nothing is cut off");
  assert.equal(now.state, "Karnataka");
  assert.equal(now.pincode, "575006");
  assert.equal(now.country, "India");
  assert.equal(now.phone, "0999");
  assert.deepEqual(ack.tally_response.fields_not_kept, []);
  assert.equal(ack.tally_response.details_checked, true);
  assert.doesNotMatch(tally.imports[0].replace(/<LEDMAILINGDETAILS.LIST>.*<\/LEDMAILINGDETAILS.LIST>/, ""), /<ADDRESS/, "the element TallyPrime drops is not used");
});

test("what QuickApp does not name stays as TallyPrime has it", async () => {
  const { sendLedger, details, tally } = await setup();
  tally.ledgers[0].details = {
    "LEDMAILINGDETAILS.LIST": '<LEDMAILINGDETAILS.LIST><ADDRESS.LIST TYPE="String"><ADDRESS>Old Street</ADDRESS></ADDRESS.LIST><APPLICABLEFROM>20260401</APPLICABLEFROM><PINCODE>560001</PINCODE><MAILINGNAME>ABC &amp; Sons</MAILINGNAME><STATE>Kerala</STATE><CITY>Kochi</CITY><COUNTRY>India</COUNTRY></LEDMAILINGDETAILS.LIST>',
    "LEDGSTREGDETAILS.LIST": "<LEDGSTREGDETAILS.LIST><APPLICABLEFROM>20260401</APPLICABLEFROM><GSTREGISTRATIONTYPE>Composition</GSTREGISTRATIONTYPE><PLACEOFSUPPLY>Kerala</PLACEOFSUPPLY><GSTIN>32ABCDE1234F1Z5</GSTIN></LEDGSTREGDETAILS.LIST>",
  };
  await sendLedger({ name: "ABC Traders", address: "New Street" });
  const now = await details("ABC Traders");
  assert.equal(now.address, "New Street");
  assert.equal(now.pincode, "560001");
  assert.equal(now.state, "Kerala");
  assert.match(tally.ledgers[0].details["LEDMAILINGDETAILS.LIST"], /<MAILINGNAME>ABC &amp; Sons<\/MAILINGNAME>.*<CITY>Kochi<\/CITY>/);
  assert.equal(now.gstin, "32ABCDE1234F1Z5");

  await sendLedger({ name: "ABC Traders", gstin: "32abcde1234f1z6 " });
  const after = await details("ABC Traders");
  assert.equal(after.gstin, "32ABCDE1234F1Z6");
  assert.equal(after.gst_registration_type, "Composition", "the registration type set in TallyPrime is kept");
  assert.match(tally.ledgers[0].details["LEDGSTREGDETAILS.LIST"], /<PLACEOFSUPPLY>Kerala</);
  assert.equal(after.address, "New Street", "a GST change leaves the address alone");

  const before = JSON.stringify(tally.ledgers[0].details);
  await sendLedger({ name: "ABC Traders", address: "", gstin: null, state: "  " });
  assert.equal(JSON.stringify(tally.ledgers[0].details), before, "a blank in QuickApp erases nothing");
});

test("an address that moved brings its own state and PIN code", async () => {
  const { sendLedger, details } = await setup();
  await sendLedger({ name: "ABC Traders", address: ADDRESS });
  await sendLedger({ name: "ABC Traders", address: "9 Beach Road, Chennai, Tamil Nadu - 600 001, India" });
  const now = await details("ABC Traders");
  assert.equal(now.state, "Tamil Nadu");
  assert.equal(now.pincode, "600001");
});

test("other dated entries of a section are sent back unchanged, and only the one in force is changed", async () => {
  const { sendLedger, tally } = await setup();
  const entry = (from: string, street: string) => `<LEDMAILINGDETAILS.LIST><ADDRESS.LIST TYPE="String"><ADDRESS>${street}</ADDRESS></ADDRESS.LIST><APPLICABLEFROM>${from}</APPLICABLEFROM><PINCODE>560001</PINCODE></LEDMAILINGDETAILS.LIST>`;
  tally.ledgers[0].details = { "LEDMAILINGDETAILS.LIST": entry("20200401", "First") + entry("20210401", "Second") + entry("20990401", "Future") };
  await sendLedger({ name: "ABC Traders", address: "Third" });
  const stored = tally.ledgers[0].details["LEDMAILINGDETAILS.LIST"];
  assert.deepEqual([...stored.matchAll(/<ADDRESS>(.*?)<\/ADDRESS>/g)].map((m) => m[1]), ["First", "Third", "Future"]);
});

test("values TallyPrime cannot take are left out and named, never corrected", async () => {
  const { sendLedger, details } = await setup();
  const { outcome, ack } = await sendLedger({ name: "ABC Traders", phone: "1", gstin: "NOT-A-GSTIN", state: "Atlantis", pincode: "12" });
  assert.equal(outcome.status, "synced");
  assert.deepEqual(ack.tally_response.fields_not_sent.sort(), ["gstin", "pincode", "state"]);
  assert.equal((await details("ABC Traders")).gstin, null);
});

test("a detail TallyPrime drops is reported, although it counts the ledger as altered", async () => {
  const { sendLedger, tally } = await setup();
  tally.onImport = () => importResponseXml({ altered: 1 });
  const { outcome, ack } = await sendLedger({ name: "ABC Traders", address: ADDRESS });
  assert.equal(outcome.status, "synced");
  assert.match(String(outcome.status === "synced" && outcome.note), /did not keep: address/);
  assert.ok(ack.tally_response.fields_not_kept.includes("address"));
  assert.deepEqual(ack.tally_response.details_stored, []);
});

test("a ledger that cannot be read is not written: its details could be lost", async () => {
  const { sendLedger, tally } = await setup();
  tally.overrides.set("QTC One Ledger", "<RESPONSE><LINEERROR>Could not find Report</LINEERROR></RESPONSE>");
  const { outcome } = await sendLedger({ name: "ABC Traders", address: ADDRESS });
  assert.equal(outcome.status, "failed");
  assert.equal(tally.imports.length, 0);
});

test("an existing ledger stays in the group it was put in by hand", async () => {
  const { sendLedger, tally } = await setup();
  tally.groups.push({ name: "City Debtors", parent: "Sundry Debtors" });
  tally.ledgers[0].parent = "City Debtors";
  await sendLedger({ name: "ABC Traders", phone: "1", action: "create" });
  assert.equal(tally.ledgers[0].parent, "City Debtors");
  assert.match(tally.imports[0], /ACTION="Alter"/);
});

test("a pull delivers the details of every ledger, and goes on without them when they cannot be read", async () => {
  const { agent, backend, tally, sendLedger } = await setup();
  await sendLedger({ name: "ABC Traders", address: ADDRESS, gstin: "29ABCDE1234F1Z5", contact_name: "Asha", email: "a@example.com", pan: "ABCDE1234F" });
  tally.ledgers.push({ name: "Old Shop", parent: "Sundry Debtors", details: { PARTYGSTIN: "<PARTYGSTIN>32ABCDE1234F1Z5</PARTYGSTIN>", LEDSTATENAME: '<LEDSTATENAME TYPE="String">&#4; Not Applicable</LEDSTATENAME>' } });
  const pull = async (n: number) => {
    backend.queue.push({ id: id(n), record_type: "RUN_SYNC", direction: "TALLY_TO_APP" });
    const result = await agent.cycle();
    const ack = backend.finished.get(id(n))!.body;
    return { outcome: result.jobs[0].outcome, record: (name: string) => ack.pulled_records.find((r: any) => r.name === name).metadata };
  };
  const first = await pull(50);
  const abc = first.record("ABC Traders");
  assert.deepEqual([abc.address, abc.state, abc.pincode, abc.country, abc.gstin, abc.gst_registration_type, abc.contact_name, abc.email, abc.pan],
    [ADDRESS, "Karnataka", "575006", "India", "29ABCDE1234F1Z5", "Regular", "Asha", "a@example.com", "ABCDE1234F"]);
  assert.equal(first.record("Old Shop").gstin, "32ABCDE1234F1Z5", "a number kept in the older element is still read");
  assert.equal(first.record("Old Shop").state, null, "Tally's 'Not Applicable' is a blank");

  tally.overrides.set("QTC Ledger Details", "<RESPONSE><LINEERROR>Could not find Report</LINEERROR></RESPONSE>");
  const second = await pull(51);
  assert.equal(second.outcome.status, "synced");
  assert.equal("address" in second.record("ABC Traders"), false, "not reported is not the same as blank");
});

test("states, GST numbers, PIN codes and address lines", () => {
  assert.equal(tallyState("jammu and kashmir"), "Jammu & Kashmir");
  assert.equal(tallyState("Orissa"), "Odisha");
  assert.equal(tallyState("Bengaluru"), null);
  assert.equal(validGstin(" 29abcde1234f1z5"), "29ABCDE1234F1Z5");
  assert.equal(validGstin("99ABCDE1234F1Z5"), null);
  assert.deepEqual(fromAddress("1 Road, Mangaluru, Karnataka 575006"), { state: "Karnataka", pincode: "575006" });
  assert.deepEqual(fromAddress("1 Road, Goa, India"), { state: "Goa", pincode: null });
  assert.deepEqual(fromAddress("Flat 575006, Kerala Street, Pune"), { state: null, pincode: null }, "only the end of the address counts");
  assert.deepEqual(fromAddress("Phone 9876543210"), { state: null, pincode: null });
  assert.deepEqual(addressLines("a ,  b,,\nc"), ["a, b", "c"]);
  assert.equal(addressLines(ADDRESS).join(", "), ADDRESS);
  assert.equal(oneLedgerCollection('The "Best" Shop').filter, undefined, "TDL text cannot hold a double quote");
});

test("a rename in QuickApp alters the same ledger; it never makes a second one", async () => {
  const { sendLedger, details, tally } = await setup();
  await sendLedger({ name: "ABC Traders", address: ADDRESS, phone: "0999" });
  const count = tally.ledgers.length;
  const { outcome } = await sendLedger({ action: "create", name: "ABC & Sons", previous_name: "abc traders" });
  assert.equal(outcome.status, "synced");
  assert.equal(tally.ledgers.length, count);
  assert.equal(tally.ledgers.some((ledger) => ledger.name === "ABC Traders"), false);
  const now = await details("ABC & Sons");
  assert.equal(now.address, ADDRESS, "the details stay");
  assert.equal(now.phone, "0999");
  assert.match(tally.ledgers[0].details!["LEDMAILINGDETAILS.LIST"], /<MAILINGNAME>ABC &amp; Sons</);

  await sendLedger({ name: "ABC & Sons", previous_name: "ABC Traders", phone: "0111" });
  assert.equal((await details("ABC & Sons")).phone, "0111", "delivered again after the rename: the ledger is simply altered");
  await sendLedger({ name: "abc & SONS", previous_name: "ABC & Sons" });
  assert.equal(tally.ledgers[0].name, "abc & SONS", "a change of letter case is a rename too");
  assert.equal(tally.ledgers.length, count);
});

test("a rename is refused when the name belongs to another ledger, and reported when TallyPrime ignores it", async () => {
  const { sendLedger, details, tally } = await setup();
  tally.ledgers.push({ name: "XYZ Stores", parent: "Sundry Debtors" });
  await sendLedger({ name: "XYZ Stores", phone: "0222" });
  const imports = tally.imports.length;
  const refused = await sendLedger({ name: "XYZ Stores", previous_name: "ABC Traders", phone: "0333" });
  assert.equal(refused.outcome.status, "failed");
  assert.match(refused.ack.error_message, /already has another ledger/);
  assert.equal(tally.imports.length, imports, "nothing was sent");
  assert.equal((await details("XYZ Stores")).phone, "0222");

  tally.ignoreRenames = true;
  const ignored = await sendLedger({ name: "New Name", previous_name: "ABC Traders" });
  assert.equal(ignored.outcome.status, "failed");
  assert.match(ignored.ack.error_message, /did not rename/);
});

test("ledgers in a group below Sundry Debtors are marked as customers", () => {
  const raw = (name: string, parent: string | null) => ({ name, parent, guid: null, alterId: null });
  const records = transformMasters({
    groups: [raw("Sundry Debtors", "Current Assets"), raw("City Shops", "Sundry Debtors"), raw("Current Assets", null)],
    ledgers: [raw("Shop", "City Shops"), raw("Cash", "Current Assets")], stockItems: [], units: [], godowns: [],
  });
  assert.equal(records[0].metadata.customer_group, true);
  assert.equal("customer_group" in records[1].metadata, false);
});
